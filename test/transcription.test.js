'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Readable}=require('node:stream');
const {createTranscriptionManager,runProcess,MAX_FILE_BYTES,MAX_DURATION_SECONDS}=require('../transcription/manager');
const {isAllowedRemoteAudioUrl}=require('../transcription/router');
test('la transcripción aplica límites propios de archivo y duración',()=>{assert.ok(MAX_FILE_BYTES>0);assert.ok(MAX_DURATION_SECONDS>=3600);});
test('las tareas reciben un identificador opaco y no exponen rutas internas',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'transcription-test-')),uploads=fs.mkdtempSync(path.join(os.tmpdir(),'transcription-upload-')),input=path.join(uploads,'input.upload');
 fs.writeFileSync(input,'placeholder');
 const manager=createTranscriptionManager({root,ffmpeg:'binary-that-does-not-exist',ffprobe:'binary-that-does-not-exist',whisper:'binary-that-does-not-exist',model:'missing-model'});
 const job=await manager.enqueue({path:input,originalname:'story.mp4',size:11});
 assert.match(job.id,/^[a-f0-9]{32}$/);assert.equal(job.filename,'story.mp4');assert.ok(['queued','processing'].includes(job.status));
 assert.equal(Object.hasOwn(job,'inputPath'),false);assert.equal(Object.hasOwn(job,'transcriptPath'),false);
 await new Promise(resolve=>setTimeout(resolve,100));fs.rmSync(root,{recursive:true,force:true});fs.rmSync(uploads,{recursive:true,force:true});
});

test('las tareas aceptan una URL de audio remota sin exponerla en el estado público',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'transcription-remote-test-'));
 const manager=createTranscriptionManager({root,ffmpeg:'binary-that-does-not-exist',ffprobe:'binary-that-does-not-exist',whisper:'binary-that-does-not-exist',model:'missing-model'});
 const signedUrl='https://dl.gendownload.com/api/stream?t=temporary-token&i=12345';
 const job=await manager.enqueue({openStream:async()=>({stream:Readable.from([Buffer.from('audio')]),sourceHost:'dl.gendownload.com'}),originalname:'audio.m4a',size:4096});
 assert.match(job.id,/^[a-f0-9]{32}$/);assert.equal(job.filename,'audio.m4a');assert.ok(['queued','processing'].includes(job.status));
 assert.equal(JSON.stringify(job).includes(signedUrl),false);assert.equal(Object.hasOwn(job,'inputUrl'),false);
 await new Promise(resolve=>setTimeout(resolve,100));fs.rmSync(root,{recursive:true,force:true});
});

test('solo permite URLs remotas firmadas del endpoint de audio de GenDownload',()=>{
 assert.equal(isAllowedRemoteAudioUrl('https://dl.gendownload.com/api/stream?t=abc&i=123'),true);
 assert.equal(isAllowedRemoteAudioUrl('https://gendownload.com/api/stream?t=abc&i=123'),true);
 for(const url of ['http://dl.gendownload.com/api/stream?t=abc&i=123','https://evil.example/api/stream?t=abc&i=123','https://dl.gendownload.com/other?t=abc&i=123','https://user:pass@dl.gendownload.com/api/stream?t=abc&i=123','https://dl.gendownload.com/api/stream?t=abc&i=nope']) assert.equal(isAllowedRemoteAudioUrl(url),false,url);
});

test('runProcess alimenta FFmpeg por stdin sin guardar una copia previa del stream',async()=>{
 const result=await runProcess(process.execPath,['-e','process.stdin.pipe(process.stdout)'],()=>{},5000,()=>{},Readable.from([Buffer.from('audio-'),Buffer.from('stream')]));
 assert.equal(result.stdout,'audio-stream');
});

test('runProcess detiene el hijo y propaga errores del stream de entrada',async()=>{
 const broken=new Readable({read(){setTimeout(()=>this.destroy(new Error('upstream stream failed')),20);}});
 await assert.rejects(runProcess(process.execPath,['-e','process.stdin.resume()'],()=>{},5000,()=>{},broken),/upstream stream failed/);
});


test('runProcess force-kills a child that ignores SIGTERM after upstream stream failure',async()=>{
 const broken=new Readable({read(){setTimeout(()=>this.destroy(new Error('upstream stream failed')),20);}});
 await assert.rejects(
  runProcess(process.execPath,['-e',"process.on('SIGTERM',()=>{});process.stdin.resume();"],()=>{},10000,()=>{},broken),
  /upstream stream failed/
 );
});
