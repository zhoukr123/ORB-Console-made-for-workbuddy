/* M4 timingGate —— 纯逻辑时机判定（构建期内建，零外部依赖，零模型调用）。
 *
 * 「判定与生成解耦」：要不要开口由这里的确定性算术决定，不调模型；
 * 开口之后说什么才交给模型 / 模板。这样主动表达的成本可预算、行为可复现，
 * 也不会出现「为了判断该不该说话，先花一次模型调用」的倒挂。
 *
 * 三条硬规矩：
 *   · 专注 / 免打扰 / 静默在场下，ambient 与 progress 一律不 emit（emitCount 不涨）；
 *   · decision-required 直通，但不占 ambient 预算（不该让紧急确认被闲聊额度挤掉）；
 *   · 隐藏期被压下的表达回场时**不补发**，只回在场、不回情绪。
 *
 * 第四条（第五轮补）：**等待升值**。一个念头一直压着不等于它一直不值得说 ——
 * 前沿做法（Claude Duet 的 should_interrupt / PRISM 的成本敏感门控）都含「等了多久」这一项。
 * 但纯加法会把毫无价值的话养大，所以这里的规则是「先有底子才配升值」，见 AGING。
 */

export const INTENT = Object.freeze({
  DECISION: 'decision-required',
  PROGRESS: 'progress',
  AMBIENT: 'ambient',
});

export const USER_STATE = Object.freeze({ FOCUS: 'focus', DND: 'dnd', IDLE: 'idle' });
export const ACTION = Object.freeze({ SPEAK: 'speak', SILENT: 'silent', DEFER: 'defer' });

export const REASON = Object.freeze({
  PASSTHROUGH: 'decision-required-passthrough',
  HIDDEN: 'hidden-no-replay',
  DO_NOT_DISTURB: 'focus-or-dnd',
  LOW_VALUE: 'low-value',
  BUDGET: 'budget-exhausted',
  PASS: 'value-pass',
});

const clamp01 = (v) => Math.min(1, Math.max(0, Number.isFinite(Number(v)) ? Number(v) : 0));

/* 等待升值的四道约束（每条都对应一种「照抄前沿会翻车」的失败模式）：
 *   1. MIN_VALUE —— 纯加法下 value=0 的废话等六小时也能过门槛。所以**先有底子才配升值**，
 *      低于 MIN_VALUE 的念头等多久都不升。这是与 Duet 刻意不同的一处收紧。
 *   2. RATE / CAP —— 升值有速率也有封顶：约 5 小时到顶，最多加 0.3。
 *      不封顶的话，「压了两天」会变成「现在你非说不可」，比不说话更糟。
 *   3. 专注 / 免打扰不参与升值 —— 用户说「我在忙」是事实，不该被时间打败。
 *      这里的取舍：**升值只对抗「不够值」，不对抗「明确不要」**。
 *   4. mute 是终止符 —— 用户显式否掉的事，清账后不再升值，也不会被后来的等待"复活"。
 */
export const AGING = Object.freeze({
  MIN_VALUE: 0.15,
  RATE: 0.06,
  CAP: 0.3,
  CAP_MS: 5 * 60 * 60 * 1000,
});

/* 共享预算：多个 gate / 多个表达通道共用一个计数器，避免「每个通道各有一份额度」
   叠加成刷屏。windowMs 到期自动回卷。 */
export function createBudget(opts = {}) {
  let max = Math.max(0, Number.isFinite(Number(opts.max)) ? Number(opts.max) : 3);
  const windowMs = Math.max(1, Number.isFinite(Number(opts.windowMs)) ? Number(opts.windowMs) : 10 * 60 * 1000);
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  let windowStart = clock();
  let used = 0;
  function roll() {
    const t = clock();
    if (t - windowStart >= windowMs) { windowStart = t; used = 0; }
  }
  return Object.freeze({
    take(n = 1) {
      roll();
      const k = Math.max(0, Number(n) || 0);
      if (used + k > max) return false;
      used += k;
      return true;
    },
    left() { roll(); return Math.max(0, max - used); },
    stats() { roll(); return Object.freeze({ max, used, left: Math.max(0, max - used), windowMs }); },
    /* 档位切换时重设额度（2026-11-22）：只调上限、不清空已用量，
       避免「切到及时」靠清空窗口刷出额外开口。 */
    setMax(n) {
      const k = Math.trunc(Number(n));
      if (!Number.isFinite(k) || k < 0) return false;
      max = k;
      if (used > max) used = max;
      return true;
    },
    reset() { used = 0; windowStart = clock(); },
  });
}

export function createTimingGate(opts = {}) {
  const budget = opts.budget || createBudget(opts);
  const defaultThreshold = Number.isFinite(Number(opts.threshold)) ? Number(opts.threshold) : 0.35;
  let threshold = defaultThreshold;
  const interruptWeight = Number.isFinite(Number(opts.interruptWeight)) ? Number(opts.interruptWeight) : 0.6;
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  let hidden = false;
  let emitCount = 0;
  let suppressed = 0;
  let suppressMark = 0;   // 进入隐藏期时的计数快照，用来报告「本轮压下了多少」
  let modelCalls = 0;     // 恒 0：本模块不 import 任何模型 / 网络能力
  let agedOut = 0;        // 有多少次 emit 是靠升值才过门槛的（可解释性用）
  /* 等待账本：key → 首次被压下的时刻。只存时刻，不存任何正文。 */
  const waiting = new Map();

  function silent(reason, extra = {}) {
    suppressed += 1;
    return Object.freeze({
      emit: false, action: ACTION.SILENT, reason, cost: 0, modelCalls,
      budgetLeft: budget.left(), replay: false, ...extra,
    });
  }

  /* 压下但记账：同一个 key 只记第一次，等待时长从那一刻起算。
     没有 key 的调用不记账（等价于旧行为，完全向后兼容）。 */
  function hold(key, reason, extra = {}) {
    if (key && !waiting.has(key)) waiting.set(key, clock());
    const waitMs = key && waiting.has(key) ? Math.max(0, clock() - waiting.get(key)) : 0;
    return silent(reason, { key: key || null, waitMs, ...extra });
  }

  function agingFor(key) {
    if (!key || !waiting.has(key)) return 0;
    const span = Math.min(AGING.CAP_MS, Math.max(0, clock() - waiting.get(key)));
    return Math.min(AGING.CAP, AGING.RATE * (span / 3600000));
  }

  function decide(ctx = {}) {
    const o = ctx && typeof ctx === 'object' ? ctx : {};
    /* 档位松紧（2026-11-22）：宿主每次判定前把当前档位的 threshold / budgetMax
       透传进来。不传就是原来的默认值，既有调用方行为逐字不变。 */
    const t = Number(o.threshold);
    if (o.threshold != null && Number.isFinite(t) && t >= 0 && t <= 1) threshold = t;
    const bm = Number(o.budgetMax);
    if (o.budgetMax != null && Number.isFinite(bm) && bm >= 0) budget.setMax(bm);
    const intent = Object.values(INTENT).includes(o.intent) ? o.intent : INTENT.AMBIENT;
    const key = typeof o.key === 'string' ? o.key.trim() : '';
    /* 静默在场：不记账。恢复不补发是既有纪律，静默期也不该偷偷攒升值额度。 */
    if (hidden) return silent(REASON.HIDDEN, { key: key || null, waitMs: 0, aging: 0 });
    /* 紧急确认直通：不受专注 / 预算影响，也不消耗 ambient 额度。 */
    if (intent === INTENT.DECISION || o.decisionRequired === true) {
      if (key) waiting.delete(key);
      emitCount += 1;
      return Object.freeze({
        emit: true, action: ACTION.SPEAK, reason: REASON.PASSTHROUGH,
        score: 1, cost: 0, modelCalls, budgetCharged: false, budgetLeft: budget.left(),
        replay: false, key: key || null, waitMs: 0, aging: 0,
      });
    }
    /* 专注 / 免打扰：硬压。记账但不让 aging 生效 —— 「别烦我」不能被时间打败。 */
    if (o.userState === USER_STATE.FOCUS || o.userState === USER_STATE.DND) {
      return hold(key, REASON.DO_NOT_DISTURB, { aging: 0, agedOut: false });
    }
    const value = clamp01(o.value);
    const interruption = clamp01(o.interruption);
    const aging = value >= AGING.MIN_VALUE ? agingFor(key) : 0;
    const score = value + aging - interruptWeight * interruption;
    if (score < threshold) {
      /* 记下这一轮为什么没说话：没底子（不配升）/ 底子不够（还在等）。 */
      return hold(key, REASON.LOW_VALUE, { score, aging, agedOut: false, underFloor: value < AGING.MIN_VALUE });
    }
    const byAging = aging > 0 && value - interruptWeight * interruption < threshold;
    if (!budget.take(1)) {
      /* 预算用尽：DEFER 也是「还没说出口」，继续记账，别把等待清零。 */
      if (key && !waiting.has(key)) waiting.set(key, clock());
      return Object.freeze({
        emit: false, action: ACTION.DEFER, reason: REASON.BUDGET, score,
        cost: 0, modelCalls, budgetLeft: 0, replay: false,
        key: key || null, waitMs: key && waiting.has(key) ? Math.max(0, clock() - waiting.get(key)) : 0,
        aging, agedOut: false,
      });
    }
    if (key) waiting.delete(key);
    if (byAging) agedOut += 1;
    emitCount += 1;
    return Object.freeze({
      emit: true, action: ACTION.SPEAK, reason: REASON.PASS, score,
      cost: 0, modelCalls, budgetCharged: true, budgetLeft: budget.left(),
      replay: false, key: key || null, aging, agedOut: byAging,
    });
  }

  /* 用户显式否掉某个念头：清账，之后不再升值。 */
  function mute(key) {
    const k = typeof key === 'string' ? key.trim() : '';
    if (!k) return Object.freeze({ ok: false, reason: 'bad-key' });
    const had = waiting.delete(k);
    return Object.freeze({ ok: true, muted: had, key: k });
  }

  /* 已说过 / 已过期：清账，但不算 mute（下次出现是新的一次，从头计时）。 */
  function settle(key) {
    const k = typeof key === 'string' ? key.trim() : '';
    if (!k) return Object.freeze({ ok: false, reason: 'bad-key' });
    return Object.freeze({ ok: true, settled: waiting.delete(k), key: k });
  }

  /* 只读快照：暴露「等了多久」，不暴露内容（本来就只存时刻）。 */
  function pending() {
    const now = clock();
    return Object.freeze([...waiting.entries()].map(([key, since]) => Object.freeze({
      key, waitMs: Math.max(0, now - since), aging: Math.min(AGING.CAP, AGING.RATE * (Math.min(AGING.CAP_MS, Math.max(0, now - since)) / 3600000)),
    })));
  }

  /* 静默在场：只切状态，不暂停后台合法任务；恢复时明确 replay=false。 */
  function setHidden(v) {
    const was = hidden;
    hidden = !!v;
    if (!was && hidden) suppressMark = suppressed;
    if (was && !hidden) {
      /* 回场时把静默期的等待账清掉：既有的「不补发」纪律落到账本上，就是这支。 */
      waiting.clear();
      return Object.freeze({
        ok: true, hidden: false, replay: false, emittedOnResume: 0,
        suppressedWhileHidden: suppressed - suppressMark,
      });
    }
    return Object.freeze({ ok: true, hidden, replay: false, resumedBackgroundTasks: hidden });
  }

  function stats() {
    return Object.freeze({
      emitCount, suppressed, modelCalls, hidden, agedOut,
      waiting: waiting.size,
      budget: budget.stats(), threshold, interruptWeight,
      agingRule: Object.freeze({ ...AGING }),
    });
  }

  return Object.freeze({ decide, setHidden, stats, budget, mute, settle, pending });
}

export default { createTimingGate, createBudget, INTENT, USER_STATE, ACTION, REASON, AGING };
