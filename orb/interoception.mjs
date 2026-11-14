/* interoception.mjs — 内感受：把「身体状态」变成**判断语境**，而不只是一堆数字
 * （2026-11-13，用户要求「身体感受也要」）
 *
 * ── 为什么要单独一层 ──────────────────────────────────────────────────────
 * fatigue.mjs 只回答「累到什么档，要不要提醒休息」。但前沿做法（interoceptive AI，
 * Nature Machine Intelligence 2026；Damasio 的躯体标记；Craig 的内感受研究）说的是：
 * 内部状态**参与判断**——它改变你注意到什么、容忍什么、愿不愿意开口。
 *   · 紧张 → 更容易把中性的话读成压力（tension → anxiety）
 *   · 精力低 → 兴趣与玩心整体下移，话变短（low energy → apathy）
 *   · 眼睛发涩 / 坐太久 → 主动开口的意愿下降（别在人家眼前刷存在感）
 *   · 轻快 → 好奇与玩心上抬，允许自己多说一句
 *
 * ── 纪律 ──────────────────────────────────────────────────────────────────
 * 纯算术，零模型、零 IO、零随机，同输入同输出。
 * 它**不改情绪本体**（回写由 affectState + fatigue.energyDrag 负责），
 * 只产出三样东西：
 *   ① signals/felt —— 身体感的可解释来源（给判断用，不是要念出来的台词）；
 *   ② biases       —— 对「注意什么 / 容忍什么」的偏置量；
 *   ③ inquiry      —— 该不该「注意到自己」了（自发性自我觉察的触发条件）。
 * 全部只有数值与固定模板，不存任何用户原文。
 */
const freeze = (v) => Object.freeze(v);
const clamp01 = (v) => Math.max(0, Math.min(1, Number(v) || 0));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v) || 0));

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

/* 身体感的档：不叫「疲劳档」，因为内感受包含的不只是疲劳（还有紧、涩、轻快）。 */
export const TONE = freeze({
  light: '轻快',
  settled: '稳',
  tense: '绷着',
  heavy: '发沉',
  worn: '熬着',
});

/* 连续在场的量纲：3 小时是「坐太久」的经验线，与 fatigue 的基线一致。 */
const SIT_BASE_MS = 3 * HOUR;

/**
 * @param {object} input
 * @param {object} input.dims        九维情绪（energy / arousal / calm / steadiness / warmth …）
 * @param {object} input.fatigue     fatigue.assess() 的返回
 * @param {number} input.continuousMs 连续在场时长
 * @param {number} input.idleMs      距上次对话多久（久离算休息过）
 * @param {string} input.period      senseTime 的时段
 * @param {object} input.load        { contextTax, observeRate, openRepairs, pending }
 * @param {number} input.at          时刻（仅用于能力上限判断，不落盘）
 */
export function feel(input = {}) {
  const o = input && typeof input === 'object' ? input : {};
  const dims = o.dims && typeof o.dims === 'object' ? o.dims : {};
  const f = o.fatigue && typeof o.fatigue === 'object' ? o.fatigue : {};
  const load = o.load && typeof o.load === 'object' ? o.load : {};

  const energy = clamp01(dims.energy == null ? 0.55 : dims.energy);
  const arousal = clamp01(dims.arousal == null ? 0.4 : dims.arousal);
  const calm = clamp01(dims.calm == null ? 0.5 : dims.calm);
  const steady = clamp01(dims.steadiness == null ? 0.5 : dims.steadiness);
  const fatigueLevel = clamp01(f.level == null ? 0.3 : f.level);

  const continuousMs = Math.max(0, Number(o.continuousMs) || 0);
  const idleMs = Math.max(0, Number(o.idleMs) || 0);
  /* 久离 = 休息过：和 fatigue 同一口径，否则两个模块会给出互相矛盾的「身体」。 */
  const rested = Math.min(1, idleMs / (20 * MIN));
  const sitMs = continuousMs * (1 - 0.85 * rested);
  const sitPart = clamp01(sitMs / SIT_BASE_MS);

  const observeRate = clamp01(Number(load.observeRate) || 0);
  const contextTax = clamp01(Number(load.contextTax) || 0);
  const openRepairs = Math.max(0, Number(load.openRepairs) || 0);

  /* ---- 四条身体信号：都由上面这些数算出来，没有一条是编的 ---- */
  /* 绷着：唤醒高 + 平静低，再叠加「开着未修的裂缝」与上下文压力。 */
  const tension = clamp01(0.45 * arousal + 0.30 * (1 - calm) + 0.15 * clamp01(openRepairs / 2) + 0.10 * contextTax);
  /* 眼涩：坐得久 + 一直在看屏幕（观察频率是「看了多少眼」的代理量）。 */
  const eyeStrain = clamp01(0.55 * sitPart + 0.30 * observeRate + 0.15 * fatigueLevel);
  /* 发沉：精力低 + 疲劳高，再减去稳定度的支撑。 */
  const heaviness = clamp01(0.45 * (1 - energy) + 0.40 * fatigueLevel + 0.15 * (1 - steady));
  /* 轻快：精力高 + 平静高，且没在绷着。 */
  const lightness = clamp01(0.50 * energy + 0.30 * calm + 0.20 * steady - 0.35 * tension);

  const signals = freeze([
    freeze({ id: 'tension', level: Number(tension.toFixed(3)), note: '肩颈绷着' }),
    freeze({ id: 'eyeStrain', level: Number(eyeStrain.toFixed(3)), note: '眼睛发涩' }),
    freeze({ id: 'heaviness', level: Number(heaviness.toFixed(3)), note: '身上发沉' }),
    freeze({ id: 'lightness', level: Number(lightness.toFixed(3)), note: '身上轻快' }),
  ]);

  /* 整体身体感：轻快与发沉/绷着互相抵消，取主导那一侧。 */
  const tone = clamp01(0.5 + 0.5 * (lightness - Math.max(heaviness, tension)));
  let stage = 'settled';
  if (lightness >= 0.62 && heaviness < 0.4) stage = 'light';
  else if (tension >= 0.62) stage = 'tense';
  else if (heaviness >= 0.62) stage = 'heavy';
  else if (heaviness >= 0.78 || fatigueLevel >= 0.85) stage = 'worn';

  /* ---- 偏置：这就是「身体参与判断」的落点，量都很小 ---- */
  const biases = freeze({
    /* 绷着 → 耐心下降、更容易被小事激到；轻快 → 反过来 */
    patience: Number(clamp(0.5 + 0.35 * lightness - 0.45 * tension - 0.15 * heaviness, 0, 1).toFixed(3)),
    curiosity: Number(clamp(0.5 + 0.30 * lightness - 0.30 * heaviness - 0.10 * eyeStrain, 0, 1).toFixed(3)),
    playfulness: Number(clamp(0.5 + 0.32 * lightness - 0.35 * heaviness - 0.12 * tension, 0, 1).toFixed(3)),
    /* 愿不愿意开口：眼涩/发沉/绷着都会把它压下去 —— 别在人家眼前刷存在感。 */
    proactivity: Number(clamp(0.5 + 0.28 * lightness - 0.22 * heaviness - 0.18 * eyeStrain - 0.12 * tension, 0, 1).toFixed(3)),
  });

  /* ---- 该不该「注意到自己」了（自发自我觉察的触发条件，不含计时器） ---- */
  const inquirySuggested = stage === 'worn' || stage === 'tense'
    || (eyeStrain >= 0.7 && sitPart >= 0.7);
  const inquiry = freeze({
    due: inquirySuggested,
    why: stage === 'worn' ? '熬得太久' : stage === 'tense' ? '一直绷着' : inquirySuggested ? '坐太久了' : '',
  });

  /* ---- 第一人称的身体感（模板，不是台词生成）----
     只给「我此刻身体是什么感觉」，不给任何用户内容；调用方可以引用，也可以完全不提。 */
  let felt = '';
  if (stage === 'light') felt = '身上是轻的，坐得住，也愿意多说两句。';
  else if (stage === 'tense') felt = '肩颈有点绷，注意力容易被拽走。';
  else if (stage === 'heavy') felt = '身上发沉，句子想短一点。';
  else if (stage === 'worn') felt = '有点熬着了，眼睛发涩，脑子转得慢。';
  else felt = '身体没什么特别的感觉，稳。';

  return freeze({
    ok: true,
    stage,
    label: TONE[stage],
    tone: Number(tone.toFixed(3)),
    signals,
    felt,
    biases,
    inquiry,
    /* 供调用方解释「为什么这一轮话少」：全部是 0..1 的强度量。 */
    basis: freeze({
      energy: Number(energy.toFixed(3)),
      fatigueLevel: Number(fatigueLevel.toFixed(3)),
      sitPart: Number(sitPart.toFixed(3)),
      observeRate: Number(observeRate.toFixed(3)),
      contextTax: Number(contextTax.toFixed(3)),
      openRepairs,
      rested: Number(rested.toFixed(3)),
    }),
    /* 明确：不改情绪本体、不落盘、不调模型、不存原话。 */
    mutatesAffect: false, storesText: false, writes: 0, modelCalls: 0,
    deterministic: true,
  });
}

/** 策略层用：一个 0..1 的开口意愿系数，叠到既有的主动性缩放上（乘性、有下限）。 */
export function proactivityScale(intero) {
  const b = intero && intero.biases ? Number(intero.biases.proactivity) : 0.5;
  /* 0..1 偏置 → 0.75..1.10 的缩放：累的时候少开口，但不至于完全不说话。 */
  return Number((0.75 + 0.35 * clamp01(b)).toFixed(3));
}

export default { feel, proactivityScale, TONE };
