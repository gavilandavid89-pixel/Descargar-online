'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const PLATFORM_TESTS = [
 ['youtube',process.env.TEST_YOUTUBE_URL,['youtube.com','youtu.be']],
 ['tiktok',process.env.TEST_TIKTOK_URL,['tiktok.com']],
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
const report={schemaVersion:1,generatedAt:new Date().toISOString(),baseUrl:BASE_URL,limits:{maxDownloadBytes:MAX_BYTES,maxAudioDownloadBytes:MAX_BYTES},summary:{total:PLATFORM_TESTS.length,passed:0,failed:0,restricted:0,primaryWorked:0,fallbackRescued:0,audioAvailable:0,audioPassed:0},platforms:[]};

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
function providerOf(id){id=String(id||'');if(id.startsWith('gendownload-'))return 'gendownload';if(id.startsWith('cobalt-direct'))return 'cobalt';if(id.startsWith('tiktok-direct-'))return 'tiktok-web';return 'yt-dlp'}
function fmt(f){return {formatId:String(f.formatId||''),provider:providerOf(f.formatId),quality:String(f.quality||''),ext:f.ext||null,protocol:f.protocol||null,width:Number(f.width||0),height:Number(f.height||0),fps:Number(f.fps||0),hasAudio:typeof f.hasAudio==='boolean'?f.hasAudio:null,canCombineAudio:f.canCombineAudio===true,rateBps:Number(f.rateBps||0),rateApproximate:f.rateApproximate===null?null:Boolean(f.rateApproximate),rateScope:f.rateScope||null,filesize:Number(f.filesize||f.filesizeApprox||0),videoCodec:f.vcodec||f.videoCodec||null,audioCodec:f.acodec||f.audioCodec||null}}

function collectProviderDiagnostics(p, diagnosticId, platform) {
 const ev=eventsFor(logs(),diagnosticId,platform);
 const policy=ev.find(e=>e.marker.includes('[platform extraction policy]'));
 if(policy)p.policy={primary:policy.primary||null,fallbacks:policy.fallbacks||[],metadataProvider:policy.metadataProvider||null};
 p.providerEvents=ev.filter(e=>e.marker.includes('[provider ')||e.marker.includes('[extractor ')||e.marker.includes('[extract provider ')||e.marker.includes('[platform extraction policy]')).map(e=>({marker:e.marker,provider:e.provider||e.extractor||null,elapsedMs:e.elapsedMs??null,formats:e.formats??null,reason:e.reason||e.message||e.detail||null,primary:e.primary||null,fallbacks:e.fallbacks||null}));
 const primaryName=String(policy?.primary||'yt-dlp');
 p.primary.provider=primaryName;
 const primary=ev.filter(e=>e.provider===primaryName&&(
  e.marker.includes('[provider response]') ||
  (e.marker.includes('[provider attempt success]')&&e.role==='primary')
 )).at(-1);
 const normalized=primaryName==='yt-dlp'
  ? ev.filter(e=>e.marker.includes('[provider normalized]')&&e.provider===primaryName).at(-1)
  : primary;
 const observedPrimaryFormats=(p.formats.items||[]).filter(item=>item.provider===primaryName);
 const hasServerPrimaryEvidence=Boolean(primary||normalized);
 p.primary.rawFormats=Number(primary?.formats??observedPrimaryFormats.length);
 p.primary.normalizedFormats=Number(normalized?.formats??observedPrimaryFormats.length);
 p.primary.elapsedMs=primary?.elapsedMs??null;
 // Hosted E2E tests cannot read Render's local log file. When those logs are
 // unavailable, identify the extractor from the format IDs returned by the API.
 // This confirms which provider supplied usable formats without inventing a
 // provider-specific duration or pretending remote logs were collected.
 p.primary.evidence=hasServerPrimaryEvidence?'server_logs':'api_formats';
 p.primary.worked=hasServerPrimaryEvidence
  ? p.primary.rawFormats>0&&p.primary.normalizedFormats>0
  : observedPrimaryFormats.length>0;
 const fEvents=ev.filter(e=>
  (e.marker.includes('[provider fallback success]')||e.marker.includes('[provider fallback failed]')||e.marker.includes('[provider fallback skipped]')||e.marker.includes('[extract provider success]')||e.marker.includes('[cobalt extract fallback]')||e.marker.includes('[extractor failed]')) &&
  (e.provider||'yt-dlp')!==primaryName
 );
 p.fallback.attempts=fEvents.map(e=>({marker:e.marker,provider:e.provider||(e.marker.includes('cobalt')?'cobalt':e.marker.includes('extractor failed')?'yt-dlp':'unknown'),status:e.marker.includes('success')?'success':e.marker.includes('skipped')?'skipped':'failed',elapsedMs:e.elapsedMs??null,formats:e.formats??null,reason:e.reason||e.message||null}));
 const selected=(p.formats.items||[]).find(f=>f.provider===primaryName);
 const fallbackSelected=(p.formats.items||[]).find(f=>f.provider!==primaryName);
 p.fallback.used=Boolean(!selected&&fallbackSelected);
 p.fallback.provider=p.fallback.used?fallbackSelected.provider:null;
 p.formats.selectedProvider=selected?primaryName:(fallbackSelected?.provider||null);
}

function writeReport(){
 report.generatedAt=new Date().toISOString();
 fs.writeFileSync(JSON_PATH,JSON.stringify(report,null,2));
 const out=['# Informe E2E de proveedores','', 'Generado: '+report.generatedAt,
 'Descargas completas: '+report.summary.passed+'/'+report.summary.total+'; restricciones de acceso: '+report.summary.restricted+'; fallos técnicos: '+report.summary.failed,
 'yt-dlp principal funcional: '+report.summary.primaryWorked+'/'+report.summary.total,
 'Respaldo que rescató una extracción: '+report.summary.fallbackRescued,
 'Pruebas MP3 disponibles: '+report.summary.audioPassed+'/'+report.summary.audioAvailable,'',
 'Los enlaces se muestran sin parámetros de consulta. Tiempos en milisegundos.',''];
 for(const p of report.platforms){
  out.push('## '+p.platform+' — '+p.status,'',
   '- URL: '+(p.url||'N/D'),
   '- Tiempo total: '+(p.totalElapsedMs??'N/D')+' ms',
   '- /api/formats: '+(p.formats?.elapsedMs??'N/D')+' ms; HTTP '+(p.formats?.httpStatus??'N/D')+'; formatos: '+(p.formats?.count??0),
   '- Política: principal '+(p.policy?.primary||'N/D')+'; respaldos configurados '+JSON.stringify(p.policy?.fallbacks||[]),
   '- Código de fallo: '+(p.formats?.failureCode||'N/D'),
   '- yt-dlp: '+(p.primary?.worked?'FUNCIONÓ':'NO CONFIRMADO')+'; tiempo '+(p.primary?.elapsedMs??'N/D')+' ms; raw '+(p.primary?.rawFormats||0)+'; normalizados '+(p.primary?.normalizedFormats||0),
   '- Evidencia del proveedor: '+(p.primary?.evidence==='server_logs'?'logs del servidor':p.primary?.evidence==='api_formats'?'formatos devueltos por la API':'N/D'),
   '- Respaldo: '+(p.fallback?.used?'SÍ — '+p.fallback.provider:'no detectado')+'; intentos '+(p.fallback?.attempts||[]).map(a=>a.provider+':'+a.status+' '+(a.elapsedMs??'N/D')+'ms').join(', '),
   '- Proveedor de la pista: '+(p.formats?.selectedProvider||'N/D'),
   '- /api/download-audio: '+(p.audio?.success?'MP3 verificado':'no disponible / no verificado')+'; '+(p.audio?.elapsedMs??'N/D')+' ms; '+(p.audio?.bytes||0)+' bytes; '+(p.audio?.contentType||'sin MIME'),
   '- /api/download-best: '+(p.download?.success?'COMPLETADA':'FALLÓ')+'; '+(p.download?.elapsedMs??'N/D')+' ms; '+(p.download?.bytes||0)+' bytes; '+(p.download?.contentType||'sin MIME'));
  if(p.download?.quality)out.push('- Calidad final: '+JSON.stringify(p.download.quality));
  if(p.download?.qualityMatch)out.push('- Resolución real verificada por FFprobe: '+p.download.qualityMatch.actualWidth+'×'+p.download.qualityMatch.actualHeight+' px; '+p.download.qualityMatch.note);
  if(p.restrictionMessage)out.push('- Restricción de acceso: '+p.restrictionMessage);
  if(p.error)out.push('- Error: '+p.error);
  out.push('','### Formatos devueltos','','| Proveedor | ID | Calidad / dimensiones declaradas | FPS | Tasa bps | Tamaño bytes | Contenedor | Codecs |','|---|---|---|---:|---:|---:|---|---|');
  for(const f of p.formats?.items||[]){const dimensionLabel=f.quality?f.quality+(f.width>0&&f.height>0?' ('+f.width+'×'+f.height+' px)':' (dimensiones no declaradas)'):(f.width>0&&f.height>0?f.width+'×'+f.height+' px':f.height>0?f.height+' px de alto':'N/D');out.push('| '+f.provider+' | '+f.formatId+' | '+dimensionLabel+' | '+f.fps+' | '+(f.rateBps||'N/D')+(f.rateApproximate?' (aprox.)':'')+' | '+f.filesize+' | '+(f.ext||'N/D')+' | '+(f.videoCodec||'N/D')+'/'+(f.audioCodec||'N/D')+' |');}
  out.push('');
 }
 fs.writeFileSync(MD_PATH,out.join('\n'));
}
async function post(path,payload,timeout){
 const start=Date.now();const response=await fetch(BASE_URL+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(timeout)});
 const elapsedMs=Date.now()-start;const data=await response.json().catch(()=>({}));return {response,data,elapsedMs};
}
async function testPlatform(platform,rawUrl,hosts){
 const started=Date.now();const p={platform,url:'',status:'FAIL',startedAt:new Date().toISOString(),primary:{provider:null,worked:false,rawFormats:0,normalizedFormats:0},fallback:{used:false,provider:null,attempts:[]},formats:{success:false,items:[]},audio:{available:false,success:false,formatCount:0},download:{success:false,bytes:0}};
 report.platforms.push(p);
 try{
  const u=allowedUrl(platform,rawUrl,hosts);p.url=u.origin+u.pathname;
  console.log('\n=== '+platform+' ===');
  const fr=await post('/api/formats',{url:rawUrl},150000);p.formats.elapsedMs=fr.elapsedMs;p.formats.httpStatus=fr.response.status;p.formats.success=fr.response.ok;p.formats.diagnosticId=fr.data.diagnosticId||null;p.formats.platformDetected=fr.data.platform||null;p.formats.failureCode=fr.data.failureCode||null;
  collectProviderDiagnostics(p,p.formats.diagnosticId,platform);
  if(!fr.response.ok){
   if(fr.data.failureCode==='AUDIENCE_RESTRICTED'){
    p.status='BLOCKED_RESTRICTION';p.restrictionMessage=fr.data.error||'La plataforma restringió esta publicación por audiencia.';
    console.log('CONTENT_RESTRICTED '+platform+' code='+fr.data.failureCode+' elapsedMs='+fr.elapsedMs);
    return;
   }
   throw new Error('/api/formats HTTP '+fr.response.status+': '+(fr.data.error||'respuesta inválida'));
  }
  const info=fr.data;if(info.platform!==platform)throw new Error('Plataforma detectada: '+String(info.platform));
  const audioFormats=Array.isArray(info.audioFormats)?info.audioFormats:[];
  p.audio.available=audioFormats.length>0;p.audio.formatCount=audioFormats.length;
  p.formats.title=info.title||null;p.formats.durationSeconds=Number(info.duration||0);
  p.formats.items=Array.isArray(info.formats)?info.formats.map(fmt):[];
  p.formats.count=p.formats.items.length;
  collectProviderDiagnostics(p,info.diagnosticId,platform);
  if(!p.formats.items.length)throw new Error('/api/formats no devolvió formatos de vídeo; pistas de audio independientes: '+audioFormats.length);
  if(p.formats.items.some(format=>format.hasAudio===false&&!format.canCombineAudio))throw new Error('/api/formats anunció una pista explícitamente sin audio y sin combinación confirmada');
  const internalRateFields=['bitrateKbps','videoBitrateKbps','totalBitrateKbps','audioBitrateKbps','estimatedBitrateKbps','reportedBitrateKbps'];
  const leakedRateFields=info.formats.some(format=>internalRateFields.some(key=>Object.prototype.hasOwnProperty.call(format,key)));
  if(leakedRateFields)throw new Error('/api/formats expuso campos internos de tasa');
  if(info.formats.some(format=>format.rateBps!==null&&format.rateBps!==undefined&&(!Number.isFinite(Number(format.rateBps))||Number(format.rateBps)<=0)))throw new Error('/api/formats devolvió una tasa inválida');
  if(info.formats.some(format=>format.rateBps&& !['video','total','unknown'].includes(format.rateScope)))throw new Error('/api/formats devolvió una tasa sin alcance identificado');

  if(audioFormats.length){
   report.summary.audioAvailable++;
   const audioSelected=audioFormats[0];const as=Date.now();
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
   console.log('AUDIO_OK '+platform+' provider='+providerOf(audioSelected.formatId)+' ms='+p.audio.elapsedMs+' bytes='+audioBytes);
  } else {
   p.audio.status='not_available';
   console.log('AUDIO_NOT_AVAILABLE '+platform+' (el proveedor no devolvió pistas de audio independientes)');
  }
  const selected=[...info.formats].filter(f=>Number.isInteger(Number(f.height))&&Number(f.height)>0&&f.formatId).sort((a,b)=>Number(b.height)-Number(a.height)||Number(b.rateBps||0)-Number(a.rateBps||0))[0];
  if(!selected)throw new Error('No hay pista seleccionable');
  p.formats.selected=fmt(selected);
  const ds=Date.now();
  const response=await fetch(BASE_URL+'/api/download-best',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({url:rawUrl,height:Number(selected.height),formatId:String(selected.formatId)}),signal:AbortSignal.timeout(240000),redirect:'follow'});
  p.download.responseHeadersMs=Date.now()-ds;p.download.httpStatus=response.status;p.download.contentType=String(response.headers.get('content-type')||'').toLowerCase();p.download.requestedHeight=Number(selected.height);p.download.selectedProvider=providerOf(selected.formatId);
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
  const selectedHeight=Number(selected.height);
  const actualHeightHeader=Number(response.headers.get('x-actual-height')||0);
  const widthKnown=Number(selected.width)>0;
  const qualityHeight=Math.min(actualWidth,actualHeight);
  const heightMatches=widthKnown?actualHeight===selectedHeight:qualityHeight===selectedHeight;
  const headerMatches=actualHeightHeader===actualHeight;
  const widthMatches=!widthKnown||actualWidth===Number(selected.width);
  p.download.qualityMatch={
   qualityTier:String(selected.quality||''),
   providerReportedWidth:Number(selected.width||0),providerReportedHeight:selectedHeight,
   actualWidth,actualHeight,actualHeightHeader,
   verifiedByFfprobe:true,
   heightMatches,widthMatches,headerMatches,
   effectiveQualityHeight:qualityHeight,
   note:'FFprobe verificó dimensiones reales; para proveedores sin ancho declarado se compara el lado menor (1080×1920 = 1080p), y se comprueba la cabecera del servidor'
  };
  if(!heightMatches)
   throw new Error('La calidad seleccionada era '+selectedHeight+'p, pero FFprobe encontró '+qualityHeight+'p de resolución efectiva ('+actualWidth+'×'+actualHeight+').');
  if(!headerMatches)
   throw new Error('La cabecera X-Actual-Height ('+actualHeightHeader+'p) no coincide con FFprobe ('+actualHeight+'p)');
  if(!widthMatches)
   throw new Error('El ancho real ('+actualWidth+' px) no coincide con el ancho informado ('+selected.width+' px)');
  p.download.success=true;
  const ls=logs();
  const dline=ls.filter(l=>(l.includes('[download delivered]')||l.includes('[provider direct delivery]')||l.includes('[mobile direct delivery]')||l.includes('[download failed]'))&&(l.includes('"platform":"'+platform+'"')||l.includes('platform='+platform))).at(-1);
  if(dline){const i=dline.indexOf('{');if(i>=0)try{p.download.serverEvent=JSON.parse(dline.slice(i))}catch{}}
  const mline=ls.filter(l=>l.includes('[mini-agent decision]')&&l.includes('"platform":"'+platform+'"')).at(-1);
  if(mline){const i=mline.indexOf('{');if(i>=0)try{p.download.quality=JSON.parse(mline.slice(i))}catch{}}
  p.status=p.primary.worked?'PASS_PRIMARY':p.fallback.used?'PASS_FALLBACK_ONLY':'PASS_UNVERIFIED_PROVIDER';
  console.log('DOWNLOAD_OK '+platform+' provider='+p.download.selectedProvider+' ms='+p.download.elapsedMs+' bytes='+bytes);
 }catch(e){p.error=String(e?.message||e);p.status=p.download.success?'PASS_WITH_DIAGNOSTIC_WARNING':'FAIL';console.error('PLATFORM_FAILED '+platform+': '+p.error)}
 finally{
  p.totalElapsedMs=Date.now()-started;p.finishedAt=new Date().toISOString();
  report.summary.passed=report.platforms.filter(x=>x.status.startsWith('PASS')).length;
  report.summary.restricted=report.platforms.filter(x=>x.status==='BLOCKED_RESTRICTION').length;
  report.summary.failed=report.platforms.length-report.summary.passed-report.summary.restricted;
  report.summary.primaryWorked=report.platforms.filter(x=>x.primary.worked).length;
  report.summary.fallbackRescued=report.platforms.filter(x=>!x.primary.worked&&x.fallback.used&&x.download.success).length;
  writeReport();
 }
}
async function main(){
 if(!PLATFORM_TESTS.length)throw new Error('No se proporcionaron URLs');
 for(const t of PLATFORM_TESTS)await testPlatform(t[0],t[1].trim(),t[2]);
 console.log('\n=== RESUMEN ===');
 for(const p of report.platforms)console.log(p.status+' '+p.platform+' primary='+p.primary.worked+' fallback='+(p.fallback.provider||'none')+' totalMs='+p.totalElapsedMs);
 console.log('Informe JSON: '+JSON_PATH+'\nInforme Markdown: '+MD_PATH);
 if(report.summary.failed)process.exitCode=1;
}
main().catch(e=>{console.error(e);report.fatalError=String(e?.message||e);writeReport();process.exitCode=1});
