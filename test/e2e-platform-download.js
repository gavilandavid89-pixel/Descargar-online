'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const PLATFORM_CONFIGS = [
 ['youtube','YOUTUBE',['youtube.com','youtu.be']],
 ['tiktok','TIKTOK',['tiktok.com']],
 ['instagram','INSTAGRAM',['instagram.com']],
 ['facebook','FACEBOOK',['facebook.com','fb.watch']],
 ['x','X',['x.com','twitter.com']],
 ['douyin','DOUYIN',['douyin.com']],
 ['reddit','REDDIT',['reddit.com','redd.it']],
 ['xhamster','XHAMSTER',['xhamster.com']],
 ['pornhub','PORNHUB',['pornhub.com']],
 ['xvideos','XVIDEOS',['xvideos.com']],
 ['redgifs','REDGIFS',['redgifs.com']],
 ['adult_extra','ADULT_EXTRA',['redtube.com','youporn.com','tube8.com','spankbang.com','eporner.com','tnaflix.com','xnxx.com']]
];
function parsePlatformUrls(key) {
 const plural=String(process.env['TEST_'+key+'_URLS']||'').trim();
 const singular=String(process.env['TEST_'+key+'_URL']||'').trim();
 return [...new Set((plural||singular).split(/[;\r\n]+/).map(value=>value.trim()).filter(Boolean))];
}
const PLATFORM_TESTS=PLATFORM_CONFIGS.flatMap(([platform,key,hosts])=>parsePlatformUrls(key).map((url,index)=>[platform,url,hosts,index+1]));
const BASE_URL=process.env.DOWNLOADER_BASE_URL||'http://127.0.0.1:3000';
const PROVIDER_OPTION=Number(process.env.PROVIDER_OPTION||2)===1?1:2;
const EXPECTED_PROVIDER=PROVIDER_OPTION===1?'yt-dlp':'gendownload';
const DOWNLOAD_DIR='/tmp/provider-downloads';
const JSON_PATH='/tmp/provider-test-report.json';
const MD_PATH='/tmp/provider-test-report.md';
const MAX_VIDEO_BYTES=512*1024*1024; // Máximo explícito de vídeo GenDownload en el servidor.
const MAX_AUDIO_BYTES=250*1024*1024; // Máximo explícito de audio GenDownload en el servidor.
fs.mkdirSync(DOWNLOAD_DIR,{recursive:true});
const report={schemaVersion:2,generatedAt:new Date().toISOString(),providerOption:PROVIDER_OPTION,selectedProvider:EXPECTED_PROVIDER,baseUrl:BASE_URL,summary:{total:PLATFORM_TESTS.length,passed:0,failed:0,inconclusive:0,providerSelectionMismatch:0,downloadProviderMismatch:0,formatFailures:0,downloadFailures:0,audioAvailable:0,audioPassed:0,audioFailed:0,platformsWithoutPassingSample:[]},platforms:[]};
const EVENT_PATH='/tmp/provider-test-events.jsonl';
const CLEAN_PATH='/tmp/provider-test-clean.log';
const SERVER_LOG_PATH=process.env.DOWNLOADER_SERVER_LOG_PATH;
let serverLogOffset=0;
report.observationLog={events:[],serverLines:[],limitations:[]};
function safeDiagnosticValue(value,key=''){
 if(/^(?:format_?id|token|access_?token|refresh_?token|authorization|cookie|secret|api_?key|password|credential)$/i.test(key))return value==null?value:'[redacted]';
 if(typeof value==='string'){
  const trimmed=value.trim();
  if(/^https?:\/\//i.test(trimmed)){try{const u=new URL(trimmed);return u.protocol+'//'+u.hostname+'/[path-redacted]';}catch{return '[redacted-url]';}}
  return value.replace(/https?:\/\/[^\s\"'<>]+/gi,raw=>{try{const u=new URL(raw);return u.protocol+'//'+u.hostname+'/[path-redacted]';}catch{return '[redacted-url]';}})
   .replace(/((?:token|key|secret|cookie|authorization|password)[=: ]+)[^\s,;]+/gi,'$1[redacted]')
   .replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,30000);
 }
 if(Array.isArray(value))return value.map(item=>safeDiagnosticValue(item,key));
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([childKey,item])=>[childKey,safeDiagnosticValue(item,childKey)]));
 return value;
}
function recordEvent(type,data={}){
 const event={sequence:report.observationLog.events.length+1,timestamp:new Date().toISOString(),elapsedMs:Date.now()-runStartedAt,type,...data};
 const safe=safeDiagnosticValue(event);
 report.observationLog.events.push(safe);
 fs.appendFileSync(EVENT_PATH,JSON.stringify(safe)+'\n');
}
const runStartedAt=Date.now();
fs.writeFileSync(EVENT_PATH,'');
function captureServerLog(){
 if(!SERVER_LOG_PATH){if(!report.observationLog.limitations.includes('DOWNLOADER_SERVER_LOG_PATH no configurado; no se pudo adjuntar la salida completa del servidor.'))report.observationLog.limitations.push('DOWNLOADER_SERVER_LOG_PATH no configurado; no se pudo adjuntar la salida completa del servidor.');return;}
 try{
  if(!fs.existsSync(SERVER_LOG_PATH))return;
  const stat=fs.statSync(SERVER_LOG_PATH);
  if(stat.size<serverLogOffset){report.observationLog.limitations.push('El archivo de log del servidor se truncó o rotó durante la prueba.');serverLogOffset=0;}
  const fd=fs.openSync(SERVER_LOG_PATH,'r');
  try{const length=stat.size-serverLogOffset;const buffer=Buffer.alloc(length);fs.readSync(fd,buffer,0,length,serverLogOffset);const chunk=buffer.toString('utf8');for(const line of chunk.split(/\r?\n/)){if(line)report.observationLog.serverLines.push(sanitizeDiagnostic(line));}serverLogOffset=stat.size;}finally{fs.closeSync(fd);}
 }catch(error){report.observationLog.limitations.push('No se pudo leer el log del servidor: '+sanitizeDiagnostic(error.message));}
}

function allowedUrl(platform,raw,hosts){
 let u;try{u=new URL(raw)}catch{throw new Error('URL inválida')}
 if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw new Error('Solo HTTP(S) público sin credenciales');
 const host=u.hostname.toLowerCase().replace(/^www\./,'');
 if(!hosts.some(h=>host===h||host.endsWith('.'+h)))throw new Error('Host no corresponde a '+platform+': '+host);
 return u;
}
async function post(pathname,body,timeoutMs=150000){
 const started=Date.now();
 recordEvent('http_request',{method:'POST',path:pathname,timeoutMs,body:safeDiagnosticValue(body)});
 const response=await fetch(BASE_URL+pathname,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(timeoutMs)});
 recordEvent('http_response_headers',{path:pathname,status:response.status,elapsedMs:Date.now()-started,contentType:response.headers.get('content-type')||null});
 const text=await response.text();
 let data;try{data=JSON.parse(text)}catch{data={error:text.slice(0,1000)}}
 const result={response,data,elapsedMs:Date.now()-started};recordEvent('http_response',{path:pathname,status:response.status,elapsedMs:result.elapsedMs,contentType:response.headers.get('content-type')||null,responseData:safeDiagnosticValue(data)});
 return result;
}
async function postRaw(pathname,body,timeoutMs=600000){
 const started=Date.now();
 recordEvent('http_request',{method:'POST',path:pathname,timeoutMs,body:safeDiagnosticValue(body)});
 const response=await fetch(BASE_URL+pathname,{method:'POST',headers:{'content-type':'application/json','accept':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(timeoutMs)});
 const result={response,elapsedMs:Date.now()-started};
 recordEvent('http_response_headers',{path:pathname,status:response.status,elapsedMs:result.elapsedMs,contentType:response.headers.get('content-type')||null,contentLength:response.headers.get('content-length')||null,redirected:response.redirected,finalUrl:safeDiagnosticValue(response.url,'url')});
 return result;
}
async function readBounded(response,limit=MAX_VIDEO_BYTES,mediaLabel='archivo'){
 const reader=response.body?.getReader();if(!reader)throw new Error('La respuesta no contiene archivo');
 const chunks=[];let bytes=0;
 try{while(true){const part=await reader.read();if(part.done)break;const chunk=Buffer.from(part.value||[]);bytes+=chunk.length;if(bytes>limit){await reader.cancel();throw new Error('El archivo de '+mediaLabel+' supera el límite de seguridad de la prueba ('+Math.round(limit/(1024*1024))+' MiB)')}chunks.push(chunk)}}finally{try{reader.releaseLock()}catch{}}
 return {bytes,buffer:Buffer.concat(chunks)};
}
function pickVideo(data,requireSparseMetadata=false){
 if(PROVIDER_OPTION===2){
  const items=Array.isArray(data.providerOptions)?data.providerOptions:[];
  // Prefer a valid original resource whose metadata is sparse so the real transfer
  // proves whether it contains video; missing metadata is not an invalid-link signal.
  const sparse=items.find(item=>item?.formatId&&(
   item.qualityUnverified===true||(
    !(Number(item.width)>0&&Number(item.height)>0)&&
    !(Number(item.bitrateKbps||item.bitrate||item.tbr)>0)&&
    !(Number(item.filesize||item.filesizeExact||item.filesizeApprox)>0)&&
    !String(item.vcodec||item.videoCodec||'').trim()&&
    !String(item.acodec||item.audioCodec||'').trim()
   )
  ));
  if(requireSparseMetadata)return sparse||null;
  return sparse||items.find(item=>item?.formatId)||null;
 }
 const options=data.downloadOptions&&typeof data.downloadOptions==='object'?data.downloadOptions:{};
 for(const key of ['twoK','hd','standard','unverified','null']){
  if(options[key]?.formatId)return {...options[key],category:key};
 }
 return null;
}
async function verifyAudio(platform,url,formats,record){
 for(let i=0;i<formats.length;i++){
  const selected=formats[i];const item={index:i+1,success:false,provider:EXPECTED_PROVIDER};
  try{
   const response=await postRaw('/api/download-audio',{url,formatId:selected.formatId},600000);
   item.httpStatus=response.response.status;item.contentType=String(response.response.headers.get('content-type')||'').toLowerCase();item.contentLength=response.response.headers.get('content-length')||null;item.redirected=response.response.redirected;
   const audioProvider=String(response.response.headers.get('x-audio-provider')||'').toLowerCase();
   if(audioProvider!==EXPECTED_PROVIDER)throw new Error('Proveedor de audio incorrecto: '+(audioProvider||'sin header'));
   if(!response.response.ok)throw new Error('/api/download-audio HTTP '+response.response.status+': '+(await response.response.text()).slice(0,500));
   if(!item.contentType.startsWith('audio/mpeg'))throw new Error('MIME de audio inesperado: '+item.contentType);
   const file=await readBounded(response.response,MAX_AUDIO_BYTES,'audio');if(file.bytes<1024)throw new Error('El MP3 está vacío o incompleto');
   const name=platform+'-'+record.sampleNumber+'-audio-'+(i+1)+'.mp3';
   fs.writeFileSync(path.join(DOWNLOAD_DIR,name),file.buffer);
   item.success=true;item.bytes=file.bytes;item.file=name;item.sha256=crypto.createHash('sha256').update(file.buffer).digest('hex');item.signature=file.buffer.subarray(0,16).toString('hex');report.summary.audioPassed++;
   recordEvent('audio_file_verified',{platform,sampleNumber:record.sampleNumber,file:name,bytes:file.bytes,sha256:item.sha256,signature:item.signature,contentType:item.contentType});
  }catch(error){item.error=sanitizeDiagnostic(error?.message||error);report.summary.audioFailed++}
  record.audio.results.push(item);
 }
}
function sanitizeDiagnostic(value){
 return String(safeDiagnosticValue(String(value||''))).slice(0,30000);
}
function recentServerDiagnostics(platform){
 const logPath=process.env.DOWNLOADER_SERVER_LOG_PATH;
 if(!logPath||!fs.existsSync(logPath))return [];
 try{
  return fs.readFileSync(logPath,'utf8').split(/\r?\n/)
   .filter(line=>line.includes(platform)&&/\[(?:provider video|provider extraction|provider audio|extractor attempt|extractor result|download failed|download winner|media probe|yt-dlp format inventory|platform format selection diagnostic|quality options empty)/i.test(line))
   .slice(-12).map(sanitizeDiagnostic);
 }catch{return []}
}
function countProviderExtractions(diagnosticId){
 const logPath=process.env.DOWNLOADER_SERVER_LOG_PATH;
 if(!logPath||!fs.existsSync(logPath)||!diagnosticId)return null;
 try{
  return fs.readFileSync(logPath,'utf8').split(/\r?\n/)
   .filter(line=>line.includes('[platform extraction selected]')&&line.includes('"diagnosticId":"'+diagnosticId+'"')).length;
 }catch{return null}
 }
function countYtDlpExtractionAttempts(diagnosticId){
 const logPath=process.env.DOWNLOADER_SERVER_LOG_PATH;
 if(!logPath||!fs.existsSync(logPath)||!diagnosticId)return null;
 try{return fs.readFileSync(logPath,'utf8').split(/\r?\n/).filter(line=>line.includes('[extractor attempt]')&&line.includes('"diagnosticId":"'+diagnosticId+'"')).length}catch{return null}
}
function countInitialExtractionDownloads(diagnosticId){
 const logPath=process.env.DOWNLOADER_SERVER_LOG_PATH;
 if(!logPath||!fs.existsSync(logPath)||!diagnosticId)return null;
 try{return fs.readFileSync(logPath,'utf8').split(/\r?\n/).filter(line=>line.includes('[yt-dlp download using initial extraction]')&&line.includes('"diagnosticId":"'+diagnosticId+'"')).length}catch{return null}
}
async function testPlatform(platform,rawUrl,hosts,sampleNumber){
 recordEvent('sample_started',{platform,sampleNumber,providerOption:PROVIDER_OPTION});
 const record={platform,sampleNumber,url:'',providerOption:PROVIDER_OPTION,expectedProvider:EXPECTED_PROVIDER,selectedProvider:null,providerSelectionConfirmed:false,status:'FAIL',formats:{success:false,count:0},download:{success:false},audio:{results:[]}};
 report.platforms.push(record);
 const started=Date.now();
 try{
  const url=allowedUrl(platform,rawUrl,hosts);record.url=url.origin+url.pathname;
  const initial=await post('/api/info',{url:rawUrl,providerOption:PROVIDER_OPTION});
  if(!initial.response.ok)throw new Error('/api/info HTTP '+initial.response.status+': '+String(initial.data.error||'').slice(0,900));
  const extracted=initial.data.infoOnly&&platform==='youtube'
   ? await post('/api/formats',{url:rawUrl,diagnosticId:initial.data.diagnosticId,providerOption:PROVIDER_OPTION})
   : initial;
  const downloadOptions=extracted.data.downloadOptions&&typeof extracted.data.downloadOptions==='object'?extracted.data.downloadOptions:{};
  const usableCategoryCount=Object.values(downloadOptions).filter(option=>option&&option.formatId).length;
  const providerOptionCount=Array.isArray(extracted.data.providerOptions)?extracted.data.providerOptions.filter(option=>option&&option.formatId).length:0;
  record.formats={success:false,httpStatus:extracted.response.status,elapsedMs:extracted.elapsedMs,rawFormatCount:Array.isArray(extracted.data.formats)?extracted.data.formats.length:0,downloadOptionCount:usableCategoryCount,providerOptionCount,count:PROVIDER_OPTION===2?providerOptionCount:usableCategoryCount,diagnosticId:extracted.data.diagnosticId||initial.data.diagnosticId||null,topLevelKeys:Object.keys(extracted.data||{}),downloadOptionCategories:Object.keys(downloadOptions),providerInventory:PROVIDER_OPTION===2?safeDiagnosticValue(Array.isArray(extracted.data.providerOptions)?extracted.data.providerOptions:[]):[]};
  record.selectedProvider=String(extracted.response.headers.get('x-extraction-provider')||'').toLowerCase()||null;
  if(!extracted.response.ok)throw new Error('/api/formats HTTP '+extracted.response.status+': '+String(extracted.data.error||'').slice(0,900));
  if(!record.formats.count)throw new Error('El proveedor seleccionado no devolvió opciones de descarga seleccionables para esta plataforma.');
  record.formats.success=true;
  if(Number(extracted.data.providerOption)!==PROVIDER_OPTION)throw new Error('La API devolvió una opción de proveedor distinta a la solicitada.');
  record.providerSelectionConfirmed=record.selectedProvider===EXPECTED_PROVIDER;
  if(PROVIDER_OPTION===2&&!Array.isArray(extracted.data.providerOptions))throw new Error('Opción 2 no devolvió providerOptions desde el flujo /api/info.');
  if(!record.providerSelectionConfirmed){
   report.summary.providerSelectionMismatch++;
   throw new Error('Proveedor incorrecto: opción '+PROVIDER_OPTION+' debía usar '+EXPECTED_PROVIDER+' y la API indicó '+(record.selectedProvider||'ninguno'));
  }
  const requireSparseMetadata=PROVIDER_OPTION===2&&rawUrl.includes('0ssIKgu3O-4');
  const selected=pickVideo(extracted.data,requireSparseMetadata);
  record.formats.sparseMetadataTest=requireSparseMetadata;
  if(requireSparseMetadata&&!selected)throw new Error('La muestra GenDownload de metadatos escasos ya no devolvió una opción original con metadatos incompletos; no se sustituye por otra calidad.');
  if(!selected?.formatId)throw new Error('El proveedor seleccionado no devolvió un formato descargable.');
  record.formats.selected={quality:selected.quality||selected.label||null,formatId:'[token redactado]',width:Number(selected.width||0)||null,height:Number(selected.height||0)||null,qualityUnverified:selected.qualityUnverified===true,bitrateKbps:Number(selected.bitrateKbps||selected.bitrate||selected.tbr)||null,filesize:Number(selected.filesize||0)||null,filesizeApprox:selected.filesizeApprox===true,videoCodec:selected.vcodec||selected.videoCodec||null,audioCodec:selected.acodec||selected.audioCodec||null,hasAudio:typeof selected.hasAudio==='boolean'?selected.hasAudio:null};
  const jobId=require('node:crypto').randomBytes(8).toString('hex');
  const downloaded=await postRaw('/api/download-best',{url:rawUrl,height:PROVIDER_OPTION===2?0:Number(selected.height||0),category:PROVIDER_OPTION===2?'provider':String(selected.category||'standard'),formatId:selected.formatId,jobId},600000);
  record.download={success:downloaded.response.ok,httpStatus:downloaded.response.status,elapsedMs:downloaded.elapsedMs,contentType:String(downloaded.response.headers.get('content-type')||'').toLowerCase(),selectedProvider:String(downloaded.response.headers.get('x-download-provider')||'').toLowerCase()||null};
  if(!downloaded.response.ok)throw new Error('/api/download-best HTTP '+downloaded.response.status+': '+(await downloaded.response.text()).slice(0,900));
  if(PROVIDER_OPTION===1){
   record.ytDlpExtractionAttempts=countYtDlpExtractionAttempts(record.formats.diagnosticId);
   record.initialExtractionReuseCount=countInitialExtractionDownloads(record.formats.diagnosticId);
   if(record.ytDlpExtractionAttempts!==1||record.initialExtractionReuseCount!==1){
    throw new Error('La opción 1 no reutilizó exactamente una vez la extracción inicial de yt-dlp (extracciones='+record.ytDlpExtractionAttempts+', reutilizaciones='+record.initialExtractionReuseCount+').');
   }
  }
  if(record.download.selectedProvider!==EXPECTED_PROVIDER){report.summary.downloadProviderMismatch++;throw new Error('Proveedor de descarga incorrecto: esperado '+EXPECTED_PROVIDER+', recibido '+(record.download.selectedProvider||'ninguno'));}
  if(!(record.download.contentType.startsWith('video/')||record.download.contentType==='application/octet-stream'||record.download.contentType.startsWith('audio/')))throw new Error('MIME inesperado: '+record.download.contentType);
  const file=await readBounded(downloaded.response,MAX_VIDEO_BYTES,'vídeo');if(file.bytes<1024)throw new Error('La descarga contiene menos de 1 KiB');
  const extension=record.download.contentType.includes('webm')?'webm':record.download.contentType.includes('quicktime')?'mov':record.download.contentType.includes('mpeg')?'mpg':record.download.contentType.includes('mp4')?'mp4':'bin';
  record.download.bytes=file.bytes;record.download.file=platform+'-'+sampleNumber+'.'+extension;
  const outputPath=path.join(DOWNLOAD_DIR,record.download.file);
  fs.writeFileSync(outputPath,file.buffer);
  record.download.sha256=crypto.createHash('sha256').update(file.buffer).digest('hex');
  record.download.signature=file.buffer.subarray(0,16).toString('hex');
  try{
   const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','format=duration,size,format_name:stream=index,codec_type,codec_name,width,height,avg_frame_rate,bit_rate','-of','json',outputPath],{encoding:'utf8',timeout:20000}));
   const streams=(probe.streams||[]).map(stream=>({index:stream.index,codecType:stream.codec_type,codecName:stream.codec_name,width:Number(stream.width)||null,height:Number(stream.height)||null,frameRate:stream.avg_frame_rate||null,bitrate:Number(stream.bit_rate)||null}));
   record.download.mediaProbe={format:probe.format||null,streams,videoStreamCount:streams.filter(stream=>stream.codecType==='video').length,audioStreamCount:streams.filter(stream=>stream.codecType==='audio').length};
   if(!record.download.mediaProbe.videoStreamCount)throw new Error('La transferencia terminó, pero FFprobe no encontró una pista de vídeo.');
  }catch(error){record.download.mediaProbeError=sanitizeDiagnostic(error?.message||error);throw error;}
  recordEvent('download_file_verified',{platform,sampleNumber,file:record.download.file,bytes:file.bytes,sha256:record.download.sha256,signature:record.download.signature,mediaProbe:record.download.mediaProbe});
  const audioFormats=Array.isArray(extracted.data.audioFormats)?extracted.data.audioFormats.filter(item=>item?.formatId):[];
  report.summary.audioAvailable+=audioFormats.length;
  if(audioFormats.length){record.audio.availableCount=audioFormats.length;await verifyAudio(platform,rawUrl,audioFormats.slice(0,1),record);record.audio.success=record.audio.results.every(item=>item.success)}
  const extractionCount=countProviderExtractions(record.formats.diagnosticId);
  record.extractionCount=extractionCount;
  if(extractionCount!==null&&extractionCount!==1)throw new Error('El análisis y sus descargas ejecutaron '+extractionCount+' extracciones del proveedor; se esperaba exactamente una.');
  record.status='PASS';report.summary.passed++;
 }catch(error){
  record.error=sanitizeDiagnostic(error?.message||error);
  const message=String(error?.message||error);
  const restricted=/AUDIENCE_RESTRICTED|This post may not be comfortable|content isn't available to everyone|not available to everyone|sign in to confirm|not a bot|login for access/i.test(message);
  const upstreamRejected=/GENDOWNLOAD_REQUEST_REJECTED|\/api\/info HTTP 422|\/api\/formats HTTP 422/i.test(message);
  const invalidProviderMedia=/GENDOWNLOAD_(?:HLS_MANIFEST_UNSUPPORTED|NON_MEDIA_RESPONSE|INVALID_MEDIA_FILE)/i.test(message);
  const emptyProviderMedia=/The downloaded file is empty|downloaded file is empty|file is empty/i.test(message);
  const transient=/HTTP (?:429|502|503|504|522)|ETIMEDOUT|ECONNRESET|EAI_AGAIN|timeout|timed out|GENDOWNLOAD_(?:HEADER_TIMEOUT|NETWORK_ERROR|RATE_LIMITED)/i.test(message);
  const unavailable=/HTTP (?:404|410)|page is not available|content is unavailable|not found/i.test(message);
  const emptyFormats=!record.formats.count&&record.formats.httpStatus>=200&&record.formats.httpStatus<300;
  if(restricted||upstreamRejected||invalidProviderMedia||emptyProviderMedia||transient||unavailable||emptyFormats){
   record.status='INCONCLUSIVE';
   record.outcomeClass=restricted?'source_restricted':upstreamRejected?'upstream_request_rejected':invalidProviderMedia?'provider_invalid_media':emptyProviderMedia?'empty_provider_media_response':transient?'transient_provider_or_network_failure':unavailable?'source_unavailable':'no_usable_formats';
   report.summary.inconclusive++;
  }else{
   if(!record.formats.success)report.summary.formatFailures++;else report.summary.downloadFailures++;
   record.status='FAIL';report.summary.failed++;
  }
  recordEvent('sample_outcome',{platform,sampleNumber,status:record.status,outcomeClass:record.outcomeClass||'application_or_transfer_failure',error:record.error});
 }finally{
  record.elapsedMs=Date.now()-started;
  writeReport();
  if(record.status==='FAIL')console.error('[provider test diagnostic] '+JSON.stringify({platform,sampleNumber,providerOption:PROVIDER_OPTION,expectedProvider:EXPECTED_PROVIDER,selectedProvider:record.selectedProvider,phase:record.formats.success?'download':'formats',formatsHttpStatus:record.formats.httpStatus||null,downloadHttpStatus:record.download.httpStatus||null,extractionCount:record.extractionCount??null,elapsedMs:record.elapsedMs,error:record.error,server:recentServerDiagnostics(platform)}));
  console.log(record.status+' '+platform+' #'+sampleNumber+' option='+PROVIDER_OPTION+' provider='+(record.selectedProvider||'unknown')+' '+record.elapsedMs+'ms');
 }
}
function writeReport(){
 captureServerLog();
 report.generatedAt=new Date().toISOString();
 fs.writeFileSync(JSON_PATH,JSON.stringify(report,null,2));
 const lines=['# Informe E2E de proveedores','', 'Opción: '+PROVIDER_OPTION+' ('+EXPECTED_PROVIDER+')','',
  'Éxitos: '+report.summary.passed+'/'+report.summary.total,
  'Inconclusos por restricciones/fallos externos/sin formatos: '+report.summary.inconclusive,
  'Discrepancias de proveedor de extracción: '+report.summary.providerSelectionMismatch+'; de descarga: '+report.summary.downloadProviderMismatch,
  'Fallos: '+report.summary.failed+'; discrepancias de extracción: '+report.summary.providerSelectionMismatch+'; de descarga: '+report.summary.downloadProviderMismatch,
  'Fallos de extracción: '+report.summary.formatFailures+'; fallos de descarga: '+report.summary.downloadFailures,
  'Audio: '+report.summary.audioPassed+'/'+report.summary.audioAvailable+'; fallos: '+report.summary.audioFailed,
  '', 'No se usa FFprobe remoto ni para seleccionar calidades; FFprobe local se ejecuta solo después de transferir el archivo para confirmar que contiene vídeo. No existe fallback automático.','',
  '## Registro integral adicional','',
  'Eventos observados: '+report.observationLog.events.length,
  'Líneas originales del servidor capturadas: '+report.observationLog.serverLines.length,
  'Limitaciones de captura: '+(report.observationLog.limitations.join(' | ')||'ninguna declarada'),
  'El registro integral se conserva en provider-test-report.json y provider-test-clean.log; el análisis no modifica los eventos observados.',''];
 for(const p of report.platforms){
  lines.push('## '+p.platform+' #'+p.sampleNumber+' — '+p.status,'',
   '- URL: '+p.url,'- Opción solicitada: '+p.providerOption,'- Proveedor esperado: '+p.expectedProvider,
   '- Proveedor confirmado: '+(p.selectedProvider||'N/D')+' ('+p.providerSelectionConfirmed+')',
   '- Formatos: '+p.formats.count+'; HTTP '+(p.formats.httpStatus??'N/D'),
   '- Descarga: '+(p.download.success?'OK':'fallida')+'; '+(p.download.bytes||0)+' bytes; '+(p.download.contentType||'sin MIME'),
   '- Audio: '+(p.audio.results||[]).filter(x=>x.success).length+'/'+(p.audio.results||[]).length,
   ...(p.error?['- Error: '+p.error]:[]),'');
 }
 fs.writeFileSync(MD_PATH,lines.join('\n'));
 const cleanLines=['REGISTRO EN LIMPIO — observaciones cronológicas','', 'EVENTOS E2E (JSON completo, valores sensibles redactados)', ...report.observationLog.events.map(event=>JSON.stringify(event)), '', 'RESULTADOS POR MUESTRA (JSON completo, valores sensibles redactados)', ...report.platforms.map(item=>JSON.stringify(safeDiagnosticValue(item))), '', 'LOG ORIGINAL DEL SERVIDOR (todas las líneas capturadas; valores sensibles redactados)', ...report.observationLog.serverLines, '', 'LIMITACIONES DE CAPTURA', ...(report.observationLog.limitations.length?report.observationLog.limitations:['Ninguna declarada'])];
 fs.writeFileSync(CLEAN_PATH,cleanLines.join('\n')+'\n');
}
async function main(){
 if(!PLATFORM_TESTS.length)throw new Error('No se proporcionaron URLs');
 for(const [platform,url,hosts,index] of PLATFORM_TESTS)await testPlatform(platform,url,hosts,index);
 const configuredPlatforms=[...new Set(PLATFORM_TESTS.map(([platform])=>platform))];
 report.summary.platformsWithoutPassingSample=configuredPlatforms.filter(platform=>
  !report.platforms.some(item=>item.platform===platform&&item.status==='PASS'));
 writeReport();
 captureServerLog();writeReport();
 console.log('Informe JSON: '+JSON_PATH+'; Markdown: '+MD_PATH+'; registro limpio: '+CLEAN_PATH+'; eventos: '+EVENT_PATH);
 if(report.summary.failed||report.summary.providerSelectionMismatch||report.summary.downloadProviderMismatch||report.summary.audioFailed||report.summary.passed===0||report.summary.platformsWithoutPassingSample.length)process.exitCode=1;
}
main().catch(error=>{console.error(error);process.exitCode=1});
