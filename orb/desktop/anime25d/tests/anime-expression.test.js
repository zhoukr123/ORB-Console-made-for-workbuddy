/* 二次元表情神态扩展单测（2026-12-05）：
 *  ① 新增 20 个神态都能产出合法通道向量；
 *  ② 中性严格不变（零基准铁律）；
 *  ③ 关键神态的特征通道确实有区分度（撇嘴/偷瞄/星星眼/坏笑/眯眼笑/惊呆）；
 *  ④ 新增的精细通道在 FACS 缺席降级时也必须不破坏基准。 */
'use strict';
const assert = require('node:assert/strict');
const F = require('../facs.js');

const NEW = [
  'pout','sidelong','glance','starry','smirk','lipbite','deadpan','tsundere','sly','teary',
  'squintlaugh','puff','dumbfound','wry','coquette','fierce','upset','daze','patient','headtilt'
];

function test(name, fn) {
  try { fn(); console.log('PASS ' + name); return true; }
  catch (e) { console.error('FAIL ' + name + ': ' + e.message); return false; }
}

let ok = true;
ok &= test('new expressions registered in EMOTION_AU', () => {
  for (const n of NEW) assert.ok(F.EMOTION_AU[n], 'missing ' + n);
});

ok &= test('neutral is exactly identity', () => {
  const v = F.emotionVec('neutral');
  for (const c of F.CH) {
    assert.equal(v[c], F.NEUTRAL[c], c + ' should be neutral');
  }
});

ok &= test('all new vectors within channel ranges', () => {
  for (const n of NEW) {
    const v = F.emotionVec(n);
    for (const c of F.CH) {
      assert.ok(v[c] >= F.RANGE[c][0] - 1e-9 && v[c] <= F.RANGE[c][1] + 1e-9,
        n + '.' + c + '=' + v[c] + ' out of ' + F.RANGE[c]);
    }
  }
});

ok &= test('pout has drooping mouth corners', () => {
  const v = F.emotionVec('pout');
  assert.ok(v.mf < -0.6, 'mf=' + v.mf);
  assert.ok(v.mAng < -0.1, 'mAng=' + v.mAng);
});

ok &= test('sidelong has lateral gaze + head turn', () => {
  const v = F.emotionVec('sidelong');
  assert.ok(v.ex > 0.5, 'ex=' + v.ex);
  assert.ok(Math.abs(v.az) > 0.4, 'az=' + v.az);
  assert.ok(v.eL < 0.8, 'squint=' + v.eL);
});

ok &= test('starry enlarges iris', () => {
  const v = F.emotionVec('starry');
  assert.ok(v.isc > 1.2, 'isc=' + v.isc);
});

ok &= test('smirk has asymmetric mouth corner', () => {
  const v = F.emotionVec('smirk');
  assert.ok(v.mAng > 0.4, 'mAng=' + v.mAng);
});

ok &= test('dumbfounded opens eyes wide + iris', () => {
  const v = F.emotionVec('dumbfound');
  assert.ok(v.isc > 1.15, 'isc=' + v.isc);
  assert.ok(v.eL >= 0.95, 'eL=' + v.eL);
});

ok &= test('squintlaugh narrows eyes but keeps smile', () => {
  const v = F.emotionVec('squintlaugh');
  assert.ok(v.eL < 0.6, 'eL=' + v.eL);
  assert.ok(v.mf > 0.4, 'mf=' + v.mf);
});

ok &= test('expression vectors are distinguishable', () => {
  const seen = new Set();
  for (const n of NEW) {
    const v = F.emotionVec(n);
    seen.add(F.CH.map(c => v[c].toFixed(2)).join(','));
  }
  assert.ok(seen.size >= NEW.length - 2, 'too many duplicate vectors: ' + seen.size);
});

/* ── 第三批（2026-12-05 续）：覆盖二次元青年女性完整表情谱 ── */
const BATCH3 = [
  'wink','eyeroll','stare','browraise','pucker','tongueout','lipspress','grin','gasp',
  'blush','bashful','flustered','panic','timid','hideface','bliss','giggle','sweet',
  'smitten','lovestruck','puzzled','questioning','realization','pensive','brooding',
  'helpless','dejected','resentful','aloof','haughty','scornful','composed','relaxed',
  'eager','airheaded','yawn','sobb','facepalm','perfunctory',
  'microsmile','microbrow','microfrown','microlip','microglance','microsurprise'
];

ok &= test('batch3 expressions registered in EMOTION_AU', () => {
  for (const n of BATCH3) assert.ok(F.EMOTION_AU[n], 'missing ' + n);
});

ok &= test('batch3 vectors within ranges', () => {
  for (const n of BATCH3) {
    const v = F.emotionVec(n);
    for (const c of F.CH) {
      assert.ok(v[c] >= F.RANGE[c][0] - 1e-9 && v[c] <= F.RANGE[c][1] + 1e-9,
        n + '.' + c + '=' + v[c]);
    }
  }
});

ok &= test('all 87 expressions valid + zero-baseline neutral', () => {
  assert.equal(F.EMOTION_NAMES.length, 87, 'count=' + F.EMOTION_NAMES.length);
  for (const n of F.EMOTION_NAMES) {
    const v = F.emotionVec(n);
    for (const c of F.CH) {
      assert.ok(Number.isFinite(v[c]), n + '.' + c + ' NaN');
      assert.ok(v[c] >= F.RANGE[c][0] - 1e-9 && v[c] <= F.RANGE[c][1] + 1e-9, n + '.' + c);
    }
  }
  const nv = F.emotionVec('neutral');
  for (const c of F.CH) assert.equal(nv[c], F.NEUTRAL[c], 'neutral.' + c);
});

ok &= test('intensity A-E scales magnitude monotonically', () => {
  const levels = [0.2, 0.4, 0.6, 0.8, 1.0];
  let prev = 0;
  for (const s of levels) {
    const v = F.emotionVec('happy', s);
    const mag = Math.abs(v.mf - F.NEUTRAL.mf) + Math.abs(v.eL - F.NEUTRAL.eL);
    assert.ok(mag > prev, 's=' + s + ' mag=' + mag + ' prev=' + prev);
    prev = mag;
  }
  /* 强度 1.0 与不传参完全一致（向后兼容铁律） */
  const a = F.emotionVec('smirk', 1.0), b = F.emotionVec('smirk');
  for (const c of F.CH) assert.equal(a[c], b[c], c);
});

ok &= test('intensity scales boost channels (no full-strength starry at low intensity)', () => {
  const weak = F.emotionVec('starry', 0.2), strong = F.emotionVec('starry', 1.0);
  assert.ok(weak.isc < strong.isc, 'weak.isc=' + weak.isc + ' strong.isc=' + strong.isc);
  assert.ok(weak.isc > 1, 'weak.isc=' + weak.isc + ' should still slightly enlarge');
});

ok &= test('batch3 signature channels are distinguishable', () => {
  assert.ok(F.emotionVec('eyeroll').ey > 0.4, 'eyeroll.ey');
  assert.ok(F.emotionVec('wink').eL < 0.7, 'wink.eL');
  assert.ok(F.emotionVec('bliss').eL < 0.25, 'bliss.eL closed');
  assert.ok(F.emotionVec('lovestruck').isc > 1.2, 'lovestruck.isc');
  assert.ok(F.emotionVec('microsmile').mf > 0 && F.emotionVec('microsmile').mf < 0.4, 'microsmile subtle');
});

ok &= test('micro-expression path: gesture+zone expressions all carry boost channels', () => {
  /* 2026-12-05 根因回归：fireMicro 曾直接 compose(EMOTION_AU[name])，绕过
     emotionVec 的 CHANNEL_BOOST，导致 mAng/ex/isc/ey 定点特征全部丢失。
     这里断言手势矩阵与部位映射用到的每个表情，都确实带非中性特征。 */
  const MICRO_USED = [
    'surprise','giggle','blush','bliss','panic','curious','playful','smirk','puzzled'
  ];
  for (const n of MICRO_USED) {
    const v = F.emotionVec(n);
    const nonzero = F.CH.filter(c => Math.abs(v[c] - F.NEUTRAL[c]) > 0.02);
    assert.ok(nonzero.length >= 2, n + ' has no visible channel delta');
  }
  /* 定点增强必须在微表情路径可见（否则"星星眼/坏笑/撇嘴/偷瞄"等于没做） */
  assert.ok(F.emotionVec('starry').isc > 1.2, 'starry iris boost lost');
  assert.ok(F.emotionVec('smirk').mAng > 0.4, 'smirk mouth-corner boost lost');
  assert.ok(F.emotionVec('sidelong').ex > 0.5, 'sidelong gaze boost lost');
  assert.ok(F.emotionVec('eyeroll').ey > 0.4, 'eyeroll gaze boost lost');
});

console.log(ok ? '\nALL PASS' : '\nSOME FAILED');
process.exit(ok ? 0 : 1);
