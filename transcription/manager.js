'use strict';
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto');
const {spawn}=require('child_process');
const MAX_FILE_BYTES=Number.parseInt(process.env.TRANSCRIPTION_MAX_FILE_BYTES||String(250*1024*1024),10);
const MAX_DURATION_SECONDS=Number.parseInt(process.env.TRANSCRIPTION_MAX_DURATION_SECONDS||String(2*60*60),10);
const TTL=3*60*60*1000,MAX_ACTIVE=1,MAX_PENDING=3;
function runProcess(binary,args,onOutput=()=>{},timeoutMs=12*60*60*1000){
 return new Promise((resolve,reject)=>{
  const child=spawn(binary,args,{stdio:['ignore','ignore','pipe']});let stderr='',settled=false;
  const timer=setTimeout(()=>child.kill('SIGKILL'),timeoutMs);timer.unref?.();
  child.stderr.on('data',chunk=>{const value=chunk.toString();stderr=(stderr+value).slice(-12000);onOutput(value);});
  child.once('error',error=>{if(settled)return;settled=true;clearTimeout(timer);reject(error);});
  child.once('close',(code,signal)=>{if(settled)return;settled=true;clearTimeout(timer);code===0?resolve({stderr}):reject(new Error('Proceso multimedia finalizado con código '+code+(signal?' (señal '+signal+')':'')+': '+stderr.slice(-2500)));});
 });
}
function createTranscriptionManager(options={}){
 const root=options.root||process.env.TRANSCRIPTION_DATA_DIR||path.join(os.tmpdir(),'mediagrab-transcriptions');
 const ffmpeg=options.ffmpeg||process.env.FFMPEG_BINARY||'ffmpeg';
 const ffprobe=options.ffprobe||process.env.FFPROBE_BINARY||'ffprobe';
 const whisper=options.whisper||process.env.WHISPER_CPP_BINARY||'whisper-cli';
 const model=options.model||process.env.WHISPER_MODEL_PATH||'';
 const threads=Math.max(1,Math.min(4,Number.parseInt(process.env.WHISPER_THREADS||'1',10)||2));
 const jobs=new Map(),queue=[];let active=0;
 function patch(job,values){Object.assign(job,values,{updatedAt:Date.now()});}
 function cleanupExpired(){
  const now=Date.now();
  for(const [id,job] of jobs){if(now-job.updatedAt<=TTL||job.status==='queued'||job.status==='processing')continue;jobs.delete(id);fs.promises.rm(job.directory,{recursive:true,force:true}).catch(()=>{});}
 }
 function publicJob(job){return {id:job.id,status:job.status,phase:job.phase,progress:job.progress,message:job.message,filename:job.filename,createdAt:job.createdAt,updatedAt:job.updatedAt,canDownload:job.status==='completed'&&fs.existsSync(job.transcriptPath)};}
 async function probeDuration(file){
  let output='';
  await new Promise((resolve,reject)=>{
   const child=spawn(ffprobe,['-v','error','-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1',file],{stdio:['ignore','pipe','pipe']});
   let errors='';child.stdout.on('data',chunk=>output+=chunk.toString());child.stderr.on('data',chunk=>errors=(errors+chunk.toString()).slice(-2000));
   child.once('error',reject);child.once('close',code=>code===0?resolve():reject(new Error('ffprobe: '+errors)));
  });
  const duration=Number(output.trim());
  if(!Number.isFinite(duration)||duration<=0)throw new Error('El archivo no contiene una pista multimedia válida.');
  if(duration>MAX_DURATION_SECONDS)throw new Error('El archivo supera la duración máxima permitida.');
  return duration;
 }
 async function processJob(job){
  try{
   patch(job,{status:'processing',phase:'validating',progress:1,message:'Validando el archivo multimedia'});
   const modelStat=await fs.promises.stat(model);
   if(!modelStat.isFile()||modelStat.size<1024*1024)throw new Error('El modelo de Whisper no está instalado o está incompleto.');
   const duration=await probeDuration(job.inputPath),audio=path.join(job.directory,'audio.wav');
   patch(job,{phase:'extracting-audio',progress:2,message:'Preparando el audio'});
   await runProcess(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-y','-i',job.inputPath,'-vn','-ac','1','-ar','16000','-c:a','pcm_s16le','-progress','pipe:2','-nostats',audio],output=>{
    const m=/out_time=(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(output);
    if(m){const seconds=Number(m[1])*3600+Number(m[2])*60+Number(m[3]);patch(job,{progress:Math.min(14,2+Math.floor(seconds/duration*12))});}
   });
   patch(job,{phase:'transcribing',progress:15,message:'Transcribiendo el contenido'});
   const outputBase=path.join(job.directory,'transcript');
   // Render ejecuta en CPU: desactivar GPU y flash-attention evita seleccionar
   // backends que no existen en el contenedor y hace explícito el modo compatible.
   await runProcess(whisper,['-m',model,'-f',audio,'-l','auto','-ng','-nfa','-otxt','-of',outputBase,'-pp','-t',String(threads)],output=>{
    const matches=[...output.matchAll(/(\d{1,3})%/g)];
    if(matches.length){const percent=Number(matches[matches.length-1][1]);patch(job,{progress:Math.max(15,Math.min(94,15+Math.floor(percent*0.79)))});}
   });
   patch(job,{phase:'checking-transcript',progress:96,message:'Verificando el texto generado'});
   const transcript=outputBase+'.txt',stat=await fs.promises.stat(transcript);
   if(!stat.size)throw new Error('El motor no generó una transcripción con contenido.');
   patch(job,{phase:'generating-download',progress:98,message:'Preparando el archivo de texto',transcriptPath:transcript});
   await fs.promises.rm(job.inputPath,{force:true}).catch(()=>{});await fs.promises.rm(audio,{force:true}).catch(()=>{});
   patch(job,{status:'completed',phase:'completed',progress:100,message:'Transcripción completada'});
  }catch(error){
   console.error('[transcription]',job.id,'phase='+job.phase,error);
   patch(job,{status:'failed',phase:'failed',progress:0,message:'No se pudo completar la transcripción. Comprueba el archivo e inténtalo de nuevo.'});
   await fs.promises.rm(job.directory,{recursive:true,force:true}).catch(()=>{});
  }
 }
 async function drain(){
  if(active>=MAX_ACTIVE)return;const job=queue.shift();if(!job)return;active++;
  try{await processJob(job);}finally{active--;drain().catch(e=>console.error('[transcription-queue]',e));}
 }
 async function enqueue(file){
  cleanupExpired();
  if(!file||!file.path||file.size>MAX_FILE_BYTES)throw new Error('Archivo no válido o demasiado grande.');
  if(queue.length+active>=MAX_PENDING)throw new Error('La cola de transcripciones está ocupada.');
  const id=crypto.randomBytes(16).toString('hex'),directory=path.join(root,id),inputPath=path.join(directory,'input.upload');
  await fs.promises.mkdir(directory,{recursive:true});await fs.promises.rename(file.path,inputPath);
  const now=Date.now(),job={id,directory,inputPath,transcriptPath:'',filename:path.basename(file.originalname||'archivo').slice(0,120),status:'queued',phase:'queued',progress:0,message:'En cola de procesamiento',createdAt:now,updatedAt:now};
  jobs.set(id,job);queue.push(job);drain().catch(e=>console.error('[transcription-queue]',e));return publicJob(job);
 }
 function get(id){cleanupExpired();const job=jobs.get(id);return job?publicJob(job):null;}
 function getDownload(id){cleanupExpired();const job=jobs.get(id);if(!job||job.status!=='completed'||!job.transcriptPath||!fs.existsSync(job.transcriptPath))return null;return {path:job.transcriptPath,filename:path.basename(job.filename,path.extname(job.filename))+'.txt'};}
 return {enqueue,get,getDownload};
}
module.exports={createTranscriptionManager,runProcess,MAX_FILE_BYTES,MAX_DURATION_SECONDS};
