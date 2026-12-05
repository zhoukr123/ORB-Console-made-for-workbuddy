/* dreamPeakGuard.mjs — 空闲巩固的峰时抑制（2026-11-15）
 *
 * 依据：dsh-meow-memory 的「按窗口 dream」——空闲 ≥3h 且避开 09–12 / 14–18 峰时。
 * consolidationGate 已有四道门（时间 / 材料 / 节流 / 锁）+ 用户刚说完话不跑，
 * 但**没有峰时门**。这里补的是调度前置条件，不动 gate 的既有语义：
 *   gate 判「该不该整理」，本模块判「这个钟点/这个空闲度适不适合跑」。
 * 两者与的关系由宿主串起来，任何一处说不跑就不跑，且手动强制不受限。
 *
 * 分寸：手动 `/api/ops dream.consolidate` 是用户明确要跑，force=true 直接放行；
 * 抑制只作用于后台自动跑，不然「我想整理一下却被钟点拦住」就很荒唐。
 *
 * 纯逻辑、零 IO、零模型：时间源与小时算法可注入，便于确定性测试。
 */
const freeze = (v) => Object.freeze(v);
const HOUR_MS = 60 * 60 * 1000;

export const PEAK_WINDOWS = Object.freeze([
  freeze({ start: 9, end: 12 }),
  freeze({ start: 14, end: 18 }),
]);
export const MIN_IDLE_MS = 3 * HOUR_MS;
export const WHY = Object.freeze({
  OK: 'off-peak', FORCED: 'forced', PEAK: 'peak-hours',
  NOT_IDLE: 'not-idle-enough', BAD_TIME: 'bad-at',
});

const clampInt = (v, lo, hi, fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

/** 本机小时。注入 hourOf 可测；默认按系统本地时区。 */
export function localHour(at, hourOf) {
  if (typeof hourOf === 'function') {
    const h = Number(hourOf(at));
    return Number.isFinite(h) ? ((Math.floor(h) % 24) + 24) % 24 : -1;
  }
  const d = new Date(Number(at));
  return Number.isFinite(d.getTime()) ? d.getHours() : -1;
}

/** 半开区间 [start, end)：18 点整不算峰时。 */
export function inPeak(hour, windows = PEAK_WINDOWS) {
  const h = Number(hour);
  const list = Array.isArray(windows) ? windows : [];
  if (!Number.isFinite(h)) return false;
  return list.some((w) => w && h >= Number(w.start) && h < Number(w.end));
}

/** 到峰时窗口结束还要等多久（毫秒）。不在峰时返回 0。 */
export function peakWaitMs(at, windows = PEAK_WINDOWS, hourOf) {
  const h = localHour(at, hourOf);
  if (!inPeak(h, windows)) return 0;
  const list = Array.isArray(windows) ? windows : [];
  const w = list.find((x) => x && h >= Number(x.start) && h < Number(x.end));
  if (!w) return 0;
  const d = new Date(Number(at));
  const base = Number.isFinite(d.getTime()) ? d.getTime() : Number(at) || 0;
  const hourStart = Math.floor(base / HOUR_MS) * HOUR_MS;
  return Math.max(0, (Number(w.end) - h) * HOUR_MS - (base - hourStart));
}

/**
 * @param {object} opts
 * @param {Function} [opts.now]       时间源
 * @param {Function} [opts.hourOf]    小时算法（可注入，测试用）
 * @param {Array}    [opts.windows]   峰时窗口，默认 [[9,12),[14,18)]
 * @param {number}   [opts.minIdleMs] 最小空闲，默认 3h
 */
export function createDreamPeakGuard(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const hourOf = typeof o.hourOf === 'function' ? o.hourOf : null;
  const windows = Array.isArray(o.windows) ? o.windows.map((w) =>
    freeze({ start: clampInt(w && w.start, 0, 23, 0), end: clampInt(w && w.end, 1, 24, 24) })) : PEAK_WINDOWS;
  const minIdleMs = Math.max(0, Number(o.minIdleMs) || MIN_IDLE_MS);
  let checked = 0;
  let suppressed = 0;
  let lastWhy = '';

  /**
   * @param {{at?:number, lastActiveAt?:number, force?:boolean}} s
   *   lastActiveAt 缺省按「够闲」处理（宿主没有活跃记录时不额外拦，避免永远不跑）。
   */
  function decide(s = {}) {
    const q = s && typeof s === 'object' ? s : {};
    const at = Number.isFinite(Number(q.at)) ? Number(q.at) : now();
    checked += 1;
    const hour = localHour(at, hourOf);
    const peak = inPeak(hour, windows);
    const activeAt = q.lastActiveAt == null ? null : Number(q.lastActiveAt);
    const idleMs = activeAt != null && Number.isFinite(activeAt) ? Math.max(0, at - activeAt) : minIdleMs;

    const done = (run, why, extra) => {
      lastWhy = why;
      if (!run) suppressed += 1;
      return freeze({
        ok: true, run, why, at, hour, inPeak: peak, idleMs,
        minIdleMs, windows, waitMs: 0, ...(extra || {}),
      });
    };

    if (q.force === true) return done(true, WHY.FORCED);
    if (!Number.isFinite(hour) || hour < 0) return done(false, WHY.BAD_TIME);
    if (peak) return done(false, WHY.PEAK, { waitMs: peakWaitMs(at, windows, hourOf) });
    if (idleMs < minIdleMs) {
      return done(false, WHY.NOT_IDLE, { waitMs: minIdleMs - idleMs });
    }
    return done(true, WHY.OK);
  }

  function stats() {
    return freeze({ checked, suppressed, lastWhy, minIdleMs,
      windows, peakWindows: windows.length, forceBypasses: 0 });
  }

  return freeze({ decide, stats });
}

export default { createDreamPeakGuard, localHour, inPeak, peakWaitMs,
  PEAK_WINDOWS, MIN_IDLE_MS, WHY };
