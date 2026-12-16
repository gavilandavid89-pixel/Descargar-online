'use strict';
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto');
const {spawn}=require('child_process');
const {createTickRecorder,monitorChildProcess}=require('./ticks');
const {tryExtractSubtitles}=require('./subtitles');
const {transcribeWithProviders}=require('./providers');
const MAX_FILE_BYTES=Number.parseInt(process.env.TRANSCRIPTION_MAX_FILE_BYTES||String(250*1024*1024),10);
const MAX_DURATION_SECONDS=Number.parseInt(process.env.TRANSCRIPTION_MAX_DURATION_SECONDS||String(2*60*60),10);
const TTL=3*60*60*1000,MAX_ACTIVE=1,MAX_PENDING=3,INPUT_FAILURE_KILL_GRACE_MS=2000;

function runProcess(binary,args,onOutput=()=>{},timeoutMs=12*60*60*1000,onActivity=()=>{},inputStream=null){
 return new Promise((resolve,reject)=>{
  const child=spawn(binary,args,{stdio:[inputStream?'pipe':'ignore','pipe','pipe']});let stderr='',stdout='',settled=false,inputError=null,inputFailureKillTimer=null;
  const stopMonitor=monitorChildProcess(child,onActivity);
  onActivity('process_started',{process:path.basename(binary),pid:child.pid});
  const timer=setTimeout(()=>child.kill('SIGKILL'),timeoutMs);timer.unref?.();
  const terminateAfterInputFailure=error=>{
   if(!inputError)inputError=error;
   if(child.exitCode!==null)return;
   child.kill('SIGTERM');
   if(!inputFailureKillTimer){
    // Some multimedia processes remain blocked on stdin after the upstream
    // stream errors. Escalate so a failed CDN cannot pin the transcription slot.
    inputFailureKillTimer=setTimeout(()=>{
     if(!settled&&child.exitCode===null)child.kill('SIGKILL');
    },INPUT_FAILURE_KILL_GRACE_MS);
    inputFailureKillTimer.unref?.();
   }
  };
  if(inputStream){
   inputStream.once('error',terminateAfterInputFailure);
   child.stdin.once('error',error=>{if(error.code!=='EPIPE')terminateAfterInputFailure(error);});
   inputStream.pipe(child.stdin);
  }
  child.stdout.on('data',chunk=>{
   const value=chunk.toString();stdout=(stdout+value).slice(-12000);
   onActivity('process_output_activity',{process:path.basename(binary),stream:'stdout',bytes:chunk.length});
  });
  child.stderr.on('data',chunk=>{
   const value=chunk.toString();stderr=(stderr+value).slice(-12000);
   onActivity('process_output_activity',{process:path.basename(binary),stream:'stderr',bytes:chunk.length});
   onOutput(value);
  });
  child.once('error',error=>{
   if(settled)return;settled=true;clearTimeout(timer);clearTimeout(inputFailureKillTimer);stopMonitor();inputStream?.destroy();
   onActivity('process_error',{process:path.basename(binary),error:error.message});
   reject(error);
  });
  child.once('close',(code,signal)=>{
   if(settled)return;settled=true;clearTimeout(timer);clearTimeout(inputFailureKillTimer);stopMonitor();inputStream?.destroy();
   onActivity('process_finished',{process:path.basename(binary),exitCode:code,signal:signal||null});
   if(inputError)return reject(inputError);
   code===0?resolve({stderr,stdout}):reject(new Error('Proceso multimedia finalizado con código '+code+(signal?' (señal '+signal+')':'')+': '+stderr.slice(-2500)));
  });
 });
}

function createTranscriptionManager(options={}){
 const root=options.root||process.env.TRANSCRIPTION_DATA_DIR||path.join(os.tmpdir(),'mediagrab-transcriptions');
 const ffmpeg=options.ffmpeg||process.env.FFMPEG_BINARY||'ffmpeg';
 const ffprobe=options.ffprobe||process.env.FFPROBE_BINARY||'ffprobe';
 const whisper=options.whisper||process.env.WHISPER_CPP_BINARY||'whisper-cli';
 const ytDlp=options.ytDlp||process.env.YTDLP_BINARY||'/usr/local/bin/yt-dlp';
 const model=options.model||process.env.WHISPER_MODEL_PATH||'';
 const threads=Math.max(1,Math.min(4,Number.parseInt(process.env.WHISPER_THREADS||'1',10)||2));
 const jobs=new Map(),queue=[];let active=0;
 function patch(job,values){Object.assign(job,values,{updatedAt:Date.now()});}
 function cleanupExpired(){
  const now=Date.now();
  for(const [id,job] of jobs){
   if(now-job.updatedAt<=TTL||job.status==='queued'||job.status==='processing')continue;
   jobs.delete(id);
   fs.promises.rm(job.directory,{recursive:true,force:true}).catch(()=>{});
   if(job.tickRecorder)fs.promises.rm(job.tickRecorder.filePath,{force:true}).catch(()=>{});
  }
 }
 function publicJob(job){
  return {id:job.id,status:job.status,phase:job.phase,progress:job.progress,message:job.message,filename:job.filename,createdAt:job.createdAt,updatedAt:job.updatedAt,canDownload:job.status==='completed'&&fs.existsSync(job.transcriptPath),tickPersistenceError:!!job.tickPersistenceError,tickCount:job.tickCount||0,lastTickAt:job.lastTickAt||null,lastActivityAt:job.lastActivityAt||null,lastActivityType:job.lastActivityType||null,currentProcess:job.currentProcess||null};
 }
 function record(job,type,details){return job.tickRecorder.record(type,details);}
 function processActivity(job,processName){
  return (type,details={})=>{
   record(job,type,{...details,process:details.process||processName});
   if(type==='process_started')patch(job,{currentProcess:processName});
   if(type==='process_finished'||type==='process_error')patch(job,{currentProcess:null});
  };
 }
 async function probeDuration(file,onActivity){
  const result=await runProcess(ffprobe,['-v','error','-rw_timeout','30000000','-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1',file],()=>{},12*60*60*1000,onActivity);
  const duration=Number(result.stdout.trim());
  if(!Number.isFinite(duration)||duration<=0)throw new Error('El archivo no contiene una pista multimedia válida.');
  if(duration>MAX_DURATION_SECONDS)throw new Error('El archivo supera la duración máxima permitida.');
  return duration;
 }
 async function processJob(job){
  try{
   record(job,'job_processing');
   const hintedDuration=Number(job.sourceDurationSeconds||0);
   if(hintedDuration>MAX_DURATION_SECONDS)throw new Error('El audio supera la duración máxima permitida.');

   // Check captions first for any URL supported by yt-dlp. No media is downloaded
   // and Whisper/FFmpeg are skipped entirely when usable captions are available.
   if(job.subtitleSourceUrl){
    patch(job,{status:'processing',phase:'checking-subtitles',progress:1,message:'Buscando subtítulos disponibles'});
    record(job,'subtitle_lookup_started',{process:'yt-dlp'});
    const subtitleDirectory=path.join(job.directory,'subtitles');
    let subtitle;
    let extractorSlot=null;
    try {
     if(options.ytDlpSemaphore){
      extractorSlot=await options.ytDlpSemaphore.acquire(undefined,stats=>{
       record(job,'yt_dlp_extractor_slot_queued',stats);
      });
      record(job,'yt_dlp_extractor_slot_acquired',{
       waitMs:extractorSlot.waitMs,queued:extractorSlot.queued,
       ...options.ytDlpSemaphore.getStats()
      });
     }
     subtitle=await tryExtractSubtitles({
      sourceUrl:job.subtitleSourceUrl,
      outputDirectory:subtitleDirectory,
      binary:ytDlp,
      runProcess,
      onActivity:processActivity(job,'yt-dlp'),
      onTikTokActivity:processActivity(job,'subtitle-extractor'),
      timeoutMs:Number(process.env.TRANSCRIPTION_SUBTITLE_TIMEOUT_MS||15000),
      tiktokTimeoutMs:Number(process.env.TRANSCRIPTION_TIKTOK_SUBTITLE_TIMEOUT_MS||30000)
     });
    } finally {
     extractorSlot?.release();
    }
    if(subtitle){
     const transcript=path.join(job.directory,'transcript.txt');
     await fs.promises.writeFile(transcript,subtitle.text+'\n','utf8');
     record(job,'subtitle_lookup_completed',{language:subtitle.language,kind:subtitle.kind,subtitleBytes:subtitle.bytes,transcriptCharacters:subtitle.text.length});
     patch(job,{phase:'checking-transcript',progress:96,message:'Verificando los subtítulos',transcriptPath:transcript});
     record(job,'transcript_validation_started');
     const stat=await fs.promises.stat(transcript);
     if(!stat.size)throw new Error('Los subtítulos no contienen texto utilizable.');
     record(job,'transcript_validation_completed',{transcriptBytes:stat.size,source:'subtitles'});
     patch(job,{phase:'generating-download',progress:98,message:'Preparando el archivo de texto'});
     if(job.inputPath)await fs.promises.rm(job.inputPath,{force:true}).catch(()=>{});
     await fs.promises.rm(subtitleDirectory,{recursive:true,force:true}).catch(()=>{});
     patch(job,{status:'completed',phase:'completed',progress:100,message:'Transcripción completada desde subtítulos',currentProcess:null,transcriptPath:transcript});
     record(job,'job_completed',{source:'subtitles',language:subtitle.language,kind:subtitle.kind});
     return;
    }
    await fs.promises.rm(subtitleDirectory,{recursive:true,force:true}).catch(()=>{});
    record(job,'subtitle_lookup_unavailable',{fallback:'speech-recognition'});
   }

   patch(job,{status:'processing',phase:'validating',progress:1,message:'Validando el archivo multimedia'});
   record(job,'media_probe_started',{process:'ffprobe'});
   if(job.remoteStreamFactory)record(job,'remote_audio_stream_resolving_started');
   const remoteSource=job.remoteStreamFactory?await job.remoteStreamFactory(details=>record(job,'remote_audio_stream_retry',details)):null;
   const inputSource=job.inputPath;
   if(remoteSource)record(job,'remote_audio_stream_selected',{sourceHost:remoteSource.sourceHost||null});
   let duration=remoteSource?hintedDuration:0;
   if(!remoteSource){duration=await probeDuration(inputSource,processActivity(job,'ffprobe'));record(job,'media_probe_completed',{durationSeconds:duration});}
   else record(job,'media_probe_deferred_until_audio_conversion');
   const audio=path.join(job.directory,'audio.wav');
   patch(job,{phase:'extracting-audio',progress:2,message:'Preparando el audio'});
   record(job,'audio_conversion_started',{process:'ffmpeg',target:'wav-mono-16000'});
   let lastAudioSeconds=-1;
   await runProcess(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-y','-i',remoteSource?'pipe:0':inputSource,'-vn','-ac','1','-ar','16000','-c:a','pcm_s16le','-progress','pipe:2','-nostats',audio],output=>{
    const m=/out_time=(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(output);
    if(m){
     const seconds=Number(m[1])*3600+Number(m[2])*60+Number(m[3]);
     if(duration>0)patch(job,{progress:Math.min(14,2+Math.floor(seconds/duration*12))});
     if(seconds>lastAudioSeconds){
      lastAudioSeconds=seconds;
      record(job,'engine_progress',{process:'ffmpeg',mediaTimeSeconds:seconds,durationSeconds:duration||null,mediaPercent:duration>0?Math.min(100,Math.round(seconds/duration*100)):null});
     }
    }
   },12*60*60*1000,processActivity(job,'ffmpeg'),remoteSource?.stream||null);
   const audioStat=await fs.promises.stat(audio);
   if(remoteSource){duration=await probeDuration(audio,processActivity(job,'ffprobe'));record(job,'media_probe_completed',{durationSeconds:duration,source:'converted-audio'});}
   record(job,'audio_conversion_completed',{audioBytes:audioStat.size});
   {
    patch(job,{phase:'external-transcription',progress:15,message:'Transcribiendo con proveedores externos disponibles'});
    record(job,'external_transcription_started');
    const external=await transcribeWithProviders({audioPath:audio,durationSeconds:duration,onAttempt:()=>record(job,'external_provider_attempt')});
    if(external?.text){
     const transcript=path.join(job.directory,'transcript.txt');
     await fs.promises.writeFile(transcript,external.text+'\n','utf8');
     record(job,'external_transcription_completed',{transcriptCharacters:external.text.length});
     await fs.promises.rm(audio,{force:true}).catch(()=>{});
     if(job.inputPath)await fs.promises.rm(job.inputPath,{force:true}).catch(()=>{});
     patch(job,{status:'completed',phase:'completed',progress:100,message:'Transcripción completada',currentProcess:null,transcriptPath:transcript});
     record(job,'job_completed',{source:'external-provider'});
     return;
    }
    record(job,'external_transcription_unavailable',{fallback:'local-whisper'});
   }
   record(job,'model_validation_started');
   const modelStat=await fs.promises.stat(model);
   if(!modelStat.isFile()||modelStat.size<1024*1024)throw new Error('El modelo de Whisper no está instalado o está incompleto.');
   record(job,'model_validation_completed',{modelBytes:modelStat.size});
   patch(job,{phase:'transcribing',progress:15,message:'Transcribiendo el contenido'});
   const outputBase=path.join(job.directory,'transcript');
   const whisperStartedAt=process.hrtime.bigint();
   record(job,'whisper_inference_started',{process:'whisper',threads,cpuVariant:process.env.WHISPER_CPU_VARIANT||'unknown',decodeMode:'greedy',beamSize:1,bestOf:1,timestamps:false});
   let lastWhisperPercent=-1;
   // Render ejecuta en CPU: desactivar GPU y flash-attention evita seleccionar
   // backends que no existen en el contenedor y hace explícito el modo compatible.
   await runProcess(whisper,['-m',model,'-f',audio,'-l','auto','-ng','-nfa','-nt','-bs','1','-bo','1','-otxt','-of',outputBase,'-pp','-t',String(threads)],output=>{
    const matches=[...output.matchAll(/(\d{1,3})%/g)];
    if(matches.length){
     const percent=Number(matches[matches.length-1][1]);
     patch(job,{progress:Math.max(15,Math.min(94,15+Math.floor(percent*0.79)))});
     if(percent!==lastWhisperPercent){
      lastWhisperPercent=percent;
      record(job,'engine_progress',{process:'whisper',enginePercent:percent,displayProgress:job.progress});
     }
    }
   },12*60*60*1000,processActivity(job,'whisper'));
   const whisperElapsedMs=Number(process.hrtime.bigint()-whisperStartedAt)/1e6;
   record(job,'whisper_inference_completed',{elapsedMs:Math.round(whisperElapsedMs),audioDurationSeconds:duration,realTimeFactor:duration>0?Number((whisperElapsedMs/1000/duration).toFixed(3)):null});
   patch(job,{phase:'checking-transcript',progress:96,message:'Verificando el texto generado'});
   record(job,'transcript_validation_started');
   const transcript=outputBase+'.txt',stat=await fs.promises.stat(transcript);
   if(!stat.size)throw new Error('El motor no generó una transcripción con contenido.');
   record(job,'transcript_validation_completed',{transcriptBytes:stat.size});
   patch(job,{phase:'generating-download',progress:98,message:'Preparando el archivo de texto',transcriptPath:transcript});
   if(job.inputPath)await fs.promises.rm(job.inputPath,{force:true}).catch(()=>{});
   await fs.promises.rm(audio,{force:true}).catch(()=>{});
   patch(job,{status:'completed',phase:'completed',progress:100,message:'Transcripción completada',currentProcess:null});
   record(job,'job_completed');
  }catch(error){
   record(job,'job_failed',{phase:job.phase,errorType:error.name||'Error',errorCode:error.code||null});
   console.error('[transcription]',job.id,'phase='+job.phase,error);
   patch(job,{status:'failed',phase:'failed',progress:0,message:'No se pudo completar la transcripción. Comprueba el archivo e inténtalo de nuevo.',currentProcess:null});
   await fs.promises.rm(job.directory,{recursive:true,force:true}).catch(()=>{});
  }finally{
   // Las URLs firmadas son temporales: no conservarlas en memoria después del trabajo.
   job.remoteStreamFactory=null;
   job.subtitleSourceUrl=null;
   try{await job.tickRecorder.flush();}
   catch(error){
    patch(job,{tickPersistenceError:true});
    console.error('[transcription-ticks]',job.id,'persistence failed:',error.message);
   }
  }
 }
 async function drain(){
  if(active>=MAX_ACTIVE)return;const job=queue.shift();if(!job)return;active++;
  try{await processJob(job);}finally{active--;drain().catch(e=>console.error('[transcription-queue]',e));}
 }
 async function enqueue(file){
  cleanupExpired();
  const hasLocalPath=Boolean(file?.path),hasRemoteStream=typeof file?.openStream==='function';
  if(!file||hasLocalPath===hasRemoteStream||Number(file.size||0)>MAX_FILE_BYTES)throw new Error('Archivo o pista de audio no válida o demasiado grande.');
  if(queue.length+active>=MAX_PENDING)throw new Error('El servicio está ocupado temporalmente. Inténtalo nuevamente.');
  const id=crypto.randomBytes(16).toString('hex'),directory=path.join(root,id),inputPath=hasLocalPath?path.join(directory,'input.upload'):null;
  await fs.promises.mkdir(directory,{recursive:true});
  if(hasLocalPath)await fs.promises.rename(file.path,inputPath);
  const now=Date.now(),job={id,directory,inputPath,remoteStreamFactory:hasRemoteStream?file.openStream:null,subtitleSourceUrl:typeof file.subtitleSourceUrl==='string'?file.subtitleSourceUrl:null,sourceDurationSeconds:hasRemoteStream?Number(file.durationSeconds||0):0,transcriptPath:'',filename:path.basename(file.originalname||'audio').slice(0,120),status:'queued',phase:'queued',progress:0,message:'En cola de procesamiento',createdAt:now,updatedAt:now,tickCount:0,lastTickAt:null,lastActivityAt:null,lastActivityType:null,currentProcess:null};
  job.tickRecorder=createTickRecorder(root,job);
  jobs.set(id,job);queue.push(job);
  record(job,'job_queued',{queuePosition:queue.length});
  drain().catch(e=>console.error('[transcription-queue]',e));
  return publicJob(job);
 }
 function get(id){cleanupExpired();const job=jobs.get(id);return job?publicJob(job):null;}
 async function getTicks(id){
  cleanupExpired();const job=jobs.get(id);if(!job)return null;
  return {jobId:id,ticks:await job.tickRecorder.readAll()};
 }
 function getDownload(id){cleanupExpired();const job=jobs.get(id);if(!job||job.status!=='completed'||!job.transcriptPath||!fs.existsSync(job.transcriptPath))return null;return {path:job.transcriptPath,filename:path.basename(job.filename,path.extname(job.filename))+'.txt'};}
 return {enqueue,get,getTicks,getDownload};
}
module.exports={createTranscriptionManager,runProcess,MAX_FILE_BYTES,MAX_DURATION_SECONDS};
