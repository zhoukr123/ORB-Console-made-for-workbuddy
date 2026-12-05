/* orbInteraction.js 三层表演映射单测（Node 原生 test runner）
 * 运行：node --test D:\workbuddy_ORB控制台\orb\test\orbInteraction.test.cjs
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const MODULE = path.join(__dirname, '..', 'desktop', 'live2d', 'orbInteraction.js');
const CFG_PATH = path.join(__dirname, '..', 'desktop', '.orbdata', 'characters',
  'orb-l2d-model', 'orb.interaction.json');
const OI = require(MODULE);
const cfg = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));

const bounds = { x: 0, y: 0, width: 1000, height: 1000 };
const baseAffect = (mood, extras = {}) => ({
  mood,
  dims: {
    closeness: 0.5, trust: 0.5, energy: 0.55, calm: 0.6, curiosity: 0.5,
    warmth: 0.5, playfulness: 0.4, guard: 0.2, steadiness: 0.6, ...extras,
  },
  fast: { arousal: 0.25, impulse: 0.2 },
  baseline: {
    closeness: 0.5, trust: 0.5, energy: 0.55, calm: 0.6, curiosity: 0.5,
    warmth: 0.5, playfulness: 0.4, guard: 0.2, steadiness: 0.6,
  },
  personaId: 'gentle',
});
const baseCtx = (extras = {}) => ({
  hour: 14, now: 1_800_000_000_000, lastSpeechAt: 1_799_999_300_000,
  lastEventAt: 1_799_999_300_000, proactivityMode: 'observe',
  event: '', busy: false, delayMs: 0, ...extras,
});

test('部位命中：眼/嘴/头/手/腿/脚按优先级区分，空白处不命中', () => {
  assert.equal(OI.resolvePart(bounds, 455, 185, cfg.hitAreas), 'eye');
  assert.equal(OI.resolvePart(bounds, 500, 228, cfg.hitAreas), 'mouth');
  assert.equal(OI.resolvePart(bounds, 500, 120, cfg.hitAreas), 'head');
  assert.equal(OI.resolvePart(bounds, 393, 505, cfg.hitAreas), 'hand_l');
  assert.equal(OI.resolvePart(bounds, 625, 505, cfg.hitAreas), 'hand_r');
  assert.equal(OI.resolvePart(bounds, 500, 700, cfg.hitAreas), 'leg');
  assert.equal(OI.resolvePart(bounds, 455, 885, cfg.hitAreas), 'foot');
  assert.equal(OI.resolvePart(bounds, 50, 50, cfg.hitAreas), null);
});

test('对话背景标签：深夜 / 用户低落 / 刚说过话 / 静默', () => {
  assert.ok(OI.contextTags(baseCtx({ hour: 23 }), cfg).includes('late_night'));
  assert.ok(OI.contextTags(baseCtx({ userFeeling: { label: 'sad', needsSupport: true } }), cfg)
    .includes('user_distress'));
  assert.ok(OI.contextTags(baseCtx({ lastSpeechAt: 0, lastEventAt: 0 }), cfg).includes('silence'));
  assert.ok(OI.contextTags(baseCtx({ lastSpeechAt: 1_799_999_600_000 }), cfg).includes('recent_speech'));
});

test('心境主导演情：明亮→微笑主导，低落→悲伤主导；VAD 方向正确', () => {
  const bright = OI.compose({ config: cfg, affect: baseAffect('明亮', { energy: 0.9, warmth: 0.8, playfulness: 0.85 }), persona: 'genki', context: baseCtx() });
  const low = OI.compose({ config: cfg, affect: baseAffect('低落', { energy: 0.15, warmth: 0.2, guard: 0.6 }), persona: 'gentle', context: baseCtx() });
  assert.equal(bright.expressionBlend[0][0], 'smile');
  assert.equal(low.expressionBlend[0][0], 'sad');
  assert.ok(bright.vad.valence > low.vad.valence);
  assert.ok(bright.vad.arousal > low.vad.arousal);
});

test('性格改的是增益/节奏，不是把表情整份换掉', () => {
  const gentle = OI.compose({ config: cfg, affect: baseAffect('温暖'), persona: 'gentle', context: baseCtx() });
  const genki = OI.compose({ config: cfg, affect: baseAffect('温暖'), persona: 'genki', context: baseCtx() });
  assert.ok(genki.gaze.blinkMs[1] < gentle.gaze.blinkMs[1]);
  assert.ok(genki.intensity > gentle.intensity);
  assert.ok(genki.gaze.stability < gentle.gaze.stability);
  assert.ok(genki.motion.gain > gentle.motion.gain);
  assert.equal(genki.expressionBlend[0][0], gentle.expressionBlend[0][0]);
});

test('对话背景偏置表情：用户低落时即使心境明亮也加入悲伤混音', () => {
  const r = OI.compose({
    config: cfg, affect: baseAffect('明亮', { energy: 0.8 }), persona: 'gentle',
    context: baseCtx({ userFeeling: { label: 'sad', needsSupport: true } }),
  });
  assert.ok(r.tags.includes('user_distress'));
  assert.ok(r.expressionBlend.some((x) => x[0] === 'sad'));
  assert.ok(r.params.ParamBrowLAngle < 0);
});

test('硬闸：深夜/静默/busy 不主动触发动作，但视线追随仍可用', () => {
  const r = OI.compose({
    config: cfg, affect: baseAffect('明亮'), persona: 'genki',
    context: baseCtx({ hour: 2, busy: true }),
  });
  assert.equal(r.motion.allowProactive, false);
  assert.equal(r.motion.prefer.length, 0);
  assert.ok(r.gaze.stability > 0);
});

test('回复延迟演成思考动作（250ms 好奇 / 1.5s 思考 / 5s 叹气）', () => {
  const a = OI.compose({ config: cfg, affect: baseAffect('平稳'), persona: 'guide', context: baseCtx({ delayMs: 500 }) });
  const b = OI.compose({ config: cfg, affect: baseAffect('平稳'), persona: 'guide', context: baseCtx({ delayMs: 1500 }) });
  const c = OI.compose({ config: cfg, affect: baseAffect('平稳'), persona: 'guide', context: baseCtx({ delayMs: 5000 }) });
  assert.equal(a.motion.delayMotion, 'gaze_curious');
  assert.equal(b.motion.delayMotion, 'thinking');
  assert.equal(c.motion.delayMotion, 'sigh');
});

test('exp3 混音遵守 Cubism Blend 与 ownership：locked 参数不被表情写', () => {
  const defs = {
    demo: { Parameters: [
      { Id: 'ParamEyeLSmile', Value: 1, Blend: 'Overwrite' },
      { Id: 'ParamEyeLOpen', Value: 0.5, Blend: 'Multiply' },
      { Id: 'ParamCheek', Value: 0.5, Blend: 'Add' },
      { Id: 'ParamMouthOpenY', Value: 1, Blend: 'Overwrite' },
    ] },
  };
  const base = { ParamEyeLSmile: 0, ParamEyeLOpen: 1, ParamCheek: 0.2, ParamMouthOpenY: 0 };
  const out = OI.applyExpression(base, defs, [['demo', 1]], 0.6, ['ParamMouthOpenY']);
  assert.ok(Math.abs(out.ParamEyeLSmile - 0.6) < 1e-6);
  assert.ok(Math.abs(out.ParamEyeLOpen - 0.7) < 1e-6);
  assert.ok(Math.abs(out.ParamCheek - 0.5) < 1e-6);
  assert.equal(out.ParamMouthOpenY, 0);
  assert.equal(base.ParamEyeLSmile, 0, '基线对象不应被原地修改');
});

test('全量参数不越界', () => {
  const r = OI.compose({ config: cfg, affect: baseAffect('紧绷', {
    warmth: 1, closeness: 1, guard: 1, energy: 1, playfulness: 1, trust: 1,
  }), persona: 'tsundere', context: baseCtx({ userFeeling: { label: 'angry' }, hour: 3, busy: true }) });
  for (const [id, v] of Object.entries(r.params)) {
    const range = OI.RANGES[id] || [-1, 1];
    assert.ok(v >= range[0] && v <= range[1], `${id}=${v} 越界`);
  }
  assert.equal(r.expressionBlend.length <= 3, true);
});

test('表情混音从正确中性值起算：smile 的 Multiply 不会把眼睛闭死', () => {
  const defs = {
    smile: { Parameters: [
      { Id: 'ParamEyeLOpen', Value: 0.75, Blend: 'Multiply' },
      { Id: 'ParamEyeROpen', Value: 0.75, Blend: 'Multiply' },
      { Id: 'ParamEyeLSmile', Value: 1, Blend: 'Overwrite' },
    ] },
  };
  const out = OI.applyExpression({}, defs, [['smile', 1]], 1, []);
  assert.ok(out.ParamEyeLOpen > 0.7, '眼睛应保持睁开，实际 ' + out.ParamEyeLOpen);
  assert.ok(out.ParamEyeROpen > 0.7);
  assert.equal(out.ParamEyeLSmile, 1);
  /* 基线已给眼开合时，仍以基线为准相乘 */
  const out2 = OI.applyExpression({ ParamEyeLOpen: 0.8 }, defs, [['smile', 0.5]], 1, []);
  assert.ok(out2.ParamEyeLOpen > 0.6 && out2.ParamEyeLOpen < 0.8);
});
