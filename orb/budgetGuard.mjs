/* budgetGuard.mjs — 全量落地后的四条成本硬条件（可断言，不靠自觉）
 *
 * 对应《全量落地后积分与反应速度可接受性评估》§五：
 *   ① 按命令触发，禁止常驻轮询；② 注入复用既有 900 上限，不新增独立配额；
 *   ③ 长任务异步、不进首字路径；④ 本地零 token 的路不许改成模型调用。
 * 另含社区实践「显性不是免费的」：账本 IO 单独列栏。
 */
const freeze = Object.freeze;

export const HARD = freeze({
  MAX_INJECT_CHARS: 900,
  MIN_GAP_MS: 12000,
  WINDOW_MS: 600000,
  WINDOW_MAX: 8,
});
export const CONDITIONS = freeze(['command-only', 'reuse-budget', 'async-longtask', 'zero-model-call']);
export const CODE = freeze({
  OK: 'ok',
  POLLING: 'polling-denied',
  TOO_LONG: 'inject-over-cap',
  SYNC: 'long-task-in-first-token-path',
  MODEL_CALL: 'model-call-added',
  BUDGET: 'budget-exceeded',
});

const DENY_TRIGGERS = freeze(['interval', 'polling', 'heartbeat', 'timer', '1hz', 'setinterval', 'cron']);

/** ① 触发模型：只认 command / explicit / user-turn。 */
export function checkTrigger(mode = '', opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const m = String(mode || '').toLowerCase();
  const denied = DENY_TRIGGERS.some((t) => m.includes(t));
  const allowed = ['command', 'explicit', 'user-turn', 'on-demand'].some((t) => m.includes(t));
  if (denied || !allowed) {
    return freeze({ ok: false, code: CODE.POLLING, mode: m,
      reason: '新增能力必须按命令触发；1Hz 常驻上报是节流方案的 75 倍成本' });
  }
  return freeze({ ok: true, code: CODE.OK, mode: m });
}

/** ② 注入总量：超 900 截断并标记，绝不新开独立配额。 */
export function checkInjection(text, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const max = Math.max(1, Math.floor(Number(o.maxChars) || HARD.MAX_INJECT_CHARS));
  const s = String(text == null ? '' : text);
  const truncated = s.length > max;
  return freeze({ ok: true, code: CODE.OK, chars: Math.min(s.length, max), originalChars: s.length,
    truncated, text: truncated ? s.slice(0, max) : s, maxChars: max,
    independentQuota: false });
}

/** ③ 长任务：必须 async 且不在首字路径。 */
export function checkLongTask(input = {}) {
  const i = input && typeof input === 'object' ? input : {};
  const ok = i.async === true && i.inFirstTokenPath !== true;
  return freeze({ ok, code: ok ? CODE.OK : CODE.SYNC,
    reason: ok ? '' : 'ffmpeg 量测 / VAD 对照必须异步，并先说一句进度；不许阻塞首字' });
}

/** ④ 模型调用次数：全量方案不得比落地前多。 */
export function checkModelCalls(before, after) {
  const b = Number(before) || 0, a = Number(after) || 0;
  const ok = a <= b;
  return freeze({ ok, code: ok ? CODE.OK : CODE.MODEL_CALL, before: b, after: a,
    reason: ok ? '' : '本地零 token 的路不许改成模型调用' });
}

/** 节流：复用 screenPercept.BUDGET，不新增计时器。 */
export function checkCadence(stamps = [], opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const now = Number.isFinite(Number(o.now)) ? Number(o.now) : Date.now();
  const minGap = Number.isFinite(Number(o.minGapMs)) ? Number(o.minGapMs) : HARD.MIN_GAP_MS;
  const win = Number.isFinite(Number(o.windowMs)) ? Number(o.windowMs) : HARD.WINDOW_MS;
  const max = Number.isFinite(Number(o.windowMax)) ? Number(o.windowMax) : HARD.WINDOW_MAX;
  const list = (Array.isArray(stamps) ? stamps : []).map(Number).filter(Number.isFinite);
  const inWindow = list.filter((t) => now - t >= 0 && now - t < win);
  const last = inWindow.length ? Math.max(...inWindow) : -Infinity;
  if (inWindow.length >= max) return freeze({ ok: false, code: CODE.BUDGET, reason: '窗口内次数已达上限', used: inWindow.length, max });
  if (now - last < minGap) return freeze({ ok: false, code: CODE.BUDGET, reason: '未达最小间隔', waitMs: minGap - (now - last) });
  return freeze({ ok: true, code: CODE.OK, used: inWindow.length, max });
}

/** 账本 IO 单独列栏：显性编排不是免费的。 */
export function ledgerIo(items = []) {
  const list = Array.isArray(items) ? items : [];
  return freeze({ count: list.length, bytes: list.reduce((n, x) => n + String(x == null ? '' : x).length, 0),
    note: '账本 IO 与业务工作量分栏统计，不合并计数' });
}

export function createBudgetGuard(opts = {}) {
  const stamps = [];
  let denied = 0;
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  return freeze({
    trigger: (m) => { const r = checkTrigger(m, opts); if (!r.ok) denied += 1; return r; },
    inject: (t, o) => checkInjection(t, { ...opts, ...(o || {}) }),
    longTask: checkLongTask,
    modelCalls: checkModelCalls,
    admit: (o) => {
      const r = checkCadence(stamps, { ...opts, ...(o || {}), now: now() });
      if (r.ok) stamps.push(now()); else denied += 1;
      return r;
    },
    ledgerIo,
    stats: () => freeze({ denied, admitted: stamps.length, conditions: CONDITIONS, polling: false }),
  });
}

export default { HARD, CONDITIONS, CODE, checkTrigger, checkInjection, checkLongTask, checkModelCalls, checkCadence, ledgerIo, createBudgetGuard };
