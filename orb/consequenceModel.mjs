/* 个人世界模型 / 后果预测（consequence model）—— G3 的收敛版。
 *
 * ── 差距是什么 ────────────────────────────────────────────────────────────
 * M4 的 value / interruption 一直是**外部喂进来的一对数字**（上一轮还是 tick 里手调的
 * `v + 0.35*idle` 与 `0.55 - 0.45*idle`）。它能用，但它不回答真正该问的三个问题：
 *   ① 现在开口，他接话的概率有多大？
 *   ② 现在开口，代价有多大（不只是「打扰」，还包括刚说过话又说的叠加代价）？
 *   ③ 现在不说，会损失什么？（有的损失是永久的：他卡在决策上干等）
 * ComBodied 的 Personal World Models 与主动对话综述的「干预收益 − 中断成本」都在说这件事。
 *
 * ── 做法：先算期望后悔，再折回 M4 的两个输入 ─────────────────────────────
 *   accept    = 先验接受率 × 历史实测接受率（样本够才混）
 *   cost      = 时段 / 用户状态 / 刚说过话的叠加惩罚
 *   gain      = 这个事件「说出来」的价值
 *   lossSilent= 不说的损失（decision-required 最高，闲聊最低）
 *   regretSpeak  = gain*accept − cost*(1−accept)
 *   regretSilent = −lossSilent
 *   value / interruption 由上面几项折出来，M4 仍是唯一裁判（本模块不 emit、不放行）。
 *
 * ── 硬边界 ────────────────────────────────────────────────────────────────
 *   · 纯算术，零模型调用、零 IO、不外发 —— 它不是「预测模型」，是可审计的期望值账；
 *   · 先验表在本文件里可读可改，任何数字都能追到公式，不做黑箱打分；
 *   · 只预测「说与不说」的相对收益，**不预测用户情绪、不预测后果内容**；
 *   · 不因授权改变任何系数（授权只影响能不能发，不影响该不该说）。
 */
const freeze = (v) => Object.freeze(v);
const clamp01 = (v) => Math.min(1, Math.max(0, Number.isFinite(Number(v)) ? Number(v) : 0));
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

/**
 * 事件先验。gain = 说出来值多少；accept = 他大概会接话的概率；
 * lossSilent = 不说会损失什么（0 = 几乎无损，只丢掉一次气氛）。
 * 数值来自前几轮调研里「用户更偏好不在时的异步协助」「不合时宜的打断摧毁信任」
 * 这两条结论的保守取值 —— 全部压低，宁可少说。
 */
export const PRIOR = freeze({
  'time.tick': freeze({ gain: 0.30, accept: 0.35, lossSilent: 0.05 }),
  'time.period-change': freeze({ gain: 0.35, accept: 0.30, lossSilent: 0.05 }),
  'user.idle-long': freeze({ gain: 0.60, accept: 0.55, lossSilent: 0.30 }),
  'user.return': freeze({ gain: 0.70, accept: 0.80, lossSilent: 0.45 }),
  'affect.mood-shift': freeze({ gain: 0.45, accept: 0.40, lossSilent: 0.15 }),
  'task.milestone': freeze({ gain: 0.65, accept: 0.60, lossSilent: 0.35 }),
  'task.done': freeze({ gain: 0.70, accept: 0.65, lossSilent: 0.40 }),
});
export const EVENT_IDS = freeze(Object.keys(PRIOR));

/** decision-required 不在 ambient 先验里：它走 timingGate 直通，这里只给「不说」的损失。 */
export const DECISION_LOSS_SILENT = 0.70;

/**
 * 人格因子（2026-11-14 用户口径：主动开口的实际判定应当由人格 / 背景 / 心情共同决定）。
 *
 * 谁在说，比说多少更重要：同一条「安静 6 分钟」，元气人格早就想搭话，向导人格还觉得
 * 没必要开口。之前这条信息完全没进判定 —— 五个人格共用同一条曲线，等于人格只是换皮。
 *
 * 两个乘子只作用在期望值账上，**不改变任何硬闸**（静默 / 急停 / 免打扰 / 授权 /
 * 预算仍然一视同仁）：
 *   · gain —— 这个人格「说出来」值多少（爱说的抬，话少的压）
 *   · cost —— 这个人格开口的「打扰感」（温柔型更怕吵到你）
 * 数值区间刻意收在 0.85~1.20：人格能改变倾向与快慢，但没有权限把打扰频率推到失控。
 */
export const PERSONA_PROFILE = freeze({
  gentle: freeze({ gain: 0.95, cost: 1.08, note: '更怕吵到你，宁愿多等一会' }),
  genki: freeze({ gain: 1.30, cost: 0.82, note: '爱搭话，安静一会就想说' }),
  comrade: freeze({ gain: 1.15, cost: 0.92, note: '习惯报进度，愿意先开口' }),
  guide: freeze({ gain: 0.88, cost: 1.05, note: '没正事不开口' }),
  tsundere: freeze({ gain: 1.00, cost: 1.00, note: '基准曲线：嘴硬不改频率' }),
});
export const PERSONA_NEUTRAL = freeze({ gain: 1, cost: 1, note: '未指定人格，按基准' });

export function personaProfile(persona) {
  const id = String(persona || '').trim();
  return PERSONA_PROFILE[id] || PERSONA_NEUTRAL;
}

export const VERDICT = freeze({ SPEAK: 'speak', HOLD: 'hold' });
export const REASON = freeze({
  NO_PRIOR: 'no-prior',
  DND: 'user-focus-or-dnd',
  QUIET: 'quiet-hours',
  JUST_SPOKE: 'spoke-recently',
  LOW_REGRET: 'regret-below-silence',
  DECISION: 'decision-required',
  PASS: 'regret-above-silence',
});

/* 沉默压力：开口价值随时间累积 —— 这是「陪伴本来就需要偶尔打扰」的量化，
   而不是「等久了就该说」。
   2026-11-14 修正封顶时长（原 20 分钟）：用户反馈「等了七八分钟始终没有主动开口」。
   代进真实公式就能看出问题 —— time.tick 的 expectedGain 只有 0.30×0.35 = 0.105，
   开口价值几乎全部来自这项沉默压力，而 20 分钟才封顶意味着：
     离开 15 分钟：压力项 0.30、打断成本 0.10 → score 0.57 差 0.005 不过；
     离开 16 分钟：才第一次过 0.35 阈值。
   也就是说默认要**安静 16 分钟**才会开口，7~8 分钟当然没动静。
   封顶缩到 7 分钟：约 6.3 分钟起可开口，配合 3 分钟一次的 tick，
   实际 6~9 分钟就会有第一句。刷屏仍由预算（10 分钟 3 条）+ 刚说过话惩罚守住。 */
export const PRESSURE_FULL_MS = 7 * 60 * 1000;
export const PRESSURE_WEIGHT = 0.40;
/* 刚说过话的叠加惩罚：8 分钟内再说，打断成本额外 +0.20。 */
export const JUST_SPOKE_MS = 8 * 60 * 1000;
export const JUST_SPOKE_PENALTY = 0.20;

/* ── 事件型独立口径（2026-11-14，主动开口改造第 3 条）─────────────────────
 * 之前所有事件共用一条曲线：value 主要来自「沉默压力」（按 awayMs 累积）、
 * interruption 由 awayMs 压低。于是「刚交互过但恰好发生了正事」永远过不了
 * M4 的 0.35 阈值 —— 伙伴只能干等空闲，这是「不像真人」的根因。
 *
 * 现在分两条：
 *   · ambient 三件套（time.tick / time.period-change / user.idle-long）：
 *     **完全保留**原公式（awayMs → idle → cost，pressureTerm 抬 value），
 *     既有的首句时点 / 人格 / 深夜契约一个字都不动；
 *   · 内容事件（user.return / task.milestone / task.done / affect.mood-shift）：
 *     awayMs 完全不参与。value 由事件先验 × 接受率 × 人格 + 新鲜度加成，
 *     interruption 由 userState / 时段 / 刚说过话 / 事件是否陈旧决定。
 *     说一件正事的基础打断成本比闲聊低（0.30 vs 0.55），但事过境迁会涨回去。
 * 所有硬闸（quiet / dnd / JUST_SPOKE / decision-required / M4 预算）一视同仁。 */
export const AMBIENT_EVENTS = freeze(['time.tick', 'time.period-change', 'user.idle-long']);
export const EVENT_FRESH_MS = 2 * 60 * 1000;    // 2 分钟内的事件算「刚发生」
export const EVENT_BASE_COST = 0.30;
export const EVENT_STALE_COST = 0.15;           // 陈旧事件再提，额外打扰
export const EVENT_FRESH_BONUS = 0.15;          // 新鲜事件的价值加成

export function createConsequenceModel(opts = {}) {
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  let forecasts = 0;
  let speakCount = 0;
  let holdCount = 0;
  let lastSpokeAt = 0;

  /** 宿主在真的投放之后调用，用于「刚说过话」的叠加惩罚与统计。 */
  function noteSpoken(at = clock()) {
    lastSpokeAt = Number.isFinite(Number(at)) ? Number(at) : clock();
    speakCount += 1;
    return freeze({ ok: true, lastSpokeAt });
  }

  /**
   * 预测「说 / 不说」。
   * @param {object} input.event 事件 id
   * @param {object} input.sense lifeProactivity.senseTime() 的结果
   * @param {object} input.history { rate, samples } 来自 narrativeSelf.acceptanceRate()
   * @param {object} input.motive  { bias: -1..1 } 来自 intrinsicMotives.drive()
   */
  function forecast(input = {}) {
    const o = input && typeof input === 'object' ? input : {};
    const event = String(o.event || '');
    const sense = o.sense && typeof o.sense === 'object' ? o.sense : {};
    const at = num(o.at, num(sense.at, clock()));
    const prior = PRIOR[event];
    forecasts += 1;

    const decisionRequired = o.decisionRequired === true;
    const userState = String(o.userState || 'idle');
    const dnd = userState === 'focus' || userState === 'dnd';
    const quiet = sense.quiet === true;

    const g = prior ? prior.gain : 0.30;
    const baseAccept = prior ? prior.accept : 0.35;
    const lossSilent = decisionRequired ? DECISION_LOSS_SILENT : (prior ? prior.lossSilent : 0.05);
    /* 只有「真实发生的内容事件」走新口径；未知事件 / ambient 一律走旧曲线。 */
    const eventDriven = !!prior && !AMBIENT_EVENTS.includes(event);
    const freshnessMs = Math.max(0, num(o.freshnessMs, 0));
    const fresh = clamp01(1 - freshnessMs / EVENT_FRESH_MS);

    /* 历史实测接受率：样本 ≥3 才混，且只占四成 —— 少量样本不该推翻先验。 */
    const hist = o.history && typeof o.history === 'object' ? o.history : null;
    const observed = hist && hist.enough === true && Number.isFinite(Number(hist.rate))
      ? clamp01(hist.rate) : null;
    const accept = clamp01(observed == null ? baseAccept : 0.6 * baseAccept + 0.4 * observed);

    /* 打断成本：先看硬状态，再看「离开多久」——久离时打扰成本自然低。
       2026-11-14 把起算点从 5 分钟提前到 3 分钟、满值从 15 分钟收到 7 分钟：
       原来 3~5 分钟这一段成本仍然很高，代进 score 后必须熬到十几分钟才降下来，
       与「等几分钟就该有反应」的直觉差了一个量级。 */
    const awayMin = Math.max(0, num(sense.awayMs, 0) / 60000);
    const idle = clamp01((awayMin - 3) / 4);         // 离开 3min 起算，7min 达满
    /* 事件型不看「安静了多久」：说一件正事的成本只取决于时段 / 用户状态 /
       刚说过话 / 这件事是不是还新鲜。事过境迁再提，成本涨回去。 */
    let cost;
    if (quiet) cost = 0.90;
    else if (eventDriven) cost = EVENT_BASE_COST + EVENT_STALE_COST * (1 - fresh);
    else cost = 0.55 - 0.45 * idle;
    if (dnd) cost = 1;
    const sinceSpoke = lastSpokeAt ? Math.max(0, at - lastSpokeAt) : Infinity;
    if (sinceSpoke < JUST_SPOKE_MS) cost = clamp01(cost + JUST_SPOKE_PENALTY);

    /* 沉默压力：从「上次开口」而不是「上次交互」算起 —— 他刚说了话但你没接，
       和你们俩都安静了二十分钟，是两件事。 */
    const sinceContact = Math.min(
      lastSpokeAt ? sinceSpoke : Infinity,
      Math.max(0, num(sense.awayMs, PRESSURE_FULL_MS)),
    );
    const pressure = Number.isFinite(sinceContact) ? clamp01(sinceContact / PRESSURE_FULL_MS) : 1;
    /* 事件型不靠「沉默压力」抬价值：有事说事，不是憋久了才说。 */
    const effectivePressure = eventDriven ? 0 : pressure;

    /* G4 动机偏差：-1（完全不想说）→ +1（很想说），只挪 ±0.12，动机不能覆盖后果。 */
    const bias = Math.max(-1, Math.min(1, num(o.motive && o.motive.bias, 0)));
    /* 人格因子：谁在说，影响「说出来值多少」与「打扰感多重」，不动任何硬闸。 */
    const personaId = String(o.persona || '').trim();
    const profile = personaProfile(personaId);
    const pressureTerm = PRESSURE_WEIGHT * effectivePressure * (1 + 0.3 * bias) * profile.gain;

    const expectedGain = g * accept * profile.gain;
    const costEff = clamp01(cost * profile.cost);
    const regretSpeak = expectedGain - costEff * (1 - accept);
    const regretSilent = -lossSilent;

    /* 折回 M4 的两个输入：value 是「说出来值多少（ambient 含沉默压力，
       事件型含新鲜度加成）」，interruption 就是代价。
       M4 的 score = value − 0.6*interruption 仍是最终裁判。 */
    const value = clamp01(expectedGain + (eventDriven ? EVENT_FRESH_BONUS * fresh : pressureTerm));
    const interruption = costEff;

    let verdict = VERDICT.HOLD;
    let reason = REASON.LOW_REGRET;
    if (decisionRequired) { verdict = VERDICT.SPEAK; reason = REASON.DECISION; }
    else if (!prior) reason = REASON.NO_PRIOR;
    else if (dnd) reason = REASON.DND;
    else if (quiet) reason = REASON.QUIET;
    else if (sinceSpoke < JUST_SPOKE_MS) reason = REASON.JUST_SPOKE;
    else if (regretSpeak > regretSilent) { verdict = VERDICT.SPEAK; reason = REASON.PASS; }

    if (verdict === VERDICT.HOLD) holdCount += 1;

    return freeze({
      ok: true, at, event, verdict, reason,
      value, interruption,
      /* 期望值账全部公开：任何一个数字都能手算复现。 */
      expectedGain: round(expectedGain), accept: round(accept),
      cost: round(costEff), baseCost: round(cost),
      persona: personaId || null,
      personaGain: profile.gain, personaCost: profile.cost, personaNote: profile.note,
      lossSilent: round(lossSilent),
      regretSpeak: round(regretSpeak), regretSilent: round(regretSilent),
      regret: round(regretSpeak - regretSilent),
      pressure: round(effectivePressure), pressureTerm: round(pressureTerm),
      /* 口径可审计：是不是事件型、事件多新鲜、以及 awayMs 有没有参与。 */
      eventDriven, freshnessMs, freshness: round(fresh), awayMsUsed: !eventDriven,
      motiveBias: round(bias),
      confidence: observed == null ? 'prior-only' : 'prior+history',
      samples: hist && Number.isFinite(Number(hist.samples)) ? Number(hist.samples) : 0,
      modelCalls: 0, writes: 0, outbound: 0,
      predictsUserEmotion: false, predictsOutcomeContent: false,
    });
  }

  function snapshot() {
    return freeze({
      ok: true, forecasts, speak: speakCount, hold: holdCount,
      lastSpokeAt: lastSpokeAt || null,
      priors: EVENT_IDS.length,
      deterministic: true, modelCalls: 0, writes: 0, outbound: 0,
      /* 诚实边界：这是期望值账，不是学出来的世界模型。 */
      learned: false, trained: false,
    });
  }

  return freeze({ forecast, noteSpoken, snapshot, PRIOR, VERDICT, REASON });
}

const round = (v) => Math.round(v * 1000) / 1000;

export default {
  createConsequenceModel, PRIOR, EVENT_IDS, VERDICT, REASON,
  DECISION_LOSS_SILENT, PRESSURE_FULL_MS, PRESSURE_WEIGHT,
  AMBIENT_EVENTS, EVENT_FRESH_MS, EVENT_BASE_COST, EVENT_STALE_COST, EVENT_FRESH_BONUS,
};
