'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { summarizeProviderEvidence } = require('./provider-attribution');
const { buildAnalysisMetrics } = require('./analysis-metrics');
const { sortVideoFormatsByQuality } = require('../public/video-resolution');
const PLATFORM_TESTS = [
 ['youtube',process.env.TEST_YOUTUBE_URL,['youtube.com','youtu.be']],
 ['tiktok',process.env.TEST_TIKTOK_URL,['tiktok.com']],
 ['tiktok',process.env.TEST_TIKTOK_LANDSCAPE_URL,['tiktok.com']],
 ['instagram',process.env.TEST_INSTAGRAM_URL,['instagram.com']],
 ['facebook',process.env.TEST_FACEBOOK_URL,['facebook.com','fb.watch']],
 ['x',process.env.TEST_X_URL,['x.com','twitter.com']],
 ['douyin',process.env.TEST_DOUYIN_URL,['douyin.com']],
 ['reddit',process.env.TEST_REDDIT_URL,['reddit.com','redd.it']]
].filter(([,url])=>String(url||'').trim());
const BASE_URL=process.env.DOWNLOADER_BASE_URL||'http://127.0.0.1:3000';
const LOG_PATH='/tmp/downloader-server.log';
const JSON_PATH='/tmp/provider-test-report.json';
const MD_PATH='/tmp/provider-test-report.md';
const MAX_BYTES=50*1024*1024;
const DOWNLOAD_DIR='/tmp/provider-downloads';
fs.mkdirSync(DOWNLOAD_DIR,{recursive:true});
const report={schemaVersion:1,generatedAt:new Date().toISOString(),baseUrl:BASE_URL,limits:{maxDownloadBytes:MAX_BYTES,maxAudioDownloadBytes:MAX_BYTES},summary:{total:PLATFORM_TESTS.length,passed:0,failed:0,restricted:0,primaryWorked:0,fallbackAttempted:0,fallbackRescued:0,audioAvailable:0,audioPassed:0,audioFailed:0},platforms:[]};

function allowedUrl(platform,raw,hosts){
 let u; try{u=new URL(raw)}catch{throw new Error('URL inválida')}
 if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw new Error('Solo HTTP(S) público sin credenciales');
 const host=u.hostname.toLowerCase().replace(/^www\./,'');
 if(!hosts.some(h=>host===h||host.endsWith('.'+h)))throw new Error('Host no corresponde a '+platform+': '+host);
 return u;
}
function logs(){return fs.existsSync(LOG_PATH)?fs.readFileSync(LOG_PATH,'utf8').split(/\r?\n/):[]}
function eventsFor(lines,id,platform){
 return lines.map(line=>{const i=line.indexOf('{');if(i<0)return null;try{return {marker:line.slice(0,i).trim(),...JSON.parse(line.slice(i))}}catch{return null}})
 .filter(e=>e&&e.platform===platform&&(!id||e.diagnosticId===id));
}
function orientationOf(width,height){const w=Number(width||0),h=Number(height||0);return !w||!h?'unknown':(w>h?'landscape':(w<h?'portrait':'square'));}
function fmt(f){return {formatId:String(f.formatId||''),providerIndex:Number.isInteger(f.providerIndex)?f.providerIndex:null,provider:f.sourceLabel||null,quality:String(f.quality||''),ext:f.ext||null,protocol:f.protocol||null,width:Number(f.width||0),height:Number(f.height||0),actualWidth:Number(f.detectedWidth||f.actualWidth||0),actualHeight:Number(f.detectedHeight||f.actualHeight||0),metadataVerified:f.metadataVerified===true,qualityUnverified:f.qualityUnverified===true,metadataSource:f.metadataSource||null,metadataProbeBytes:Number(f.probeBytes||f.metadataProbeBytes||0),frameRate:f.frameRate||null,fps:Number(f.fps||0),hasAudio:typeof f.hasAudio==='boolean'?f.hasAudio:null,canCombineAudio:f.canCombineAudio===true,rateBps:Number(f.rateBps||0),rateApproximate:f.rateApproximate===null?null:Boolean(f.rateApproximate),rateScope:f.rateScope||null,filesize:Number(f.filesize||f.filesizeApprox||0),videoCodec:f.vcodec||f.videoCodec||null,audioCodec:f.acodec||f.audioCodec||null}}

function collectProviderDiagnostics(p, diagnosticId, platform) {
 const ev=eventsFor(logs(),diagnosticId,platform);
 const policy=ev.find(e=>e.marker.includes('[platform extraction policy]'));
 if(policy)p.policy={primary:policy.primary||null,fallbacks:policy.fallbacks||[],metadataProvider:policy.metadataProvider||null};
 p.providerEvents=ev.filter(e=>e.marker.includes('[provider ')||e.marker.includes('[extractor ')||e.marker.includes('[extract provider ')||e.marker.includes('[platform extraction policy]')||e.marker.includes('[download selection]')).map(e=>({marker:e.marker,provider:e.provider||e.extractor||e.extractionProvider||null,elapsedMs:e.elapsedMs??null,formats:e.formats??null,reason:e.reason||e.message||e.detail||null,primary:e.primary||null,fallbacks:e.fallbacks||null,selectedProviderIndex:e.selectedProviderIndex??null,selectedFormatId:e.selectedFormatId||null}));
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
 const snapshot=ev.find(e=>e.marker.includes('[yt-dlp provider snapshot]'));
 if(snapshot)p.providerSnapshot={topLevelKeys:snapshot.topLevelKeys||[],metadata:snapshot.metadata||{},formatCount:Number(snapshot.formatCount||0),formats:Array.isArray(snapshot.formats)?snapshot.formats:[],omittedFormats:Number(snapshot.omittedFormats||0)};
 const evidence=summarizeProviderEvidence(ev,primaryName);
 p.primary.rawFormats=evidence.rawFormats;
 p.primary.normalizedFormats=evidence.normalizedFormats;
 p.primary.elapsedMs=evidence.elapsedMs;
 p.primary.evidence=ev.length?'server_logs':'unavailable';
 p.primary.worked=evidence.primaryWorked;
 p.fallback.attempts=evidence.fallbackAttempts;
 p.fallback.attempted=evidence.fallbackAttempts.length>0;
 p.fallback.used=evidence.fallbackUsed;
 p.fallback.provider=evidence.fallbackProvider;
 p.formats.selectedProvider=evidence.selectedProvider;
}

function writeReport(){
 report.generatedAt=new Date().toISOString();
 fs.writeFileSync(JSON_PATH,JSON.stringify(report,null,2));
 const out=['# Informe E2E de proveedores','', 'Generado: '+report.generatedAt,
 'Descargas completas: '+report.summary.passed+'/'+report.summary.total+'; restricciones de acceso: '+report.summary.restricted+'; fallos técnicos: '+report.summary.failed,
 'Proveedor principal confirmado por logs: '+report.summary.primaryWorked+'/'+report.summary.total,
 'Respaldos intentados: '+report.summary.fallbackAttempted+'; descargas rescatadas por respaldo: '+report.summary.fallbackRescued,
 'Pruebas MP3 disponibles: '+report.summary.audioPassed+'/'+report.summary.audioAvailable+'; fallos de audio: '+report.summary.audioFailed,'',
 'Los enlaces se muestran sin parámetros de consulta. Tiempos en milisegundos.',''];
 for(const p of report.platforms){
  out.push('## '+p.platform+' — '+p.status,'',
   '- URL: '+(p.url||'N/D'),
   '- Tiempo total: '+(p.totalElapsedMs??'N/D')+' ms',
   '- Resultado interno del análisis: '+JSON.stringify(p.analysisMetrics||{outcome:'not_recorded'}),
   '- /api/formats: '+(p.formats?.elapsedMs??'N/D')+' ms; HTTP '+(p.formats?.httpStatus??'N/D')+'; formatos: '+(p.formats?.count??0),
   '- Política: principal '+(p.policy?.primary||'N/D')+'; respaldos configurados '+JSON.stringify(p.policy?.fallbacks||[]),
   '- Código de fallo: '+(p.formats?.failureCode||'N/D'),
   '- Proveedor principal ('+(p.primary?.provider||'no identificado')+'): '+(p.primary?.worked?'FUNCIONÓ':'NO CONFIRMADO')+'; tiempo '+(p.primary?.elapsedMs??'N/D')+' ms; raw '+(p.primary?.rawFormats||0)+'; normalizados '+(p.primary?.normalizedFormats||0),
   '- Evidencia del proveedor: '+(p.primary?.evidence==='server_logs'?'logs del servidor':p.primary?.evidence==='unavailable'?'no disponibles (API pública oculta el proveedor)':'N/D'),
   '- Respaldo: '+(p.fallback?.used?'DESCARGA RESCATADA — '+p.fallback.provider:(p.fallback?.attempted?'INTENTADO SIN RESCATE':'no intentado'))+'; intentos '+(p.fallback?.attempts||[]).map(a=>a.provider+':'+a.status+' '+(a.elapsedMs??'N/D')+'ms'+(a.reason?' ('+String(a.reason).slice(0,180)+')':'')).join(', '),
   '- Proveedor de la pista: '+(p.formats?.selectedProvider||'N/D'),
   '- FFprobe remoto: '+(p.remoteAnalysis&&Number(p.remoteAnalysis.total||0)>0?(Number(p.remoteAnalysis.verified||0)+' formatos verificados; '+Math.max(0,Number(p.remoteAnalysis.total||0)-Number(p.remoteAnalysis.verified||0))+' fallidos; '+(p.remoteAnalysis.probeElapsedMs||'N/D')+' ms; fases '+JSON.stringify((p.remoteAnalysis.successes||[]).map(x=>({formatId:x.formatId,width:x.actualWidth,height:x.actualHeight,elapsedMs:x.elapsedMs})))):(p.remoteProbe?(p.remoteProbe.probed+' formatos verificados; '+p.remoteProbe.failed+' fallidos; '+p.remoteProbe.elapsedMs+' ms; fases '+JSON.stringify(p.remoteProbe.formats||[])):'no aplicado')),
   '- Fallos FFprobe por fase: '+JSON.stringify(p.remoteAnalysis?.failures||p.remoteProbeFailures||[]),
   '- Análisis FFprobe en segundo plano (tope 120s): '+JSON.stringify(p.remoteAnalysis||{}),
   '- Cancelación FFprobe antes de descarga: '+(p.analysisCancellation?(p.analysisCancellation.cancelled?'cancelado':(p.analysisCancellation.status||'no activo')):'no solicitada'),
   '- FFprobe local: '+JSON.stringify(p.mediaTools?.ffprobe||[]),
   '- FFmpeg: '+JSON.stringify(p.mediaTools?.ffmpeg||[])+'; fallos '+JSON.stringify(p.mediaTools?.ffmpegFailures||[]),
   '- /api/download-audio: '+(p.audio?.success?'MP3 verificado':'no disponible / no verificado')+'; '+(p.audio?.elapsedMs??'N/D')+' ms; '+(p.audio?.bytes||0)+' bytes; '+(p.audio?.contentType||'sin MIME'),
   '- /api/download-best: '+(p.download?.success?'COMPLETADA':'FALLÓ')+'; '+(p.download?.elapsedMs??'N/D')+' ms; '+(p.download?.bytes||0)+' bytes; '+(p.download?.contentType||'sin MIME'));
  if(p.download?.quality)out.push('- Calidad final: '+JSON.stringify(p.download.quality));
  if(p.download?.qualityMatch)out.push('- Resolución real verificada por FFprobe: '+p.download.qualityMatch.actualWidth+'×'+p.download.qualityMatch.actualHeight+' px; '+p.download.qualityMatch.note);
  if(p.restrictionMessage)out.push('- Restricción de acceso: '+p.restrictionMessage);
  if(p.error)out.push('- Error: '+p.error);
  out.push('','### Formatos devueltos','','| Prioridad yt-dlp | Proveedor (si verificable) | ID público | Calidad / dimensiones declaradas | FPS | Tasa bps | Tamaño bytes | Contenedor | Codecs |','|---:|---|---|---|---:|---:|---:|---|---|');
  for(const f of p.formats?.items||[]){const declared=f.quality?f.quality+(f.width>0&&f.height>0?' ('+f.width+'×'+f.height+' px)':''):(f.width>0&&f.height>0?f.width+'×'+f.height+' px':f.height>0?f.height+' px de alto':'N/D');const actual=f.metadataVerified&&f.actualWidth>0&&f.actualHeight>0?' · FFprobe '+f.actualWidth+'×'+f.actualHeight+' px':(f.width>0&&f.height>0?'':' (dimensiones no declaradas)');const dimensionLabel=declared+actual;out.push('| '+(f.providerIndex??'N/D')+' | '+(f.provider||'No verificable')+' | '+f.formatId+' | '+dimensionLabel+' | '+(f.frameRate||f.fps)+' | '+(f.rateBps||'N/D')+(f.rateApproximate?' (aprox.)':'')+' | '+f.filesize+' | '+(f.ext||'N/D')+' | '+(f.videoCodec||'N/D')+'/'+(f.audioCodec||'N/D')+' |');}
  out.push('');
 }
 fs.writeFileSync(MD_PATH,out.join('\n'));
}
async function post(path,payload,timeout){
 const start=Date.now();const response=await fetch(BASE_URL+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(timeout)});
 const elapsedMs=Date.now()-start;const data=await response.json().catch(()=>({}));return {response,data,elapsedMs};
}
async function inspectGenDownloadBackgroundAnalysis(rawUrl, reportPlatform) {
 const started=Date.now();
 let extraction=null;
 try{
  extraction=await post('/api/formats',{url:rawUrl},150000);
  reportPlatform.remoteAnalysis={initialFormatsMs:extraction.elapsedMs,httpStatus:extraction.response.status};
  if(!extraction.response.ok||!extraction.data.analysisId){
   reportPlatform.remoteAnalysis.status='not_started';
   reportPlatform.remoteAnalysis.error=extraction.data.error||null;
   return extraction;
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
   reportPlatform.remoteAnalysis.requiredProbeSuccess=false;
   process.exitCode=1;
  }else reportPlatform.remoteAnalysis.requiredProbeSuccess=true;
  return extraction;
 }catch(error){
  reportPlatform.remoteAnalysis={...(reportPlatform.remoteAnalysis||{}),status:'diagnostic_error',elapsedMs:Date.now()-started,error:String(error?.message||error)};
  return extraction;
 }
}

async function testPlatform(platform,rawUrl,hosts){
 const started=Date.now();
 const logStartIndex=logs().length;const p={platform,url:'',status:'FAIL',startedAt:new Date().toISOString(),primary:{provider:null,worked:false,rawFormats:0,normalizedFormats:0},fallback:{used:false,provider:null,attempts:[]},formats:{success:false,items:[]},audio:{available:false,success:false,formatCount:0},download:{success:false,bytes:0}};
 report.platforms.push(p);
 try{
  const u=allowedUrl(platform,rawUrl,hosts);p.url=u.origin+u.pathname;
  console.log('\n=== '+platform+' ===');
  // Validate the full background FFprobe lifecycle before the download test.
  // The download test intentionally cancels its own analysis; running this
  // diagnostic first prevents that cancellation from masking probe failures.
  const youtubeExtraction=platform==='youtube'
   ?await inspectGenDownloadBackgroundAnalysis(rawUrl,p)
   :null;
  // Reuse the successful YouTube extraction used for FFprobe diagnostics.
  // Retry only when that first request did not produce a usable HTTP response.
  const fr=youtubeExtraction?.response?.ok
   ?youtubeExtraction
   :await post('/api/formats',{url:rawUrl},150000);
  p.formats.elapsedMs=fr.elapsedMs;p.formats.httpStatus=fr.response.status;p.formats.success=fr.response.ok;p.formats.diagnosticId=fr.data.diagnosticId||null;p.formats.platformDetected=fr.data.platform||null;p.formats.failureCode=fr.data.failureCode||null;
  collectProviderDiagnostics(p,p.formats.diagnosticId,platform);
  if(!fr.response.ok){
   p.analysisMetrics=buildAnalysisMetrics({
    formats:[],
    elapsedMs:fr.elapsedMs,
    providerElapsedMs:p.primary.elapsedMs,
    failureCode:fr.data.failureCode||'HTTP_'+fr.response.status,
    failureReason:fr.data.error||'Extraction endpoint returned an error'
   });
   if(fr.data.failureCode==='AUDIENCE_RESTRICTED'){
    p.status='BLOCKED_RESTRICTION';p.restrictionMessage=fr.data.error||'La plataforma restringió esta publicación por audiencia.';
    console.log('CONTENT_RESTRICTED '+platform+' code='+fr.data.failureCode+' elapsedMs='+fr.elapsedMs);
    return;
   }
   throw new Error('/api/formats HTTP '+fr.response.status+': '+(fr.data.error||'respuesta inválida'));
  }
  let info=fr.data;
  if(info.platform!==platform)throw new Error('Plataforma detectada: '+String(info.platform));
  const audioFormats=Array.isArray(info.audioFormats)?info.audioFormats:[];
  p.audio.available=audioFormats.length>0;p.audio.formatCount=audioFormats.length;
  p.formats.title=info.title||null;p.formats.durationSeconds=Number(info.duration||0);
  p.formats.items=Array.isArray(info.formats)?info.formats.map(fmt):[];
  p.formats.count=p.formats.items.length;
  p.analysisMetrics=buildAnalysisMetrics({
   formats:info.formats,
   elapsedMs:p.formats.elapsedMs,
   providerElapsedMs:p.primary.elapsedMs,
   enrichment:p.remoteAnalysis?{
    total:p.remoteAnalysis.total,
    completed:p.remoteAnalysis.completed,
    verified:p.remoteAnalysis.verified,
    failed:Math.max(0,Number(p.remoteAnalysis.completed||0)-Number(p.remoteAnalysis.verified||0)),
    elapsedMs:p.remoteAnalysis.probeElapsedMs
   }:null,
   totalAnalysisElapsedMs:p.remoteAnalysis?.elapsedMs??p.formats.elapsedMs
  });
  if(platform==='tiktok'){
   const rawSnapshot=p.providerSnapshot;
   if(!rawSnapshot)throw new Error('No se capturó el snapshot completo de yt-dlp para TikTok');
   if(rawSnapshot.omittedFormats!==0||rawSnapshot.formats.length!==rawSnapshot.formatCount)throw new Error('El snapshot de yt-dlp omitió formatos');
   const countNulls=value=>{
    if(value===null)return 1;
    if(Array.isArray(value))return value.reduce((sum,item)=>sum+countNulls(item),0);
    if(value&&typeof value==='object')return Object.values(value).reduce((sum,item)=>sum+countNulls(item),0);
    return 0;
   };
   const nullValueCount=countNulls(rawSnapshot);
   if(!rawSnapshot.formats.some(item=>countNulls(item.fields)>0))throw new Error('El snapshot no conservó los campos null de los formatos reales de yt-dlp');
   if(!Object.values(rawSnapshot.metadata).some(value=>value===null))throw new Error('El snapshot no conservó los campos null de nivel superior de yt-dlp');
   const snapshotText=JSON.stringify(rawSnapshot);
   if(snapshotText.includes('[MAX_DEPTH]')||snapshotText.includes('[TRUNCATED]')||snapshotText.includes('__truncatedKeys'))throw new Error('El snapshot contiene marcadores de truncamiento');
   const indices=info.formats.map(format=>format.providerIndex);
   if(indices.some(index=>!Number.isInteger(index)))throw new Error('TikTok perdió providerIndex antes de llegar a /api/formats');
   if(new Set(indices).size!==indices.length)throw new Error('TikTok contiene providerIndex duplicados');
   if(indices.some((index,i)=>i>0&&index<=indices[i-1]))throw new Error('La API alteró el orden original de yt-dlp');
   const fingerprint=value=>{
    if(Array.isArray(value))return '['+value.map(fingerprint).join(',')+']';
    if(value&&typeof value==='object')return '{'+Object.keys(value).filter(key=>key!=='formatId').sort().map(key=>JSON.stringify(key)+':'+fingerprint(value[key])).join(',')+'}';
    return JSON.stringify(value);
   };
   const seen=new Set();
   const uiDeduplicated=info.formats.filter(format=>{
    const key=fingerprint(format);if(seen.has(key))return false;seen.add(key);return true;
   });
   if(uiDeduplicated.length!==info.formats.length)throw new Error('La deduplicación de UI eliminó variantes que yt-dlp distingue por providerIndex');
   const uiOrder=sortVideoFormatsByQuality(uiDeduplicated,'tiktok').map(format=>format.providerIndex);
   const expectedUiOrder=[...indices].sort((a,b)=>b-a);
   if(JSON.stringify(uiOrder)!==JSON.stringify(expectedUiOrder))throw new Error('La interfaz no respeta el orden descendente de prioridad de yt-dlp');
   const normalizedSet=new Set(indices);
   const rawFormatAudit=rawSnapshot.formats.map(item=>{
    const fields=item.fields||{};
    const formatId=fields.format_id==null?'':String(fields.format_id);
    const vcodec=String(fields.vcodec||'');
    const width=Number(fields.width||0),height=Number(fields.height||0);
    const label=[fields.format_note,fields.resolution,fields.format,fields.format_id].filter(Boolean).join(' ');
    const dimensions=/\d{3,5}\s*[x×]\s*\d{3,5}/i.exec(label);
    const tier=/\b(\d{3,4})p\b/i.exec(label);
    const inferredWidth=dimensions?Number(dimensions[1]):0;
    const inferredHeight=dimensions?Number(dimensions[2]):(tier?Number(tier[1]):(/\b4k\b/i.test(label)?2160:(/\b2k\b/i.test(label)?1440:0)));
    const effectiveWidth=width||inferredWidth,effectiveHeight=height||inferredHeight;
    const invalidDimensions=(width>0&&!Number.isInteger(width))||(height>0&&!Number.isInteger(height))||width>7680||height>4320||
     effectiveWidth>7680||effectiveHeight>4320||(effectiveWidth>0&&effectiveHeight>0&&effectiveWidth*effectiveHeight>7680*4320);
    const hasVideoEvidence=vcodec==='none'?false:(Boolean(vcodec)||(effectiveWidth>0&&effectiveHeight>0));
    const hasUsableHeight=effectiveHeight>0;
    const dropReasons=[];
    if(!formatId)dropReasons.push('missing_format_id');
    if(invalidDimensions)dropReasons.push('invalid_dimensions');
    if(vcodec==='none')dropReasons.push('audio_only');
    else if(!hasVideoEvidence)dropReasons.push('no_video_evidence');
    if(hasVideoEvidence&&!hasUsableHeight)dropReasons.push('missing_usable_height');
    return {providerIndex:item.providerIndex,formatId:formatId||null,vcodec:vcodec||null,
     width:fields.width??null,height:fields.height??null,formatNote:fields.format_note??null,
     hasVideoEvidence,hasUsableHeight,normalized:normalizedSet.has(item.providerIndex),dropReasons};
   });
   if(rawFormatAudit.length!==rawSnapshot.formatCount)throw new Error('La auditoría de filtros no clasificó todos los formatos crudos');
   const rawVideo=rawFormatAudit.filter(item=>item.hasVideoEvidence);
   const dropped=rawVideo.filter(item=>!item.normalized);
   p.tiktokPriorityAudit={nullValueCount,orientation:orientationOf(info.formats[0]?.width,info.formats[0]?.height),rawFormatCount:rawSnapshot.formatCount,rawVideoFormatIndices:rawVideo.map(item=>item.providerIndex),
    apiProviderIndices:indices,uiProviderIndices:uiOrder,rawFormatAudit,droppedVideoFormats:dropped,
    selectedHighestPriorityIndex:Math.max(...indices)};
  }
  collectProviderDiagnostics(p,info.diagnosticId,platform);
  if(!p.formats.items.length)throw new Error('/api/formats no devolvió formatos de vídeo; pistas de audio independientes: '+audioFormats.length);
  if(platform==='youtube'&&p.formats.items.some(format=>format.provider==='GenDownload'||format.provider==='gendownload')){
   const verified=p.formats.items.filter(format=>format.metadataVerified===true&&Number(format.width)>0&&Number(format.height)>0);
   const unresolved=p.formats.items.filter(format=>format.metadataVerified!==true&&format.qualityUnverified===true&&Number(format.height)===0);
   if(verified.length+unresolved.length!==p.formats.items.length)throw new Error('GenDownload devolvió formatos sin dimensiones FFprobe verificadas ni estado explícito de calidad desconocida');
   console.log('FORMAT_ANALYSIS_PROVIDER_LABELS_OK '+JSON.stringify({verified:verified.length,unverified:unresolved.length,dimensions:verified.map(format=>({width:format.width,height:format.height,quality:format.quality}))}));
  }
  const silentVideoFormats=p.formats.items.filter(format=>format.hasAudio===false);if(silentVideoFormats.length)console.log('VIDEO_ONLY_FORMATS_SUPPORTED '+JSON.stringify({platform,count:silentVideoFormats.length}));
  const internalRateFields=['bitrateKbps','videoBitrateKbps','totalBitrateKbps','audioBitrateKbps','estimatedBitrateKbps','reportedBitrateKbps'];
  const leakedRateFields=info.formats.some(format=>internalRateFields.some(key=>Object.prototype.hasOwnProperty.call(format,key)));
  if(leakedRateFields)throw new Error('/api/formats expuso campos internos de tasa');
  if(info.formats.some(format=>format.rateBps!==null&&format.rateBps!==undefined&&(!Number.isFinite(Number(format.rateBps))||Number(format.rateBps)<=0)))throw new Error('/api/formats devolvió una tasa inválida');
  if(info.formats.some(format=>format.rateBps&& !['video','total','unknown'].includes(format.rateScope)))throw new Error('/api/formats devolvió una tasa sin alcance identificado');

  let selected=platform==='tiktok'
   ?sortVideoFormatsByQuality(info.formats,'tiktok').find(f=>f.formatId&&(Number(f.height)>0||f.qualityUnverified===true))
   :[...info.formats].filter(f=>f.formatId&&(Number(f.height)>0||f.qualityUnverified===true)).sort((a,b)=>Number(b.height||0)-Number(a.height||0)||Number(b.rateBps||0)-Number(a.rateBps||0))[0];
  if(!selected)throw new Error('No hay pista seleccionable');
  if(platform==='tiktok'&&selected.providerIndex!==p.tiktokPriorityAudit.selectedHighestPriorityIndex)throw new Error('La descarga E2E no seleccionó la primera variante priorizada por yt-dlp');
  p.formats.selected=fmt(selected);
  if(info.analysisId){
   const analysisStarted=Date.now();let analysisState=null;
   while(Date.now()-analysisStarted<12000){
    const stateResponse=await fetch(BASE_URL+'/api/formats/analysis/'+encodeURIComponent(info.analysisId),{
     cache:'no-store',signal:AbortSignal.timeout(10000)
    });
    if(!stateResponse.ok)throw new Error('No se pudo consultar el análisis FFprobe antes de la descarga: HTTP '+stateResponse.status);
    analysisState=await stateResponse.json();
    if(analysisState.status!=='running'||Number(analysisState.completed||0)>0)break;
    await new Promise(resolve=>setTimeout(resolve,500));
   }
   p.analysisWarmup={
    status:analysisState?.status||'unknown',
    completed:Number(analysisState?.completed||0),total:Number(analysisState?.total||0),
    revision:Number(analysisState?.revision||0),elapsedMs:Date.now()-analysisStarted
   };
   if(Array.isArray(analysisState?.formats)){
    info.formats=analysisState.formats;
    p.formats.items=info.formats.map(fmt);p.formats.count=p.formats.items.length;
    const verifiedFormats=info.formats.filter(format=>format.metadataVerified===true&&Number(format.width)>0&&Number(format.height)>0);
    const selectedVerified=verifiedFormats.find(format=>String(format.formatId)===String(selected.formatId))||verifiedFormats[0];
    if(selectedVerified)selected=selectedVerified;
    p.formats.selected=fmt(selected);
   }
   const cancelResult=await post('/api/formats/analysis/'+encodeURIComponent(info.analysisId)+'/cancel',{url:rawUrl},10000);
   p.analysisCancellation={httpStatus:cancelResult.response.status,cancelled:cancelResult.data.cancelled===true,status:cancelResult.data.status||null};
   if(!cancelResult.response.ok)throw new Error('No se pudo cancelar el análisis FFprobe antes de la descarga');
  }
  const ds=Date.now();
  const response=await fetch(BASE_URL+'/api/download-best',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({url:rawUrl,height:Number(selected.height),formatId:String(selected.formatId),analysisId:String(info.analysisId||info.diagnosticId||'')}),signal:AbortSignal.timeout(240000),redirect:'follow'});
  p.download.responseHeadersMs=Date.now()-ds;p.download.httpStatus=response.status;p.download.contentType=String(response.headers.get('content-type')||'').toLowerCase();p.download.requestedHeight=Number(selected.height);p.download.selectedProvider=null;
  p.download.actualHeightHeader=Number(response.headers.get('x-actual-height')||0)||null;p.download.actualWidthHeader=Number(response.headers.get('x-actual-width')||0)||null;
  if(!response.ok)throw new Error('/api/download-best HTTP '+response.status+': '+(await response.text()).slice(0,1000));
  const reader=response.body?.getReader();if(!reader)throw new Error('Descarga sin cuerpo');
  let bytes=0;const chunks=[];try{while(true){const r=await reader.read();if(r.done)break;const chunk=Buffer.from(r.value||[]);bytes+=chunk.length;if(bytes>MAX_BYTES){await reader.cancel();throw new Error('El clip supera 50 MB')}chunks.push(chunk)}}finally{try{reader.releaseLock()}catch{}}
  p.download.bytes=bytes;p.download.elapsedMs=Date.now()-ds;p.download.transferMs=Math.max(0,p.download.elapsedMs-p.download.responseHeadersMs);if(bytes<1024)throw new Error('Muy pocos bytes descargados: '+bytes);
  if(!(p.download.contentType.startsWith('video/')||p.download.contentType.startsWith('application/octet-stream')||p.download.contentType.startsWith('audio/')))throw new Error('MIME inesperado: '+p.download.contentType);
  const ext=p.download.contentType.includes('webm')?'webm':p.download.contentType.includes('quicktime')?'mov':p.download.contentType.includes('mp4')?'mp4':p.download.contentType.includes('mpeg')?'mpg':'bin';
  const filename=platform+'.'+ext;const filePath=path.join(DOWNLOAD_DIR,filename);fs.writeFileSync(filePath,Buffer.concat(chunks));p.download.file=filename;
  try{const probe=execFileSync('ffprobe',['-v','error','-show_entries','format=duration,size,format_name:stream=index,codec_type,codec_name,width,height,avg_frame_rate,bit_rate,sample_rate,channels','-of','json',filePath],{encoding:'utf8',timeout:15000});p.download.mediaInfo=JSON.parse(probe)}catch(e){p.download.mediaInfoError=String(e?.message||e)}
  const videoStream=p.download.mediaInfo?.streams?.find(s=>s.codec_type==='video');
  const actualWidth=Number(videoStream?.width||0),actualHeight=Number(videoStream?.height||0);
  if(!actualWidth||!actualHeight)throw new Error('FFprobe no pudo verificar las dimensiones reales del vídeo descargado');
  if(platform==='tiktok'){
   const selectedOrientation=orientationOf(selected.width,selected.height);
   const actualOrientation=orientationOf(actualWidth,actualHeight);
   if(selectedOrientation!=='unknown'&&selectedOrientation!==actualOrientation)throw new Error('TikTok descargó una orientación distinta a la variante seleccionada: '+selectedOrientation+' -> '+actualOrientation);
   p.tiktokPriorityAudit.selectedOrientation=selectedOrientation;
   p.tiktokPriorityAudit.actualOrientation=actualOrientation;
   p.tiktokPriorityAudit.actualDimensions={width:actualWidth,height:actualHeight};
  }
  const selectedHeight=Number(selected.height);
  const actualWidthHeader=Number(response.headers.get('x-actual-width')||0);
  const actualHeightHeader=Number(response.headers.get('x-actual-height')||0);
  let qualityHeight=Math.min(actualWidth,actualHeight);
  const unverified=selected.qualityUnverified===true||selectedHeight===0;
  const reportedWidth=Number(unverified?selected.providerReportedWidth||0:selected.width||0);
  const reportedHeight=Number(unverified?selected.providerReportedHeight||0:selectedHeight||0);
  const tierPattern=platform==='youtube'?/\b(\d{3,4})p(?:\d{1,3}(?:fps)?)?\b/i:/\b(\d{3,4})p\b/i;
  const tierMatch=unverified?String(selected.quality||'').match(tierPattern):null;
  const expectedTier=tierMatch?Number(tierMatch[1]):(platform==='youtube'&&/\b4k\b/i.test(String(selected.quality||''))?2160:0);
  let heightMatches=true,widthMatches=true,verificationMode='exact-selected-dimensions';
  if(unverified){
   verificationMode='dimensions-only';
   if(reportedWidth>0&&reportedHeight>0){
    widthMatches=actualWidth===reportedWidth;heightMatches=actualHeight===reportedHeight;
    verificationMode='provider-reported-dimensions';
   }else if(reportedWidth>0){
    widthMatches=actualWidth===reportedWidth&&actualWidth<actualHeight;verificationMode='provider-reported-width';
    heightMatches=widthMatches;
   }else if(reportedHeight>0){
    heightMatches=actualHeight===reportedHeight&&actualHeight<=actualWidth;verificationMode='provider-reported-height';
    widthMatches=heightMatches;
   }else if(expectedTier>0){
    heightMatches=qualityHeight===expectedTier;verificationMode='provider-quality-tier';
   }else heightMatches=qualityHeight>0;
  }else if(platform==='youtube'){
   widthMatches=reportedWidth===0||actualWidth===reportedWidth;
   heightMatches=actualHeight===selectedHeight&&(Number(selected.width||0)>0||actualHeight<=actualWidth);
  }else{
   const widthKnown=Number(selected.width)>0;
   widthMatches=!widthKnown||actualWidth===Number(selected.width);
   heightMatches=widthKnown?actualHeight===selectedHeight:qualityHeight===selectedHeight;
  }
  const headerWidthMatches=actualWidthHeader===actualWidth;
  const headerMatches=actualHeightHeader===actualHeight;
  const filenameQuality=platform==='youtube'?qualityHeight:actualHeight;
  const contentDisposition=String(response.headers.get('content-disposition')||'');
  p.download.contentDisposition=contentDisposition;
  const filenameStar=/filename\*=UTF-8''([^;]+)/i.exec(contentDisposition);
  const filenamePlain=/filename="?([^";]+)"?/i.exec(contentDisposition);
  const filenameCandidates=[];
  if(filenameStar){try{filenameCandidates.push(decodeURIComponent(filenameStar[1]));}catch{filenameCandidates.push(filenameStar[1]);}}
  if(filenamePlain)filenameCandidates.push(filenamePlain[1]);
  const filenamePattern=new RegExp('(?:^|[_\\s-])'+filenameQuality+'p(?=[._\\s-]|$)','i');
  const filenameMatches=filenameCandidates.some(filename=>filenamePattern.test(filename));
  p.download.qualityMatch={
   qualityTier:String(selected.quality||''),
   providerReportedWidth:reportedWidth||null,providerReportedHeight:reportedHeight||null,
   actualWidth,actualHeight,actualHeightHeader,
   verifiedByFfprobe:true,
   heightMatches,widthMatches,headerWidthMatches,headerMatches,filenameMatches,verificationMode,
   effectiveQualityHeight:qualityHeight,
   note:verificationMode.startsWith('dimensions-only')
    ?'FFprobe confirmó las dimensiones reales; la categoría del proveedor no tenía un eje W/H verificable y la calidad normalizada se deriva de la orientación.'
    :'FFprobe comparó el archivo final con las dimensiones físicas o la categoría que declaró el proveedor.'
  };
  if(!heightMatches||!widthMatches)
   throw new Error('La pista descargada no coincide con las dimensiones o calidad declaradas por el proveedor ('+reportedWidth+'×'+reportedHeight+' / '+String(selected.quality||'sin etiqueta')+'); FFprobe detectó '+actualWidth+'×'+actualHeight+'.');
  if(!filenameMatches)throw new Error('El nombre de archivo no refleja la calidad normalizada esperada ('+filenameQuality+'p)');
  if(!headerWidthMatches)
   throw new Error('La cabecera X-Actual-Width ('+actualWidthHeader+' px) no coincide con FFprobe ('+actualWidth+' px)');
  if(!headerMatches)
   throw new Error('La cabecera X-Actual-Height ('+actualHeightHeader+'p) no coincide con FFprobe ('+actualHeight+'p)');
  if(!widthMatches)
   throw new Error('El ancho real ('+actualWidth+' px) no coincide con el ancho informado ('+selected.width+' px)');
  p.download.success=true;
  collectProviderDiagnostics(p,info.diagnosticId,platform);
  if(platform==='tiktok'){
   const selectionEvent=p.providerEvents.find(event=>event.marker.includes('[download selection]'));
   if(!selectionEvent||selectionEvent.selectedProviderIndex!==selected.providerIndex)throw new Error('El backend no descargó el providerIndex exacto que eligió la interfaz');
   p.tiktokPriorityAudit.downloadedProviderIndex=selectionEvent.selectedProviderIndex;
   p.tiktokPriorityAudit.downloadedFormatId=selectionEvent.selectedFormatId;
  }
  p.download.selectedProvider=p.formats.selectedProvider||null;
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
  if(audioFormats.length){
   report.summary.audioAvailable++;
   const as=Date.now();
   try{
    const audioSelected=audioFormats[0];
    const audioResponse=await fetch(BASE_URL+'/api/download-audio',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({url:rawUrl,formatId:String(audioSelected.formatId)}),signal:AbortSignal.timeout(240000),redirect:'follow'});
    p.audio.httpStatus=audioResponse.status;p.audio.contentType=String(audioResponse.headers.get('content-type')||'').toLowerCase();
    if(!audioResponse.ok)throw new Error('/api/download-audio HTTP '+audioResponse.status+': '+(await audioResponse.text()).slice(0,700));
    if(!p.audio.contentType.startsWith('audio/mpeg'))throw new Error('El endpoint de audio no entregó audio/mpeg: '+p.audio.contentType);
    const audioReader=audioResponse.body?.getReader();if(!audioReader)throw new Error('Descarga MP3 sin cuerpo');
    let audioBytes=0;const audioChunks=[];
    try{while(true){const r=await audioReader.read();if(r.done)break;const chunk=Buffer.from(r.value||[]);audioBytes+=chunk.length;if(audioBytes>MAX_BYTES){await audioReader.cancel();throw new Error('El MP3 supera 50 MB en la prueba E2E')}audioChunks.push(chunk)}}finally{try{audioReader.releaseLock()}catch{}}
    if(audioBytes<1024)throw new Error('El MP3 descargado está vacío o incompleto: '+audioBytes+' bytes');
    const audioPath=path.join(DOWNLOAD_DIR,platform+'-audio.mp3');fs.writeFileSync(audioPath,Buffer.concat(audioChunks));
    const audioProbe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_type,codec_name','-of','json',audioPath],{encoding:'utf8',timeout:15000}));
    const audioStream=audioProbe.streams?.find(s=>s.codec_type==='audio');
    if(!audioStream||audioStream.codec_name!=='mp3')throw new Error('FFprobe no verificó un stream MP3');
    p.audio.success=true;p.audio.bytes=audioBytes;p.audio.elapsedMs=Date.now()-as;p.audio.codec=audioStream.codec_name;p.audio.file=platform+'-audio.mp3';
    report.summary.audioPassed++;
    console.log('AUDIO_OK '+platform+' provider=no-verificado ms='+p.audio.elapsedMs+' bytes='+audioBytes);
   }catch(audioError){
    p.audio.error=String(audioError?.message||audioError);p.audio.elapsedMs=Date.now()-as;
    report.summary.audioFailed++;
    console.error('AUDIO_FAILED '+platform+': '+p.audio.error);
   }
  } else {
   p.audio.status='not_available';
   console.log('AUDIO_NOT_AVAILABLE '+platform+' (el proveedor no devolvió pistas de audio independientes)');
  }
  p.status=p.audio.error?'PASS_WITH_DIAGNOSTIC_WARNING':p.primary.worked?'PASS_PRIMARY':p.fallback.used?'PASS_FALLBACK_ONLY':'PASS_UNVERIFIED_PROVIDER';
  console.log('DOWNLOAD_OK '+platform+' provider='+p.download.selectedProvider+' ms='+p.download.elapsedMs+' bytes='+bytes);
 }catch(e){
  // Re-read correlated server logs after failures too: download-stage fallback
  // attempts happen after /api/formats and must not disappear from the report.
  collectProviderDiagnostics(p,p.formats?.diagnosticId,platform);
  p.error=String(e?.message||e);p.status=p.download.success?'PASS_WITH_DIAGNOSTIC_WARNING':'FAIL';
  console.error('PLATFORM_FAILED '+platform+': '+p.error)
 }
 finally{
  p.totalElapsedMs=Date.now()-started;p.finishedAt=new Date().toISOString();
  report.summary.passed=report.platforms.filter(x=>x.status.startsWith('PASS')).length;
  report.summary.restricted=report.platforms.filter(x=>x.status==='BLOCKED_RESTRICTION').length;
  report.summary.failed=report.platforms.length-report.summary.passed-report.summary.restricted;
  report.summary.primaryWorked=report.platforms.filter(x=>x.primary.worked).length;
  report.summary.fallbackAttempted=report.platforms.filter(x=>x.fallback.attempted).length;
  report.summary.fallbackRescued=report.platforms.filter(x=>x.fallback.used&&x.download.success).length;
  writeReport();
 }
}
async function main(){
 if(!PLATFORM_TESTS.length)throw new Error('No se proporcionaron URLs');
 for(const t of PLATFORM_TESTS)await testPlatform(t[0],t[1].trim(),t[2]);
 console.log('\n=== RESUMEN ===');
 for(const p of report.platforms){const fallbackLabel=p.fallback.used?p.fallback.provider:(p.fallback.attempts?.length?p.fallback.attempts.map(a=>a.provider+':'+a.status).join(','):'none');console.log(p.status+' '+p.platform+' primary='+p.primary.worked+' fallback='+fallbackLabel+' totalMs='+p.totalElapsedMs)}
 console.log('Informe JSON: '+JSON_PATH+'\nInforme Markdown: '+MD_PATH);
 if(report.summary.failed||report.summary.audioFailed)process.exitCode=1;
}
main().catch(e=>{console.error(e);report.fatalError=String(e?.message||e);writeReport();process.exitCode=1});
