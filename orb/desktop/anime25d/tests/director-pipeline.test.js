/* 导演层链路单测（2026-12-05）：复刻 pet_anime25d.html 的表情透传链，
 * 验证新增精细通道从 FACS → facsToKeys → moodEmotion → buildFrame 不丢失。
 * 这里只测纯逻辑；页面内联脚本的语法由 vm.Script 检查另行覆盖。 */
'use strict';
const assert = require('node:assert/strict');
const F = require('../facs.js');

const EMOTION_KEYS = ['eL','eR','br','mf','ax','ay','ex','ey','az','mAng','bAL','bAR','isc'];
const FACS_GAIN = 0.88;
const RT_TRACKING = {
  eL:[0,1], eR:[0,1], br:[-1,1], mf:[-1,1], mo:[0,1], ax:[-2.2,2.2], ay:[-2.2,2.2],
  az:[-2.2,2.2], ex:[-1,1], ey:[-1,1],
  mAng:[-1,1], bAL:[-1,1], bAR:[-1,1], isc:[0.6,1.5]
};
function clamp(v,lo,hi){return v<lo?lo:(v>hi?hi:v);}
function facsToKeys(vec){
  const o={};
  EMOTION_KEYS.forEach(k=>{
    const neutral=(k==='eL'||k==='eR'||k==='isc')?1:0;
    const v=(vec&&vec[k]!==undefined)?vec[k]:neutral;
    o[k]=neutral+(v-neutral)*FACS_GAIN;
  });
  return o;
}
// 复刻 runtime.js tracking 白名单：只保留 RT_TRACKING 中登记的键
function tracking(cam){
  const out={live:cam.live};
  for(const [k,range] of Object.entries(RT_TRACKING)){
    if(typeof cam[k]!=='number')return null;
    out[k]=clamp(cam[k],...range);
  }
  return out;
}
function buildFrame(mood){
  return {
    live:true,
    eL:mood.eL, eR:mood.eR, br:mood.br, mf:mood.mf, mo:0, ax:mood.ax, ay:mood.ay, az:mood.az,
    ex:mood.ex, ey:mood.ey,
    mAng:clamp(mood.mAng,-1,1), bAL:clamp(mood.bAL,-1,1), bAR:clamp(mood.bAR,-1,1),
    isc:clamp(mood.isc,0.6,1.5)
  };
}

function test(name,fn){try{fn();console.log('PASS '+name);return true;}catch(e){console.error('FAIL '+name+': '+e.message);return false;}}
let ok=true;

ok&=test('facsToKeys preserves isc neutral=1',()=>{
  const v=facsToKeys(F.emotionVec('neutral'));
  assert.equal(v.isc,1);
  assert.equal(v.eL,1);
});

ok&=test('facsToKeys passes all 13 channels',()=>{
  const v=facsToKeys(F.emotionVec('starry'));
  for(const k of EMOTION_KEYS)assert.ok(Number.isFinite(v[k]),'missing '+k);
  assert.ok(v.isc>1,'starry isc should >1');
});

ok&=test('new channels survive runtime tracking whitelist',()=>{
  const mood=facsToKeys(F.emotionVec('smirk'));
  const cam=tracking(buildFrame(mood));
  assert.ok(cam,'tracking returned null');
  for(const k of ['mAng','bAL','bAR','isc','az'])assert.ok(Number.isFinite(cam[k]),'lost '+k);
  assert.ok(cam.mAng>0.3,'smirk mAng='+cam.mAng);
});

ok&=test('pout droops through whole pipeline',()=>{
  const cam=tracking(buildFrame(facsToKeys(F.emotionVec('pout'))));
  assert.ok(cam.mf<-0.55,'mf='+cam.mf);
  assert.ok(cam.mAng<-0.15,'mAng='+cam.mAng);
});

ok&=test('sidelong gaze+headturn through whole pipeline',()=>{
  const cam=tracking(buildFrame(facsToKeys(F.emotionVec('sidelong'))));
  assert.ok(cam.ex>0.4,'ex='+cam.ex);
  assert.ok(Math.abs(cam.az)>0.3,'az='+cam.az);
});

ok&=test('zero baseline: neutral frame equals engine defaults',()=>{
  const cam=tracking(buildFrame(facsToKeys(F.emotionVec('neutral'))));
  assert.equal(cam.eL,1);assert.equal(cam.eR,1);
  assert.equal(cam.mAng,0);assert.equal(cam.bAL,0);assert.equal(cam.bAR,0);
  assert.equal(cam.isc,1);assert.equal(cam.mf,0);assert.equal(cam.br,0);
});

console.log(ok?'\nALL PASS':'\nSOME FAILED');
process.exit(ok?0:1);
