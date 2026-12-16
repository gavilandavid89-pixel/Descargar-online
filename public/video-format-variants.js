'use strict';
function videoFormatFingerprint(value) {
 if (Array.isArray(value)) return '['+value.map(videoFormatFingerprint).join(',')+']';
 if (value && typeof value==='object') return '{'+Object.keys(value).filter(k => k !== 'formatId').sort().map(k=>JSON.stringify(k)+':'+videoFormatFingerprint(value[k])).join(',')+'}';
 return JSON.stringify(value);
}
function deduplicateVideoFormats(formats) {
 const seen=new Set();
 return (Array.isArray(formats)?formats:[]).filter(f=>{const key=videoFormatFingerprint(f);if(seen.has(key))return false;seen.add(key);return true;});
}
function getVideoVariantRecommendations(formats,platform='') {
 const p=String(platform||'').toLowerCase();if(p!=='facebook'&&p!=='instagram')return new Map();
 const groups=new Map();
 (Array.isArray(formats)?formats:[]).forEach((f,index)=>{
  const w=Number(f?.width||0),h=Number(f?.height||0);if(!Number.isInteger(w)||w<1||!Number.isInteger(h)||h<1)return;
  const key=[w,h,f?.hasAudio,String(f?.vcodec||f?.videoCodec||'').toLowerCase(),String(f?.acodec||f?.audioCodec||'').toLowerCase(),String(f?.ext||'').toLowerCase(),String(f?.dynamicRange||'').toLowerCase()].join('|');
  if(!groups.has(key))groups.set(key,[]);groups.get(key).push({format:f,index});
 });
 const out=new Map();
 for(const group of groups.values()){
  if(group.length<2)continue;
  const vr=x=>{const f=x.format,e=Number(f.videoRateBps||0),k=Number(f.videoBitrateKbps||0);return e>0?e:(k>0?k*1000:(f.rateScope==='video'?Number(f.rateBps||0):0));};
  const tr=x=>{const f=x.format,e=Number(f.totalRateBps||0);return e>0?e:(f.rateScope==='total'?Number(f.rateBps||0):0);};
  const ar=x=>{const f=x.format,e=Number(f.audioRateBps||0),k=Number(f.audioBitrateKbps||0);return e>0?e:(k>0?k*1000:0);};
  const allVideoRatesKnown=group.every(x=>vr(x)>0),allTotalRatesKnown=group.every(x=>tr(x)>0),allAudioRatesKnown=group.every(x=>ar(x)>0),allFpsKnown=group.every(x=>Number(x.format.fps||0)>0);
  const rateMode=allVideoRatesKnown?'video':(allTotalRatesKnown?'total':'none');
  const ranked=group.map(x=>({...x,rate:rateMode==='video'?vr(x):(rateMode==='total'?tr(x):0),audio:allAudioRatesKnown?ar(x):0,fps:allFpsKnown?Number(x.format.fps):0})).sort((a,b)=>b.rate-a.rate||b.audio-a.audio||b.fps-a.fps);
  const best=ranked[0],second=ranked[1];
  if(best.rate===second.rate&&best.audio===second.audio&&best.fps===second.fps)continue;
  const reason=best.rate!==second.rate?'bitrate':(best.audio!==second.audio?'audio':'fps');
  out.set(best.index,reason);
 }
 return out;
}
if(typeof module!=='undefined'&&module.exports)module.exports={deduplicateVideoFormats,getVideoVariantRecommendations};
if(typeof globalThis!=='undefined'){globalThis.deduplicateVideoFormats=deduplicateVideoFormats;globalThis.getVideoVariantRecommendations=getVideoVariantRecommendations;}
