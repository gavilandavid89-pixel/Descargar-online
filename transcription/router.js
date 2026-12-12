'use strict';
const express=require('express'),fs=require('fs'),os=require('os'),path=require('path'),crypto=require('crypto'),multer=require('multer'),rateLimit=require('express-rate-limit');
const {createTranscriptionManager,MAX_FILE_BYTES}=require('./manager');
function isAllowedRemoteAudioUrl(value){
 try{const parsed=new URL(value);const host=parsed.hostname.toLowerCase().replace(/\.$/,'');return parsed.protocol==='https:'&&!parsed.username&&!parsed.password&&['gendownload.com','dl.gendownload.com'].includes(host)&&parsed.pathname==='/api/stream'&&Boolean(parsed.searchParams.get('t'))&&/^\d+$/.test(parsed.searchParams.get('i')||'');}catch{return false;}
}
function createTranscriptionRouter(options={}){
 const router=express.Router(),uploadRoot=options.uploadRoot||process.env.TRANSCRIPTION_DATA_DIR||path.join(os.tmpdir(),'mediagrab-transcription-uploads');
 const uploadLimiter=rateLimit({windowMs:60*60*1000,limit:3,standardHeaders:'draft-7',legacyHeaders:false,message:{error:'Has alcanzado el límite temporal de nuevas transcripciones. Inténtalo más tarde.'}});
 fs.mkdirSync(uploadRoot,{recursive:true});const manager=options.manager||createTranscriptionManager(options);
 const extensions=new Set(['.mp4','.m4v','.mov','.webm','.mkv','.avi','.mpeg','.mpg','.mp3','.m4a','.aac','.wav','.ogg','.opus','.flac','.wma']);
 const upload=multer({storage:multer.diskStorage({destination:(_r,_f,cb)=>cb(null,uploadRoot),filename:(_r,_f,cb)=>cb(null,crypto.randomBytes(16).toString('hex')+'.upload')}),limits:{fileSize:MAX_FILE_BYTES,files:1},fileFilter:(_r,file,cb)=>{
  const mime=String(file.mimetype||'').toLowerCase(),ext=path.extname(file.originalname||'').toLowerCase();
  if(mime.startsWith('video/')||mime.startsWith('audio/')||extensions.has(ext))return cb(null,true);
  cb(new Error('Selecciona un archivo de vídeo o audio compatible.'));
 }});
 router.post('/jobs',uploadLimiter,(req,res,next)=>upload.single('file')(req,res,error=>{
  if(error){const tooLarge=error.code==='LIMIT_FILE_SIZE';return res.status(tooLarge?413:400).json({error:tooLarge?'El archivo supera el tamaño máximo permitido.':'No se pudo recibir el archivo.'});}next();
 }),async(req,res)=>{
  if(!req.file)return res.status(400).json({error:'Selecciona un archivo para transcribir.'});
  try{const job=await manager.enqueue({...req.file,externalConsent:req.body?.externalConsent==='true'});res.setHeader('Cache-Control','no-store');return res.status(202).json(job);}
  catch(error){await fs.promises.rm(req.file.path,{force:true}).catch(()=>{});console.error('[transcription-upload]',error);const busy=/cola.*ocupada/i.test(String(error.message||''));return res.status(busy?429:400).json({error:busy?'Hay varias transcripciones en curso. Inténtalo más tarde.':'No se pudo iniciar la transcripción. Comprueba el archivo e inténtalo de nuevo.'});}
 });
 router.post('/jobs/from-source',rateLimit({windowMs:60*60*1000,limit:3,standardHeaders:'draft-7',legacyHeaders:false,message:{error:'Has alcanzado el límite temporal de transcripciones desde enlaces. Inténtalo más tarde.'}}),async(req,res)=>{
  if(typeof options.resolveSource!=='function')return res.status(503).json({error:'La transcripción desde enlaces todavía no está disponible.'});
  const formatId=String(req.body?.formatId||'');
  if(!/^[a-f0-9]{36}$/.test(formatId))return res.status(400).json({error:'La pista seleccionada no es válida. Analiza el enlace otra vez.'});
  let source;
  try{
   source=await options.resolveSource(formatId);
   if(!source?.path&&!source?.url)throw new Error('No se pudo preparar la pista de audio.');
   if(source.url&&!isAllowedRemoteAudioUrl(source.url))throw new Error('El enlace de audio remoto no pertenece al proveedor permitido.');
   const stat=source.path?await fs.promises.stat(source.path):null;
   if(source.url&&typeof source.openStream!=='function')throw new Error('No se pudo preparar el flujo remoto de audio.');
    const subtitleSourceUrl=typeof source.subtitleSourceUrl==='string'&&source.subtitleSourceUrl.length<=2048?source.subtitleSourceUrl:null;
    const job=await manager.enqueue(source.url?{openStream:source.openStream,size:Number(source.size||0),durationSeconds:Number(source.durationSeconds||0),subtitleSourceUrl,externalConsent:req.body?.externalConsent===true,originalname:source.filename||'audio'}:{path:source.path,size:stat.size,subtitleSourceUrl,externalConsent:req.body?.externalConsent===true,originalname:source.filename||'audio'});
   if(source.path)await fs.promises.rm(path.dirname(source.path),{recursive:true,force:true}).catch(()=>{});
   res.setHeader('Cache-Control','no-store');return res.status(202).json(job);
  }catch(error){
   if(source?.path)await fs.promises.rm(path.dirname(source.path),{recursive:true,force:true}).catch(()=>{});
   console.error('[transcription-source]',error);
   const busy=/cola.*ocupada/i.test(String(error.message||'')),large=/tamaño máximo/i.test(String(error.message||''));
   return res.status(busy?429:large?413:400).json({error:busy?'Hay varias transcripciones en curso. Inténtalo más tarde.':large?'La pista supera el tamaño máximo permitido.':'No se pudo preparar el audio de este enlace. Analiza el vídeo otra vez o sube el archivo.'});
  }
 });
 router.get('/jobs/:id',(req,res)=>{
  if(!/^[a-f0-9]{32}$/.test(String(req.params.id||'')))return res.status(400).json({error:'Solicitud no válida.'});
  const job=manager.get(req.params.id);if(!job)return res.status(404).json({error:'No se encontró esta transcripción.'});
  res.setHeader('Cache-Control','no-store');return res.json(job);
 });
 router.get('/jobs/:id/ticks',async(req,res)=>{
  if(!/^[a-f0-9]{32}$/.test(String(req.params.id||'')))return res.status(400).json({error:'Solicitud no válida.'});
  try{
   const history=await manager.getTicks(req.params.id);
   if(!history)return res.status(404).json({error:'No se encontró esta transcripción.'});
   res.setHeader('Cache-Control','no-store');
   return res.json(history);
  }catch(error){
   console.error('[transcription-ticks]',req.params.id,error);
   return res.status(500).json({error:'No se pudo consultar el historial de actividad.'});
  }
 });
 router.get('/jobs/:id/download',(req,res)=>{
  if(!/^[a-f0-9]{32}$/.test(String(req.params.id||'')))return res.status(400).json({error:'Solicitud no válida.'});
  const file=manager.getDownload(req.params.id);if(!file)return res.status(409).json({error:'La transcripción todavía no está disponible.'});
  return res.download(file.path,file.filename,error=>{if(error)console.error('[transcription-download]',error);});
 });
 router.use((error,_req,res,_next)=>{console.error('[transcription-router]',error);if(!res.headersSent)return res.status(400).json({error:'No se pudo procesar la solicitud.'});});
 return router;
}
module.exports={createTranscriptionRouter,isAllowedRemoteAudioUrl};
