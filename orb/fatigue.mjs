/* fatigue.mjs — 用精力项判生理疲劳，并按时段决定要不要提醒休息（2026-11-13 用户口径）
 *
 * 口径：心境里的 energy 就是「精力」，不是装饰字段。它和「连续在场多久」「现在几点」
 * 一起算出疲劳度；到档位就给一句休息提示。提示走既有主动开口闸门（lifeProactivity +
 * 5 分钟 tick + 后果预测），**本模块不新增定时器、不直接发声**。
 *
 * 确定性：纯算术，零模型、零 IO、零随机。同一组输入永远同一档。
 */
const freeze = (v) => Object.freeze(v);

export const STAGES = freeze({
  fresh:     { level: 0.15, label: '状态好' },
  ok:        { level: 0.35, label: '还行' },
  tiring:    { level: 0.55, label: '有点乏' },
  tired:     { level: 0.72, label: '累了' },
  exhausted: { level: 0.9,  label: '很疲惫' },
});

/* 连续在场的「该歇了」基线：普通时段 3 小时，深夜 1.5 小时。
   这两个数是经验参数，不是医学结论，写的是一句提醒的触发点。 */
const CONTINUOUS_BASE_MS = 3 * 3600 * 1000;
const CONTINUOUS_NIGHT_MS = 90 * 60 * 1000;
const MIN_MS = 60 * 1000;

const clamp01 = (v) => Math.max(0, Math.min(1, Number(v) || 0));

/** 现在是不是「该睡」的时段。 */
export function isRestPeriod(period) {
  const p = String(period || '');
  return p === 'deep-night' || p === 'night';
}

/**
 * @param {object} input
 * @param {number} input.energy       九维里的 energy（0..1）
 * @param {number} input.continuousMs 这一轮连续在场的时长
 * @param {string} input.period       senseTime 的时段判定
 * @param {number} input.idleMs       距上次对话过了多久（久离视为已休息）
 */
export function assess(input = {}) {
  const o = input && typeof input === 'object' ? input : {};
  const energy = Number.isFinite(Number(o.energy)) ? clamp01(o.energy) : 0.55;
  const continuousMs = Math.max(0, Number(o.continuousMs) || 0);
  const idleMs = Math.max(0, Number(o.idleMs) || 0);
  const night = isRestPeriod(o.period);

  /* 久离 = 休息过：20 分钟以上的离开按比例把「连续在场」折回。
     不这么折，第二天打开控制台会立刻被判成「连轴转了 10 小时」。 */
  const restCredit = Math.min(1, idleMs / (20 * MIN_MS));
  const effectiveContinuous = continuousMs * (1 - 0.85 * restCredit);

  const baseMs = night ? CONTINUOUS_NIGHT_MS : CONTINUOUS_BASE_MS;
  const timePart = Math.min(1, effectiveContinuous / baseMs);
  /* 能耗 45% + 连续时长 45% + 深夜 10% */
  const level = clamp01(0.45 * (1 - energy) + 0.45 * timePart + 0.10 * (night ? 1 : 0));

  let stage = 'fresh';
  if (level >= 0.85) stage = 'exhausted';
  else if (level >= 0.68) stage = 'tired';
  else if (level >= 0.50) stage = 'tiring';
  else if (level >= 0.30) stage = 'ok';

  /* 该不该提醒：到 tired 及以上才提醒；深夜门槛更低（早一点劝睡）。 */
  const suggestRest = stage === 'tired' || stage === 'exhausted';
  const hint = suggestRest
    ? (night ? '夜深了，早点睡；我先安静待着。' : '坐得有点久了，起来动动、喝口水吧。')
    : '';

  return freeze({
    ok: true,
    level: Number(level.toFixed(3)),
    stage,
    label: STAGES[stage].label,
    suggestRest,
    hint,
    night,
    energy: Number(energy.toFixed(3)),
    effectiveContinuousMs: Math.round(effectiveContinuous),
    /* 只给判定依据的结构量，不涉及任何内容。 */
    basis: freeze({ energy, timePart: Number(timePart.toFixed(3)), night, restCredit: Number(restCredit.toFixed(3)) }),
    deterministic: true, modelCalls: 0, wroteAnything: false,
  });
}

/** 疲劳对九维的回写量（很小，避免情绪被疲劳吞掉）：只在 stage >= tired 时生效。 */
export function energyDrag(fatigue) {
  const f = fatigue && typeof fatigue === 'object' ? fatigue : {};
  if (f.stage !== 'tired' && f.stage !== 'exhausted') return freeze({});
  return freeze({ energy: f.stage === 'exhausted' ? -0.05 : -0.03, steadiness: -0.02 });
}

export default { assess, energyDrag, isRestPeriod, STAGES };
