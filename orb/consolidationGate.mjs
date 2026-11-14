/* consolidationGate.mjs — 睡眠巩固的调度闸门（2026-11-13）
 *
 * ── 为什么需要一道闸门而不是一个定时器 ────────────────────────────────────
 * 梦巩固（dreamConsolidator）本身是纯函数：给一批条目，合并重复、标记未核实、建索引。
 * 但「什么时候跑」才是真问题。OpenClaw / Honcho / CognitiveX 这几家的共同做法是**四道门**：
 *   ① 时间门：距上次巩固太近就别跑（不然同一批东西被反复嚼）；
 *   ② 材料门：新条目太少就跑一次纯属浪费（少于 N 条直接跳过）；
 *   ③ 节流门：无论多少新东西，短时间内不重复跑（抖动保护）；
 *   ④ 锁门：已经在跑就不再进（重入保护）。
 * 另外加一条本机口径：**用户正在说话时不跑** —— 巩固是后台整理，不该抢前台资源。
 *
 * ── 本模块的边界 ──────────────────────────────────────────────────────────
 * 只判「该不该跑」，不执行任何巩固、不读任何内容。
 * 状态全在闭包里，零 IO；想持久化就由宿主自己存 lastRunAt / 当天计数。
 */
const freeze = (v) => Object.freeze(v);

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const GATE = freeze({
  MIN_GAP_MS: 24 * HOUR,      // 时间门：一天最多一次真正的巩固
  MIN_ENTRIES: 5,             // 材料门：新条目少于 5 条不值得跑
  THROTTLE_MS: 10 * MIN,      // 节流门：任何情况下 10 分钟内不重复跑
  MAX_PER_DAY: 2,             // 兜底上限：一天两次
  QUIET_AFTER_TURN_MS: 60 * 1000, // 用户刚说完话的一分钟内不跑
});

/**
 * @param {object} opts
 * @param {Function} [opts.now]
 * @param {object} [opts.gate] 覆盖默认阈值（测试用）
 */
export function createGate(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const g = Object.assign({}, GATE, o.gate && typeof o.gate === 'object' ? o.gate : {});

  let lastRunAt = 0;
  let running = false;
  let runs = 0;
  let dayKey = '';
  let runsToday = 0;
  let lastWhy = '';

  function dayOf(at) {
    const d = new Date(at);
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  function rollDay(at) {
    const k = dayOf(at);
    if (k !== dayKey) { dayKey = k; runsToday = 0; }
  }

  /**
   * 该不该跑。
   * @param {{entries?:number, at?:number, busy?:boolean, lastTurnAt?:number}} s
   *   entries    待巩固的新条目数
   *   busy       前台是否正忙（有任务在跑）
   *   lastTurnAt 上一次用户对话的时刻
   */
  function decide(s = {}) {
    const at = Number.isFinite(Number(s.at)) ? Number(s.at) : now();
    rollDay(at);
    const entries = Math.max(0, Number(s.entries) || 0);
    const deny = (why, extra) => {
      lastWhy = why;
      return freeze(Object.assign({ ok: true, run: false, why, at, runs, runsToday, running }, extra || {}));
    };

    if (running) return deny('locked');
    if (s.busy === true) return deny('busy');
    /* 用户刚说完话：巩固是后台整理，不该在这个当口抢资源或改记忆。 */
    const lastTurnAt = Number(s.lastTurnAt) || 0;
    if (lastTurnAt && at - lastTurnAt < g.QUIET_AFTER_TURN_MS) {
      return deny('recent-turn', { waitMs: g.QUIET_AFTER_TURN_MS - (at - lastTurnAt) });
    }
    if (lastRunAt && at - lastRunAt < g.THROTTLE_MS) {
      return deny('throttled', { waitMs: g.THROTTLE_MS - (at - lastRunAt) });
    }
    if (entries < g.MIN_ENTRIES) return deny('not-enough-material', { entries, need: g.MIN_ENTRIES });
    if (lastRunAt && at - lastRunAt < g.MIN_GAP_MS) {
      return deny('daily-gap', { waitMs: g.MIN_GAP_MS - (at - lastRunAt) });
    }
    if (runsToday >= g.MAX_PER_DAY) return deny('daily-cap');

    return freeze({ ok: true, run: true, why: 'due', at, entries, runs, runsToday, running: false });
  }

  /** 开跑（拿锁）。返回 false 表示已经在跑。 */
  function begin(at = now()) {
    if (running) return false;
    running = true;
    return true;
  }

  /** 结束（放锁 + 记账）。失败也要调用 —— 否则锁永远不释放，巩固就再也不会跑。 */
  function finish(ok = true, at = now()) {
    running = false;
    runs += 1;
    runsToday += 1;
    lastRunAt = Number(at) || now();
    lastWhy = ok ? 'ran' : 'ran-failed';
    return freeze({ ok: true, runs, runsToday, lastRunAt });
  }

  function snapshot() {
    return freeze({
      ok: true,
      running, runs, runsToday, lastRunAt, lastWhy,
      gate: freeze({ ...g }),
      /* 明确：本模块不读内容、不写盘、不调模型，只做调度。 */
      readsContent: false, writes: 0, modelCalls: 0,
    });
  }

  return freeze({ decide, begin, finish, snapshot });
}

export default { createGate, GATE };
