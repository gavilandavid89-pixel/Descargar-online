'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { summarizeProviderEvidence } = require('./provider-attribution');
const { getReportedQualityHeight } = require('../media-quality');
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
const PLATFORM_TESTS = PLATFORM_CONFIGS.flatMap(([platform,key,hosts]) =>
 parsePlatformUrls(key).map((url,index)=>[platform,url,hosts,index+1]));
const BASE_URL=process.env.DOWNLOADER_BASE_URL||'http://127.0.0.1:3000';
const REMOTE_SERVICE=process.env.DOWNLOADER_REMOTE_SERVICE==='1';
const PROVIDER_OPTION=Math.max(1,Math.min(2,Number(process.env.PROVIDER_OPTION||1)));
const LOG_PATH=process.env.DOWNLOADER_SERVER_LOG_PATH||'/tmp/downloader-server.log';
const JSON_PATH='/tmp/provider-test-report.json';
const MD_PATH='/tmp/provider-test-report.md';
const MAX_BYTES=50*1024*1024;
const DOWNLOAD_DIR='/tmp/provider-downloads';
fs.mkdirSync(DOWNLOAD_DIR,{recursive:true});
const report={schemaVersion:1,generatedAt:new Date().toISOString(),providerOption:PROVIDER_OPTION,baseUrl:BASE_URL,executionTarget:REMOTE_SERVICE?'deployed_service':'local_server',limits:{maxDownloadBytes:MAX_BYTES,maxAudioDownloadBytes:MAX_BYTES},summary:{total:PLATFORM_TESTS.length,passed:0,failed:0,restricted:0,providerUnavailable:0,noMuxedFormats:0,primaryWorked:0,fallbackRescued:0,audioAvailable:0,audioPassed:0,audioFailed:0},platforms:[]};

function allowedUrl(platform,raw,hosts){
 let u; try{u=new URL(raw)}catch{throw new Error('URL inválida')}
 if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw new Error('Solo HTTP(S) público sin credenciales');
 const host=u.hostname.toLowerCase().replace(/^www\./,'');
 if(!hosts.some(h=>host===h||host.endsWith('.'+h)))throw new Error('Host no corresponde a '+platform+': '+host);
 return u;
}
function logs(){return !REMOTE_SERVICE&&fs.existsSync(LOG_PATH)?fs.readFileSync(LOG_PATH,'utf8').split(/\r?\n/):[]}
function eventsFor(lines,id,platform){
 return lines.map(line=>{const i=line.indexOf('{');if(i<0)return null;try{return {marker:line.slice(0,i).trim(),...JSON.parse(line.slice(i))}}catch{return null}})
 .filter(e=>e&&e.platform===platform&&(!id||e.diagnosticId===id));
}
function youtubeProviderUnavailable(logStartIndex) {
 // The deployed public API does not expose private server logs. Never infer
 // provider-specific rejection from an HTTP status alone in remote mode.
 if(REMOTE_SERVICE)return false;
 const recent=logs().slice(logStartIndex);
 const providerFailure=recent.some(line=>
  (line.includes('[provider attempt failed]') && line.includes('"provider":"gendownload"')) ||
  (line.includes('[download failed]') && /GenDownload|GENDOWNLOAD_|PRIMARY_PROVIDER_FAILED/i.test(line)) ||
  (line.includes('[formats failed]') && /PRIMARY_PROVIDER_FAILED/i.test(line))
 );
 const ytDlpAttempt=recent.some(line=>
  line.includes('[extractor attempt]') && line.includes('"platform":"youtube"')
 );
 return providerFailure && !ytDlpAttempt;
}

function fmt(f){return {formatId:String(f.formatId||''),provider:f.sourceLabel||null,quality:String(f.quality||''),ext:f.ext||null,protocol:f.protocol||null,width:Number(f.width||0),height:Number(f.height||0),actualWidth:Number(f.detectedWidth||f.actualWidth||0),actualHeight:Number(f.detectedHeight||f.actualHeight||0),metadataVerified:f.metadataVerified===true,qualityUnverified:f.qualityUnverified===true,providerReportedWidth:Number(f.providerReportedWidth||0),providerReportedHeight:Number(f.providerReportedHeight||0),metadataSource:f.metadataSource||null,metadataProbeBytes:Number(f.probeBytes||f.metadataProbeBytes||0),frameRate:f.frameRate||null,fps:Number(f.fps||0),hasAudio:typeof f.hasAudio==='boolean'?f.hasAudio:null,canCombineAudio:f.canCombineAudio===true,rateBps:Number(f.rateBps||0),rateApproximate:f.rateApproximate===null?null:Boolean(f.rateApproximate),rateScope:f.rateScope||null,filesize:Number(f.filesize||f.filesizeApprox||0),videoCodec:f.vcodec||f.videoCodec||null,audioCodec:f.acodec||f.audioCodec||null}}

function collectProviderDiagnostics(p, diagnosticId, platform) {
 const ev=eventsFor(logs(),diagnosticId,platform);
 const policy=ev.find(e=>e.marker.includes('[platform extraction policy]'));
 if(policy)p.policy={primary:policy.primary||null,fallbacks:policy.fallbacks||[],metadataProvider:policy.metadataProvider||null};
 p.providerEvents=ev.filter(e=>e.marker.includes('[provider ')||e.marker.includes('[extractor ')||e.marker.includes('[extract provider ')||e.marker.includes('[platform extraction policy]')||e.marker.includes('[download selection]')).map(e=>({marker:e.marker,provider:e.provider||e.extractor||e.extractionProvider||null,elapsedMs:e.elapsedMs??null,formats:e.formats??null,reason:e.reason||e.message||e.detail||null,primary:e.primary||null,fallbacks:e.fallbacks||null}));
 const primaryName=String(policy?.primary||p.primary.provider||'unknown');
 if(policy?.primary)p.primary.provider=policy.primary;
 const remoteFailures=ev.filter(e=>e.marker.includes('[gendownload remote probe failed]'));
 if(remoteFailures.length)p.remoteProbeFailures=remoteFailures.map(e=>({
  formatId:e.formatId||null,phase:e.phase||null,stages:e.stages||[],
  stageTimings:e.stageTimings||[],upstreamBytes:Number(e.upstreamBytes||0),
  upstreamStatus:e.upstreamStatus||null,finalHost:e.finalHost||null,
  requestCount:Number(e.requestCount||0),proxyErrorCode:e.proxyErrorCode||null,
  probeErrorCode:e.probeErrorCode||null,error:e.error||null
 }));
 const remoteProbe=ev.find(e=>e.marker.includes('[gendownload remote probe summary]'));
 if(remoteProbe){
  const probes=ev.filter(e=>e.marker.includes('[gendownload remote probe success]'));
  p.remoteProbe={probed:Number(remoteProbe.probed||0),failed:Number(remoteProbe.failed||0),elapsedMs:Number(remoteProbe.elapsedMs||0),formats:probes.map(e=>({formatId:e.formatId||null,quality:e.quality||null,actualWidth:Number(e.actualWidth||0),actualHeight:Number(e.actualHeight||0),probeBytes:Number(e.probeBytes||0),elapsedMs:Number(e.elapsedMs||0),stageTimings:Array.isArray(e.stageTimings)?e.stageTimings:[]}))};
 }
 const evidence=summarizeProviderEvidence(ev,primaryName);
 p.primary.rawFormats=evidence.rawFormats;
 p.primary.normalizedFormats=evidence.normalizedFormats;
 p.primary.elapsedMs=evidence.elapsedMs;
 p.primary.evidence=ev.length?'server_logs':(REMOTE_SERVICE?'remote_api_no_server_logs':'unavailable');
 p.primary.worked=evidence.primaryWorked;
 p.fallback.attempts=evidence.fallbackAttempts;
 p.fallback.used=evidence.fallbackUsed;
 p.fallback.provider=evidence.fallbackProvider;
 p.formats.selectedProvider=evidence.selectedProvider;
 if(p.extractionProvider){
  const expectedPrimary=platform==='youtube'?'gendownload':'yt-dlp';
  p.primary.provider=expectedPrimary;
  p.primary.worked=p.extractionProvider===expectedPrimary;
  p.primary.evidence='api_response_header';
  p.formats.selectedProvider=p.extractionProvider;
  p.policy={primary:expectedPrimary,fallbacks:platform==='youtube'?[]:['gendownload'],metadataProvider:p.extractionProvider};
  for(const item of p.formats?.items||[])item.provider=p.extractionProvider;
  if(p.extractionProvider!==expectedPrimary){p.fallback.used=true;p.fallback.provider=p.extractionProvider;p.fallback.evidence='api_response_header';}
 }
}

function redactSelectionTokens(value){
 if(Array.isArray(value))return value.map(redactSelectionTokens);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,child])=>[key,key==='formatId'&&typeof child==='string'&&child.startsWith('v1.')?'[selection-token-redacted]':redactSelectionTokens(child)]));
 return value;
}
function writeReport(){
 report.generatedAt=new Date().toISOString();
 const safeReport=redactSelectionTokens(report);
 fs.writeFileSync(JSON_PATH,JSON.stringify(safeReport,null,2));
 const out=['# Informe E2E de proveedores','', 'Generado: '+safeReport.generatedAt,
 'Opción solicitada: '+safeReport.providerOption+'; YouTube usa opción 1 porque GenDownload es su proveedor principal.',
 'Descargas completadas: '+safeReport.summary.passed+'; sin formatos combinados (sin intento de vídeo): '+safeReport.summary.noMuxedFormats+'; restricciones: '+safeReport.summary.restricted+'; proveedores no disponibles: '+safeReport.summary.providerUnavailable+'; fallos técnicos: '+safeReport.summary.failed,
 'Proveedor principal confirmado por evidencia (logs/cabecera HTTP): '+safeReport.summary.primaryWorked+'/'+safeReport.summary.total,
 'Respaldo que rescató una extracción: '+safeReport.summary.fallbackRescued,
 'Pruebas MP3 disponibles: '+safeReport.summary.audioPassed+'/'+safeReport.summary.audioAvailable+'; fallos de audio: '+safeReport.summary.audioFailed,
 'Instagram orientación FFprobe: '+JSON.stringify(safeReport.summary.instagramOrientationCoverage||{}),'',
 'Los enlaces se muestran sin parámetros de consulta. Los identificadores de selección se redactan porque son permisos temporales. Tiempos en milisegundos.',''];
 for(const p of safeReport.platforms){
  const providerMetrics=p.primary?.evidence==='api_response_header'
   ? 'formatos públicos '+(p.formats?.count??0)+'; métricas internas no expuestas'
   : 'tiempo '+(p.primary?.elapsedMs??'N/D')+' ms; raw '+(p.primary?.rawFormats||0)+'; normalizados '+(p.primary?.normalizedFormats||0);
  const providerEvidence=p.primary?.evidence==='server_logs'?'logs del servidor':p.primary?.evidence==='api_response_header'?'cabecera HTTP X-Extraction-Provider':p.primary?.evidence==='remote_api_no_server_logs'?'atribución no disponible: API pública sin logs privados':'no disponibles';
  out.push('## '+p.platform+' — '+p.status+' (opción '+(p.providerOption??'N/D')+')','',
   '- URL: '+(p.url||'N/D'),
   '- Tiempo total: '+(p.totalElapsedMs??'N/D')+' ms',
   '- /api/formats: '+(p.formats?.elapsedMs??'N/D')+' ms; HTTP '+(p.formats?.httpStatus??'N/D')+'; formatos: '+(p.formats?.count??0),
   '- Política: principal '+(p.policy?.primary||'N/D')+'; respaldos configurados '+JSON.stringify(p.policy?.fallbacks||[]),
   '- Código de fallo: '+(p.formats?.failureCode||'N/D'),
   '- Proveedor principal ('+(p.primary?.provider||'no identificado')+'): '+(p.primary?.worked?'FUNCIONÓ':'NO CONFIRMADO')+'; '+providerMetrics,
   '- Evidencia del proveedor: '+providerEvidence,
   '- Respaldo: '+(p.fallback?.used?'SÍ — '+p.fallback.provider:'no detectado')+'; intentos '+(p.fallback?.attempts||[]).map(a=>a.provider+':'+a.status+' '+(a.elapsedMs??'N/D')+'ms').join(', '),
   '- Proveedor de la pista: '+(p.formats?.selectedProvider||'N/D'),
   '- FFprobe remoto: '+(p.remoteAnalysis&&Number(p.remoteAnalysis.total||0)>0?(Number(p.remoteAnalysis.verified||0)+' formatos verificados; '+Math.max(0,Number(p.remoteAnalysis.total||0)-Number(p.remoteAnalysis.verified||0))+' fallidos; '+(p.remoteAnalysis.probeElapsedMs||'N/D')+' ms; fases '+JSON.stringify((p.remoteAnalysis.successes||[]).map(x=>({formatId:x.formatId,width:x.actualWidth,height:x.actualHeight,elapsedMs:x.elapsedMs})))):(p.remoteProbe?(p.remoteProbe.probed+' formatos verificados; '+p.remoteProbe.failed+' fallidos; '+p.remoteProbe.elapsedMs+' ms; fases '+JSON.stringify(p.remoteProbe.formats||[])):'no aplicado')),
   '- Fallos FFprobe por fase: '+JSON.stringify(p.remoteAnalysis?.failures||p.remoteProbeFailures||[]),
   '- Análisis FFprobe en segundo plano (presupuesto 15s; diagnóstico opcional): '+JSON.stringify(p.remoteAnalysis||{}),
   '- Cancelación FFprobe antes de descarga: '+(p.analysisCancellation?(p.analysisCancellation.cancelled?'cancelado':(p.analysisCancellation.status||'no activo')):'no solicitada'),
   '- FFprobe local: '+JSON.stringify(p.mediaTools?.ffprobe||[]),
   '- FFmpeg: '+JSON.stringify(p.mediaTools?.ffmpeg||[])+'; fallos '+JSON.stringify(p.mediaTools?.ffmpegFailures||[]),
   '- /api/download-audio: '+(p.audio?.success?'TODAS LAS OPCIONES VERIFICADAS':p.audio?.partialSuccess?'ÉXITO PARCIAL':'no disponible / no verificado')+'; '+(p.audio?.passed||0)+'/'+(p.audio?.formatCount||0)+' opciones correctas; '+(p.audio?.elapsedMs??'N/D')+' ms; '+(p.audio?.bytes||0)+' bytes; proveedores '+(p.audio?.provider||'N/D'),
   '- /api/download-best: '+(p.download?.success?'COMPLETADA':'FALLÓ')+'; '+(p.download?.elapsedMs??'N/D')+' ms; '+(p.download?.bytes||0)+' bytes; '+(p.download?.contentType||'sin MIME')+'; proveedor '+(p.download?.selectedProvider||p.formats?.selectedProvider||'N/D'));
  if(p.audio?.results?.length){out.push('- Detalle de cada opción de audio:');for(const a of p.audio.results)out.push('  - Opción '+a.index+' · '+(a.formatId||'sin ID')+' · '+(a.provider||'proveedor no identificado')+' · '+(a.success?'OK':'FALLÓ')+' · HTTP '+(a.httpStatus??'N/D')+' · '+(a.bytes||0)+' bytes · '+(a.codec||'sin codec')+' · '+(a.elapsedMs??'N/D')+' ms'+(a.error?' · '+a.error:''));}
  if(p.download?.quality)out.push('- Calidad final: '+JSON.stringify(p.download.quality));
  if(p.download?.qualityMatch)out.push('- Resolución real verificada por FFprobe: '+p.download.qualityMatch.actualWidth+'×'+p.download.qualityMatch.actualHeight+' px; '+p.download.qualityMatch.note);
  if(p.download?.concurrentDirectProbe)out.push('- Concurrencia de transferencias CDN (2 lecturas simultáneas): '+JSON.stringify(p.download.concurrentDirectProbe));
  if(p.restrictionMessage)out.push('- Restricción de acceso: '+p.restrictionMessage);
  if(p.error)out.push('- Error: '+p.error);
  out.push('','### Formatos devueltos','','| Proveedor | ID de selección | Calidad / dimensiones declaradas | FPS | Tasa bps | Tamaño bytes | Contenedor | Codecs |','|---|---|---|---:|---:|---:|---|---|');
  for(const f of p.formats?.items||[]){const declared=f.quality?f.quality+(f.width>0&&f.height>0?' ('+f.width+'×'+f.height+' px)':''):(f.width>0&&f.height>0?f.width+'×'+f.height+' px':f.height>0?f.height+' px de alto':'N/D');const actual=f.metadataVerified&&f.actualWidth>0&&f.actualHeight>0?' · FFprobe '+f.actualWidth+'×'+f.actualHeight+' px':(f.width>0&&f.height>0?'':' (dimensiones no declaradas)');const dimensionLabel=declared+actual;out.push('| '+(f.provider||'No verificable')+' | '+f.formatId+' | '+dimensionLabel+' | '+(f.frameRate||f.fps)+' | '+(f.rateBps||'N/D')+(f.rateApproximate?' (aprox.)':'')+' | '+f.filesize+' | '+(f.ext||'N/D')+' | '+(f.videoCodec||'N/D')+'/'+(f.audioCodec||'N/D')+' |');}
  out.push('');
 }
 fs.writeFileSync(MD_PATH,out.join('\n'));
}
async function runDirectConcurrencyProbe(directUrl) {
 const concurrency=2, started=Date.now();
 try {
  const target=new URL(String(directUrl||''));
  if(target.protocol!=='https:')throw new Error('el enlace firmado no es HTTPS');
  // Reuse the already-issued provider URL. Do not call /api/download-best
  // again: that would trigger more provider extractions and can consume a
  // one-time/rate-limited URL, contaminating the platform download result.
  const transfers=await Promise.all(Array.from({length:concurrency},async(_,index)=>{
   const transferStarted=Date.now();
   const response=await fetch(target.toString(),{signal:AbortSignal.timeout(240000),redirect:'follow'});
   if(!response.ok)throw new Error('CDN HTTP '+response.status+' en transferencia '+(index+1));
   const finalUrl=new URL(response.url);
   if(finalUrl.protocol!=='https:')throw new Error('el CDN terminó fuera de HTTPS');
   const reader=response.body?.getReader();
   if(!reader)throw new Error('CDN sin cuerpo');
   let bytes=0;
   try{
    while(true){
     const chunk=await reader.read();if(chunk.done)break;
     bytes+=chunk.value?.byteLength||0;
     if(bytes>MAX_BYTES){await reader.cancel();throw new Error('el clip supera 50 MB')}
    }
   }finally{try{reader.releaseLock()}catch{}}
   if(bytes<1024)throw new Error('el CDN entregó menos de 1 KB');
   return {request:index+1,host:finalUrl.hostname,bytes,elapsedMs:Date.now()-transferStarted};
  }));
  return {status:'passed',concurrency,source:'existing_provider_redirect',host:target.hostname,transfers,bytesDeliveredByProvider:transfers.reduce((n,x)=>n+x.bytes,0),bytesRelayedByServer:0,elapsedMs:Date.now()-started};
 } catch(error) {
  return {status:'warning',concurrency,error:String(error?.message||error).slice(0,350),elapsedMs:Date.now()-started};
 }
}
async function post(path,payload,timeout){
 const start=Date.now();const response=await fetch(BASE_URL+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(timeout)});
 const elapsedMs=Date.now()-start;const data=await response.json().catch(()=>({}));return {response,data,elapsedMs};
}
async function inspectGenDownloadBackgroundAnalysis(rawUrl, reportPlatform) {
 const started=Date.now();
 try{
  const extraction=await post('/api/formats',{url:rawUrl},150000);
  reportPlatform.remoteAnalysis={initialFormatsMs:extraction.elapsedMs,httpStatus:extraction.response.status};
  if(!extraction.response.ok||!extraction.data.analysisId){
   reportPlatform.remoteAnalysis.status='not_started';
   reportPlatform.remoteAnalysis.error=extraction.data.error||null;
   return;
  }
  const id=String(extraction.data.analysisId);
  let latest=null;
  while(Date.now()-started<130000){
   const response=await fetch(BASE_URL+'/api/formats/analysis/'+encodeURIComponent(id),{
    cache:'no-store',signal:AbortSignal.timeout(10000)
   });
   if(!response.ok){reportPlatform.remoteAnalysis.status='status_unavailable';break;}
   latest=await response.json();
   if(latest.status!=='running')break;
   await new Promise(resolve=>setTimeout(resolve,1200));
  }
  const events=eventsFor(logs(),id,'youtube');
  reportPlatform.remoteAnalysis={
   ...reportPlatform.remoteAnalysis,
   diagnosticId:id,status:latest?.status==='running'?'client_timeout':(latest?.status||reportPlatform.remoteAnalysis.status||'client_timeout'),
   budgetExceeded:latest?.status==='running',
   completed:Number(latest?.completed||0),total:Number(latest?.total||0),
   verified:Number(latest?.verified||0),revision:Number(latest?.revision||0),
   probeElapsedMs:Number(latest?.elapsedMs||0),
   cancelReason:latest?.cancelReason||null,budgetReached:latest?.cancelReason==='budget_exceeded',
   elapsedMs:Date.now()-started,
   failures:events.filter(event=>event.marker.includes('[gendownload remote probe failed]')).map(event=>({
    formatId:event.formatId||null,phase:event.phase||null,stages:event.stages||[],
    stageTimings:event.stageTimings||[],upstreamBytes:Number(event.upstreamBytes||0),
    upstreamStatus:event.upstreamStatus||null,finalHost:event.finalHost||null,
    requestCount:Number(event.requestCount||0),proxyErrorCode:event.proxyErrorCode||null,
    probeErrorCode:event.probeErrorCode||null,error:event.error||null
   })),
   successes:events.filter(event=>event.marker.includes('[gendownload remote probe success]')).map(event=>({
    formatId:event.formatId||null,actualWidth:Number(event.actualWidth||0),
    actualHeight:Number(event.actualHeight||0),elapsedMs:Number(event.elapsedMs||0),
    stageTimings:event.stageTimings||[]
   }))
  };
  if(reportPlatform.remoteAnalysis.budgetExceeded)process.exitCode=1;
  if(!Array.isArray(reportPlatform.remoteAnalysis.successes)||!reportPlatform.remoteAnalysis.successes.length){
   // Remote FFprobe is optional diagnostics: an upstream stream that withholds
   // headers must not fail an otherwise valid download or block the user.
   reportPlatform.remoteAnalysis.requiredProbeSuccess=false;
   reportPlatform.remoteAnalysis.diagnosticOnly=true;
  }else reportPlatform.remoteAnalysis.requiredProbeSuccess=true;
 }catch(error){
  reportPlatform.remoteAnalysis={...(reportPlatform.remoteAnalysis||{}),status:'diagnostic_error',elapsedMs:Date.now()-started,error:String(error?.message||error)};
 }
}

async function verifyAudioDownload(platform, rawUrl, audioFormats, p) {
 if(!audioFormats.length)return;
 p.audio.tested=true;
 p.audio.available=true;
 p.audio.formatCount=audioFormats.length;
 p.audio.results=[];
 report.summary.audioAvailable+=audioFormats.length;
 const started=Date.now();
 let passed=0;
 for(const [audioIndex,audioSelected] of audioFormats.entries()){
  const item={index:audioIndex+1,formatId:String(audioSelected.formatId||''),quality:audioSelected.quality||null,ext:audioSelected.ext||null,provider:audioSelected.provider||audioSelected.sourceLabel||null,success:false};
  const itemStarted=Date.now();
  try{
   if(!item.formatId)throw new Error('La opción de audio no contiene formatId');
   const audioResponse=await fetch(BASE_URL+'/api/download-audio',{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({url:rawUrl,formatId:item.formatId}),
    signal:AbortSignal.timeout(600000),redirect:'follow'
   });
   item.httpStatus=audioResponse.status;
   item.contentType=String(audioResponse.headers.get('content-type')||'').toLowerCase();
   item.provider=audioResponse.headers.get('x-audio-provider')||item.provider||null;
   if(!audioResponse.ok)throw new Error('/api/download-audio HTTP '+audioResponse.status+': '+(await audioResponse.text()).slice(0,900));
   if(!item.contentType.startsWith('audio/mpeg'))throw new Error('El endpoint de audio no entregó audio/mpeg: '+item.contentType);
   const reader=audioResponse.body?.getReader();
   if(!reader)throw new Error('Descarga MP3 sin cuerpo');
   let bytes=0;const chunks=[];
   try{
    while(true){
     const part=await reader.read();if(part.done)break;
     const chunk=Buffer.from(part.value||[]);bytes+=chunk.length;
     if(bytes>MAX_BYTES){await reader.cancel();throw new Error('El MP3 supera 50 MB en la prueba E2E')}
     chunks.push(chunk);
    }
   }finally{try{reader.releaseLock()}catch{}}
   if(bytes<1024)throw new Error('El MP3 descargado está vacío o incompleto: '+bytes+' bytes');
   const audioPath=path.join(DOWNLOAD_DIR,platform+'-'+p.sampleNumber+'-audio-'+(audioIndex+1)+'.mp3');
   fs.writeFileSync(audioPath,Buffer.concat(chunks));
   const audioProbe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','format=duration,size:stream=codec_type,codec_name,sample_rate,channels,bit_rate','-of','json',audioPath],{encoding:'utf8',timeout:15000}));
   const audioStream=audioProbe.streams?.find(stream=>stream.codec_type==='audio');
   if(!audioStream||audioStream.codec_name!=='mp3')throw new Error('FFprobe no verificó un stream MP3');
   item.success=true;item.bytes=bytes;item.codec=audioStream.codec_name;
   item.sampleRate=Number(audioStream.sample_rate||0)||null;item.channels=Number(audioStream.channels||0)||null;
   item.durationSeconds=Number(audioProbe.format?.duration||0)||null;
   item.file=path.basename(audioPath);
   passed++;report.summary.audioPassed++;
   console.log('AUDIO_OK '+platform+' sample='+p.sampleNumber+' audioChoice='+(audioIndex+1)+'/'+audioFormats.length+' provider='+(item.provider||'no-verificado')+' ms='+(Date.now()-itemStarted)+' bytes='+bytes);
  }catch(error){
   item.error=String(error?.message||error).slice(0,1200);
   report.summary.audioFailed++;
   console.error('AUDIO_FAILED '+platform+' sample='+p.sampleNumber+' audioChoice='+(audioIndex+1)+'/'+audioFormats.length+': '+item.error);
  }
  item.elapsedMs=Date.now()-itemStarted;
  p.audio.results.push(item);
 }
 p.audio.success=passed===audioFormats.length;
 p.audio.partialSuccess=passed>0&&passed<audioFormats.length;
 p.audio.passed=passed;
 p.audio.failed=audioFormats.length-passed;
 p.audio.elapsedMs=Date.now()-started;
 p.audio.bytes=p.audio.results.reduce((total,item)=>total+Number(item.bytes||0),0);
 p.audio.provider=[...new Set(p.audio.results.map(item=>item.provider).filter(Boolean))].join(', ')||null;
 p.audio.error=p.audio.failed?('Fallaron '+p.audio.failed+' de '+audioFormats.length+' opciones de audio'):null;
}
async function testPlatform(platform,rawUrl,hosts,sampleNumber=1){
 const option=platform==='youtube'?1:PROVIDER_OPTION;
 const started=Date.now();
 const logStartIndex=logs().length;let audioFormats=[];const p={platform,sampleNumber,url:'',status:'FAIL',startedAt:new Date().toISOString(),primary:{provider:null,worked:false,rawFormats:0,normalizedFormats:0},fallback:{used:false,provider:null,attempts:[]},formats:{success:false,items:[]},audio:{available:false,success:false,formatCount:0},download:{success:false,bytes:0}};
 report.platforms.push(p);
 try{
  const u=allowedUrl(platform,rawUrl,hosts);p.url=u.origin+u.pathname;
  console.log('\n=== '+platform+' ===');
  // GenDownload's signed /api/stream URLs are sequential and may be consumed by FFprobe.
  // Keep them untouched; the selected file is verified locally after download.
  if(platform==='youtube') p.remoteAnalysis={status:'deferred_until_download',diagnosticOnly:true,reason:'signed stream is not byte-range safe'};
  p.providerOption=option;
  p.requestedProviderOption=option;
  const fr=await post('/api/formats',{url:rawUrl,providerOption:option},150000);p.formats.elapsedMs=fr.elapsedMs;p.formats.httpStatus=fr.response.status;p.formats.success=fr.response.ok;p.formats.diagnosticId=fr.data.diagnosticId||null;p.formats.platformDetected=fr.data.platform||null;p.formats.failureCode=fr.data.failureCode||fr.data.code||null;
  if(!fr.response.ok)p.formats.errorPayload={failureCode:fr.data.failureCode||null,code:fr.data.code||null,diagnosticId:fr.data.diagnosticId||null,message:String(fr.data.error||'').slice(0,500)};
  collectProviderDiagnostics(p,p.formats.diagnosticId,platform);
   const extractionProvider=String(fr.response.headers.get('x-extraction-provider')||'').toLowerCase();
   if(extractionProvider){
    p.extractionProvider=extractionProvider;
    p.formats.selectedProvider=extractionProvider;
    const expectedPrimary=platform==='youtube'?'gendownload':'yt-dlp';
    p.primary.provider=expectedPrimary;
    p.primary.worked=extractionProvider===expectedPrimary;
    p.primary.evidence='api_response_header';
    if(extractionProvider!==expectedPrimary){p.fallback.used=true;p.fallback.provider=extractionProvider;p.fallback.evidence='api_response_header';}
   }
  if(!fr.response.ok){
   if(platform==='youtube' && fr.data.failureCode==='PROVIDER_UNAVAILABLE' && (REMOTE_SERVICE||youtubeProviderUnavailable(logStartIndex))){
    p.status='BLOCKED_PROVIDER';p.providerUnavailable={stage:'formats',failureCode:fr.data.failureCode,message:fr.data.error||null,evidence:REMOTE_SERVICE?'public_api_failure_code':'server_logs'};
    console.log('PROVIDER_UNAVAILABLE youtube stage=formats; GenDownload exclusivo no entregó enlaces; yt-dlp no se intentó.');
    return;
   }
   if(fr.data.failureCode==='AUDIENCE_RESTRICTED'){
    p.status='BLOCKED_RESTRICTION';p.restrictionMessage=fr.data.error||'La plataforma restringió esta publicación por audiencia.';
    console.log('CONTENT_RESTRICTED '+platform+' code='+fr.data.failureCode+' elapsedMs='+fr.elapsedMs);
    return;
   }
   throw new Error('/api/formats HTTP '+fr.response.status+': '+(fr.data.error||'respuesta inválida'));
  }
  let info=fr.data;
  if(info.platform!==platform)throw new Error('Plataforma detectada: '+String(info.platform));
  audioFormats=Array.isArray(info.audioFormats)?info.audioFormats:[];
  p.audio.available=audioFormats.length>0;p.audio.formatCount=audioFormats.length;
  p.formats.title=info.title||null;p.formats.durationSeconds=Number(info.duration||0);
  if(info.analysisId){
   const analysisStarted=Date.now();let analysisState=null;
   while(Date.now()-analysisStarted<90000){
    const stateResponse=await fetch(BASE_URL+'/api/formats/analysis/'+encodeURIComponent(info.analysisId),{cache:'no-store',signal:AbortSignal.timeout(10000)});
    if(!stateResponse.ok)throw new Error('No se pudo consultar el análisis de archivos combinados: HTTP '+stateResponse.status);
    analysisState=await stateResponse.json();
    info.formats=analysisState.formats||[];info.downloadOptions=analysisState.downloadOptions||{};
    if(analysisState.status!=='running')break;
    await new Promise(resolve=>setTimeout(resolve,750));
   }
   p.analysisWarmup={status:analysisState?.status||'unknown',completed:Number(analysisState?.completed||0),total:Number(analysisState?.total||0),revision:Number(analysisState?.revision||0),elapsedMs:Date.now()-analysisStarted};
  }
  const optionFormats=option===2?(Array.isArray(info.providerOptions)?info.providerOptions:[]):(Array.isArray(info.formats)?info.formats:[]);
  p.providerOption=option;
  p.requestedProviderOption=PROVIDER_OPTION;
  if(Number(info.providerOption)!==option)throw new Error('La API no confirmó providerOption=2.');
  if(option===2&&!optionFormats.length)throw new Error('La Opción 2 no devolvió providerOptions para '+platform+'.');
  p.formats.items=optionFormats.map(fmt);
  p.formats.count=p.formats.items.length;
  collectProviderDiagnostics(p,info.diagnosticId,platform);
  if(p.analysisWarmup?.status==='running')throw new Error('El análisis de formatos combinados sigue pendiente; no se puede clasificar como ausencia de formatos.');
  const advertisedCategories=Object.entries(info.downloadOptions||{}).filter(([key,format])=>{
   const height=Number(format?.height),width=Number(format?.width);
   const tierHeight=Number(format?.qualityHeight)||(width>0&&height>0?Math.min(width,height):height);
   const inCategory=key==='standard'?tierHeight>=144&&tierHeight<=699:
    key==='hd'?tierHeight>=700&&tierHeight<=1439:
    key==='twoK'&&tierHeight>=1440&&tierHeight<=4320;
   return Boolean(format&&['standard','hd','twoK'].includes(key)&&String(format.formatId||'')&&
    Number.isInteger(height)&&height>=1&&height<=4320&&Number.isInteger(tierHeight)&&inCategory);
  });
  if(!p.formats.items.length&&!advertisedCategories.length){
   p.formats.noMuxedFormats=true;
   p.audio.noMuxedVideo=true;
   await verifyAudioDownload(platform,rawUrl,audioFormats,p);
   p.status='NO_MUXED_FORMATS';
   console.log('NO_MUXED_FORMATS '+platform+'; no había archivo muxed ni categoría split-track seleccionable; audio probado por separado.');
   return;
  }
  if(!p.formats.items.length&&advertisedCategories.length){
   p.formats.noMuxedFormats=true;
   p.formats.splitTrackFallback=true;
   p.audio.noMuxedVideo=true;
   console.log('SPLIT_TRACK_LAST_RESORT '+platform+' '+JSON.stringify({categories:advertisedCategories.map(([key,format])=>({key,formatId:format.formatId,height:format.height}))}));
  }
  if(option!==2&&p.formats.items.some(format=>format.hasAudio!==true&&!format.audioCodec))throw new Error('/api/formats expuso un formato sin confirmación de audio integrado');
  if(platform==='youtube'&&p.formats.items.some(format=>format.provider==='GenDownload'||format.provider==='gendownload')){
   const unverified=p.formats.items.filter(format=>format.metadataVerified!==true||format.qualityUnverified===true||Number(format.width)<=0||Number(format.height)<=0);
   if(unverified.length)throw new Error('GenDownload expuso opciones sin dimensiones y audio verificados');
   console.log('MUXED_FORMATS_VERIFIED '+JSON.stringify({count:p.formats.items.length,dimensions:p.formats.items.map(format=>({width:format.width,height:format.height,quality:format.quality,hasAudio:format.hasAudio}))}));
  }
  const internalRateFields=['bitrateKbps','videoBitrateKbps','totalBitrateKbps','audioBitrateKbps','estimatedBitrateKbps','reportedBitrateKbps'];
  const leakedRateFields=optionFormats.some(format=>internalRateFields.some(key=>Object.prototype.hasOwnProperty.call(format,key)));
  if(leakedRateFields)throw new Error('/api/formats expuso campos internos de tasa');
  if(optionFormats.some(format=>format.rateBps!==null&&format.rateBps!==undefined&&(!Number.isFinite(Number(format.rateBps))||Number(format.rateBps)<=0)))throw new Error('/api/formats devolvió una tasa inválida');
  if(optionFormats.some(format=>format.rateBps&& !['video','total','unknown'].includes(format.rateScope)))throw new Error('/api/formats devolvió una tasa sin alcance identificado');

  const categoryKey=option===2?'provider':['twoK','hd','standard'].find(key=>advertisedCategories.some(([candidate])=>candidate===key));
  const selected=option===2
   ? [...optionFormats].sort((a,b)=>Number(b.height||0)-Number(a.height||0)||Number(b.bitrateKbps||b.videoBitrateKbps||0)-Number(a.bitrateKbps||a.videoBitrateKbps||0))[0]
   : (categoryKey?info.downloadOptions[categoryKey]:null);
  if(!selected)throw new Error('No hay una selección descargable para la opción '+PROVIDER_OPTION+'.');
  if(option===2&&!String(selected.formatId||'').trim())throw new Error('La Opción 2 no entregó token de selección.');
  p.formats.selected=fmt(selected);
  const ds=Date.now();
  const response=await fetch(BASE_URL+'/api/download-best',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({url:rawUrl,height:option===2?0:Number(selected.height),formatId:String(selected.formatId),category:categoryKey,analysisId:String(info.analysisId||info.diagnosticId||'')}),signal:AbortSignal.timeout(240000),redirect:'follow'});
  p.download.responseHeadersMs=Date.now()-ds;p.download.httpStatus=response.status;p.download.contentType=String(response.headers.get('content-type')||'').toLowerCase();p.download.requestedHeight=Number(selected.height);p.download.selectedProvider=response.headers.get('x-download-provider')||p.formats.selectedProvider||null;
  p.download.actualHeightHeader=Number(response.headers.get('x-actual-height')||0)||null;p.download.actualWidthHeader=Number(response.headers.get('x-actual-width')||0)||null;
  if(!response.ok){
   const failureBody=(await response.text()).slice(0,1000);
   let failurePayload={};try{failurePayload=JSON.parse(failureBody)}catch{}
   if(platform==='youtube' && response.status===502 && ((REMOTE_SERVICE&&failurePayload.failureCode==='PROVIDER_UNAVAILABLE')||youtubeProviderUnavailable(logStartIndex))){
    p.status='BLOCKED_PROVIDER';p.providerUnavailable={stage:'download',httpStatus:response.status,failureCode:failurePayload.failureCode||null,evidence:REMOTE_SERVICE?'public_api_failure_code':'server_logs',message:failureBody.replace(/<[^>]*>/g,' ').replace(/\\s+/g,' ').trim().slice(0,300)};
    console.log('PROVIDER_UNAVAILABLE youtube stage=download; GenDownload no entregó el stream; yt-dlp no se intentó.');
    return;
   }
   throw new Error('/api/download-best HTTP '+response.status+': '+failureBody);
  }
  const reader=response.body?.getReader();if(!reader)throw new Error('Descarga sin cuerpo');
  let bytes=0;const chunks=[];try{while(true){const r=await reader.read();if(r.done)break;const chunk=Buffer.from(r.value||[]);bytes+=chunk.length;if(bytes>MAX_BYTES){await reader.cancel();throw new Error('El clip supera 50 MB')}chunks.push(chunk)}}finally{try{reader.releaseLock()}catch{}}
  p.download.bytes=bytes;p.download.elapsedMs=Date.now()-ds;p.download.transferMs=Math.max(0,p.download.elapsedMs-p.download.responseHeadersMs);if(bytes<1024)throw new Error('Muy pocos bytes descargados: '+bytes);
  if(!(p.download.contentType.startsWith('video/')||p.download.contentType.startsWith('application/octet-stream')||p.download.contentType.startsWith('audio/')))throw new Error('MIME inesperado: '+p.download.contentType);
  const ext=p.download.contentType.includes('webm')?'webm':p.download.contentType.includes('quicktime')?'mov':p.download.contentType.includes('mp4')?'mp4':p.download.contentType.includes('mpeg')?'mpg':'bin';
  const filename=platform+'-'+sampleNumber+'.'+ext;const filePath=path.join(DOWNLOAD_DIR,filename);fs.writeFileSync(filePath,Buffer.concat(chunks));p.download.file=filename;
  try{const probe=execFileSync('ffprobe',['-v','error','-show_entries','format=duration,size,format_name:stream=index,codec_type,codec_name,width,height,avg_frame_rate,bit_rate,sample_rate,channels','-of','json',filePath],{encoding:'utf8',timeout:15000});p.download.mediaInfo=JSON.parse(probe)}catch(e){p.download.mediaInfoError=String(e?.message||e)}
  const videoStream=p.download.mediaInfo?.streams?.find(s=>s.codec_type==='video');
  const actualWidth=Number(videoStream?.width||0),actualHeight=Number(videoStream?.height||0);
  if(!actualWidth||!actualHeight)throw new Error('FFprobe no pudo verificar las dimensiones reales del vídeo descargado');
  const audioStream=p.download.mediaInfo?.streams?.find(s=>s.codec_type==='audio');
  if(!audioStream&&option!==2)throw new Error('El archivo descargado no contiene audio integrado; no se aceptan uniones posteriores.');
  p.download.audioIntegrated=Boolean(audioStream);
  const selectedHeight=Number(selected.height);
  const reportedTierHeight=Number(selected.providerReportedHeight||getReportedQualityHeight(selected.quality)||0);
  const expectedQualityHeight=selectedHeight||reportedTierHeight;
  const actualHeightHeader=Number(response.headers.get('x-actual-height')||0);
  const reportedWidth=Number(selected.providerReportedWidth||selected.width||0);
  const widthKnown=reportedWidth>0;
  const qualityHeight=Math.min(actualWidth,actualHeight);
  const heightMatches=expectedQualityHeight===0?qualityHeight>0:(widthKnown?actualHeight===expectedQualityHeight:qualityHeight===expectedQualityHeight);
  const finalResponseOrigin = (() => {
   try { return new URL(response.url).origin; } catch { return new URL(BASE_URL).origin; }
  })();
  const directExternalDelivery = finalResponseOrigin !== new URL(BASE_URL).origin;
  const finalResponseProtocol = (() => {
   try { return new URL(response.url).protocol; } catch { return ''; }
  })();
  // A provider redirect ends at the CDN, whose response cannot carry our
  // server-only X-Actual-Height header. FFprobe remains the source of truth.
  const headerMatches = directExternalDelivery
   ? finalResponseProtocol === 'https:'
   : actualHeightHeader === actualHeight;
  p.download.deliveryMode = directExternalDelivery ? 'provider_direct' : 'server_delivery';
  if(directExternalDelivery){
   p.download.concurrentDirectProbe=await runDirectConcurrencyProbe(response.url);
   console.log('DIRECT_CONCURRENCY '+platform+' '+JSON.stringify(p.download.concurrentDirectProbe));
  }
  const widthMatches=!widthKnown||actualWidth===reportedWidth;
  p.download.qualityMatch={
   qualityTier:String(selected.quality||''),
   providerReportedWidth:Number(selected.providerReportedWidth||selected.width||0),providerReportedHeight:expectedQualityHeight,
   actualWidth,actualHeight,actualHeightHeader,
   verifiedByFfprobe:true,
   heightMatches,widthMatches,headerMatches,
   effectiveQualityHeight:qualityHeight,
   note:expectedQualityHeight===0
    ? 'El proveedor no declaró un nivel numérico; FFprobe verificó las dimensiones reales del archivo.'
    : (selectedHeight===0
      ? 'El nivel declarado por el proveedor ('+expectedQualityHeight+'p) se contrastó con FFprobe después de descargar.'
      : 'FFprobe verificó la calidad seleccionada; para proveedores sin ancho declarado se compara el lado menor (1080×1920 = 1080p), y se comprueba la cabecera del servidor')
  };
  if(!heightMatches)
   throw new Error('La calidad declarada/seleccionada era '+expectedQualityHeight+'p, pero FFprobe encontró '+qualityHeight+'p de resolución efectiva ('+actualWidth+'×'+actualHeight+').');
  if(!headerMatches)
   throw new Error('La cabecera X-Actual-Height ('+actualHeightHeader+'p) no coincide con FFprobe ('+actualHeight+'p)');
  if(!widthMatches)
   throw new Error('El ancho real ('+actualWidth+' px) no coincide con el ancho informado ('+reportedWidth+' px)');
  p.download.success=true;
  collectProviderDiagnostics(p,info.diagnosticId,platform);
  p.download.selectedProvider=p.download.selectedProvider||p.formats.selectedProvider||null;
  const ls=logs();
  const platformLogLines=ls.slice(logStartIndex);
  const readTimingEvents=marker=>platformLogLines.filter(line=>line.includes(marker)).map(line=>{
   const jsonStart=line.indexOf('{');
   if(jsonStart<0)return null;
   try{return JSON.parse(line.slice(jsonStart))}catch{return null}
  }).filter(Boolean);
  p.mediaTools={
   ffprobe:readTimingEvents('[media probe timing]'),
   ffmpeg:readTimingEvents('[ffmpeg operation timing]'),
   ffmpegFailures:readTimingEvents('[ffmpeg operation failed]')
  };
  console.log('MEDIA_TOOLS_PLATFORM '+platform+' '+JSON.stringify(p.mediaTools));
  const dline=ls.filter(l=>(l.includes('[download delivered]')||l.includes('[provider direct delivery]')||l.includes('[mobile direct delivery]')||l.includes('[download failed]'))&&(l.includes('"platform":"'+platform+'"')||l.includes('platform='+platform))).at(-1);
  if(dline){const i=dline.indexOf('{');if(i>=0)try{p.download.serverEvent=JSON.parse(dline.slice(i))}catch{}}
  const providerLine=ls.filter(l=>l.includes('[provider video received]')&&l.includes('"platform":"'+platform+'"')).at(-1);
  if(providerLine){const i=providerLine.indexOf('{');if(i>=0)try{p.download.providerTransfer=JSON.parse(providerLine.slice(i)).transferTimings||null}catch{}}
  const mline=ls.filter(l=>l.includes('[mini-agent decision]')&&l.includes('"platform":"'+platform+'"')).at(-1);
  if(mline){const i=mline.indexOf('{');if(i>=0)try{p.download.quality=JSON.parse(mline.slice(i))}catch{}}
  await verifyAudioDownload(platform,rawUrl,audioFormats,p);
  p.status=p.audio.error?'PASS_WITH_DIAGNOSTIC_WARNING':p.primary.worked?'PASS_PRIMARY':p.fallback.used?'PASS_FALLBACK_ONLY':'PASS_UNVERIFIED_PROVIDER';
  console.log('DOWNLOAD_OK '+platform+' providerOption='+option+' selectedProvider='+p.download.selectedProvider+' audioProvider='+(p.audio.provider||'unknown')+' ms='+p.download.elapsedMs+' bytes='+bytes);
 }catch(e){if(audioFormats.length&&!p.audio.tested)await verifyAudioDownload(platform,rawUrl,audioFormats,p);p.error=String(e?.message||e);p.status=p.download.success?'PASS_WITH_DIAGNOSTIC_WARNING':'FAIL';console.error('PLATFORM_FAILED '+platform+': '+p.error)}
 finally{
  p.totalElapsedMs=Date.now()-started;p.finishedAt=new Date().toISOString();
  report.summary.passed=report.platforms.filter(x=>x.status.startsWith('PASS')).length;
  report.summary.restricted=report.platforms.filter(x=>x.status==='BLOCKED_RESTRICTION').length;
  report.summary.providerUnavailable=report.platforms.filter(x=>x.status==='BLOCKED_PROVIDER').length;
  report.summary.noMuxedFormats=report.platforms.filter(x=>x.status==='NO_MUXED_FORMATS').length;
  report.summary.failed=report.platforms.length-report.summary.passed-report.summary.restricted-report.summary.providerUnavailable-report.summary.noMuxedFormats;
  report.summary.primaryWorked=report.platforms.filter(x=>x.primary.worked).length;
  report.summary.fallbackRescued=report.platforms.filter(x=>!x.primary.worked&&x.fallback.used&&x.download.success).length;
  writeReport();
 }
}
async function main(){
 if(!PLATFORM_TESTS.length)throw new Error('No se proporcionaron URLs');
 for(const t of PLATFORM_TESTS)await testPlatform(t[0],t[1],t[2],t[3]);
 const instagram=report.platforms.filter(p=>p.platform==='instagram'&&p.download?.success);
 const orientations={portrait:0,landscape:0,square:0};
 for(const p of instagram){const width=Number(p.download?.qualityMatch?.actualWidth||0),height=Number(p.download?.qualityMatch?.actualHeight||0);if(width>height)orientations.landscape++;else if(height>width)orientations.portrait++;else if(width>0&&height>0)orientations.square++;}
 report.summary.instagramOrientationCoverage={successfulDownloads:instagram.length,...orientations,verifiedBy:'FFprobe'};
 if(instagram.length&&(!orientations.portrait||!orientations.landscape)){report.summary.instagramOrientationCoverage.complete=false;report.summary.instagramOrientationCoverage.required=['portrait','landscape'];process.exitCode=1;console.error('INSTAGRAM_ORIENTATION_COVERAGE_INCOMPLETE '+JSON.stringify(report.summary.instagramOrientationCoverage));}
 else report.summary.instagramOrientationCoverage.complete=instagram.length>0;
 writeReport();
 console.log('\n=== RESUMEN ===');
 for(const p of report.platforms)console.log(p.status+' '+p.platform+' #'+p.sampleNumber+' primary='+p.primary.worked+' fallback='+(p.fallback.provider||'none')+' totalMs='+p.totalElapsedMs);
 console.log('Informe JSON: '+JSON_PATH+'\nInforme Markdown: '+MD_PATH);
 if(report.summary.failed||report.summary.audioFailed)process.exitCode=1;
}
main().catch(e=>{console.error(e);report.fatalError=String(e?.message||e);writeReport();process.exitCode=1});
