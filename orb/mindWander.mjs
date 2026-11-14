/* mindWander.mjs — 走神 / 默认模式网络（DMN），2026-11-13
 *
 * ── 前沿依据 ──────────────────────────────────────────────────────────────
 *  · 默认模式网络：人「什么都不做」时大脑反而在大量加工 —— 回放、连线、预演。
 *    Claude Code 的 Dreaming、OpenClaw 的 DMN 插件、ARNOLD 的 subconscious 都是同一件事的工程版：
 *    **用户不在时，伙伴自己在想事情，而且下一次思考接着上一次**（不从零开始）。
 *  · DMN 插件的四条硬规矩，这里照抄：
 *    ① 空闲才触发；② 继承上一次的思考（连续性）；③ 换引擎，避免同一个角度绕死；
 *    ④ 记住「已经想透的主题」，不反复嚼同一件事。
 *  · 产出不是给用户的推送，而是**内部念头**：可以变成下一轮主动开口的素材，
 *    也可以什么都不是（大多数走神本来就没什么结果）。
 *
 * ── 本模块的边界 ──────────────────────────────────────────────────────────
 * 只排「现在该不该走神、走哪个引擎、给什么种子」，不生成文本、不调模型、不落盘。
 * 引擎用固定枚举 + 固定提示语（内部指令），真正的自由发挥留给调用方那一轮生成。
 */
const freeze = (v) => Object.freeze(v);

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

export const ENGINE = freeze({
  replay: 'replay',           // 回放：把最近发生的事重新过一遍，找当时没注意到的细节
  association: 'association', // 连线：把两件不相干的事摆在一起，看有没有联系
  incubation: 'incubation',   // 孵育：带着一个没解决的问题发呆
  critique: 'critique',       // 自审：对自己最近的做法提出一条反对意见
  wander: 'wander',           // 漫游：没有目标，想到哪算哪
});

export const PROMPT = freeze({
  [ENGINE.replay]: '回放最近这一段：挑一件具体的事，重新过一遍，找一处当时没注意到的细节。',
  [ENGINE.association]: '把两件看起来无关的事摆在一起（一件来自记忆，一件来自刚才的屏幕/对话），看有没有一条真实的联系。',
  [ENGINE.incubation]: '带着那个还没解决的问题发呆，不要急着给答案：先把它换一种说法。',
  [ENGINE.critique]: '对自己最近的一个做法提一条反对意见：如果它是错的，错在哪一步？',
  [ENGINE.wander]: '没有目标地想想：此刻冒出来的第一个念头是什么，它连着哪件旧事？',
});

/* 触发与节流：空闲 12 分钟起算，最快 40 分钟一次，一天最多 6 次。
   数字都偏保守 —— 走神多了会变成噪音，用户看到的是「这 AI 老在自言自语」。 */
export const POLICY = freeze({
  IDLE_AFTER_MS: 12 * MIN,
  MIN_GAP_MS: 40 * MIN,
  MAX_PER_DAY: 6,
  /* 连续两次不能同一个引擎，避免绕死在一个角度上。 */
  NO_REPEAT: true,
});

/** 稳定哈希：同一个 (时刻, 种子) 永远同一个引擎，可复现、不引入随机数。 */
function hash32(s) {
  let h = 2166136261 >>> 0;
  const str = String(s);
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

const ENGINES = Object.keys(ENGINE);

/**
 * @param {object} input
 * @param {number} input.at            现在
 * @param {number} input.idleMs        距上次真实对话多久
 * @param {number} input.lastRunAt     上次走神的时刻（0 = 没走过）
 * @param {string} input.lastEngine    上次用的引擎
 * @param {number} input.runsToday     今天已走神次数
 * @param {string[]} input.saturated   已经想透、不要再嚼的主题（短标签，不含正文）
 * @param {boolean} input.openQuestion 手上是否有没解决的问题
 * @param {string} input.seed          可选种子（例如会话 id），让不同会话走神方向不同
 */
export function plan(input = {}) {
  const o = input && typeof input === 'object' ? input : {};
  const at = Number(o.at) || Date.now();
  const idleMs = Math.max(0, Number(o.idleMs) || 0);
  const lastRunAt = Number(o.lastRunAt) || 0;
  const runsToday = Math.max(0, Number(o.runsToday) || 0);
  const saturated = (Array.isArray(o.saturated) ? o.saturated : []).map((x) => String(x)).slice(0, 20);

  if (idleMs < POLICY.IDLE_AFTER_MS) {
    return freeze({ ok: true, due: false, why: 'not-idle', waitMs: POLICY.IDLE_AFTER_MS - idleMs });
  }
  if (lastRunAt && at - lastRunAt < POLICY.MIN_GAP_MS) {
    return freeze({ ok: true, due: false, why: 'too-soon', waitMs: POLICY.MIN_GAP_MS - (at - lastRunAt) });
  }
  if (runsToday >= POLICY.MAX_PER_DAY) {
    return freeze({ ok: true, due: false, why: 'daily-cap', waitMs: null });
  }

  /* 引擎选择：有未解决的问题就先孵育；否则按 时间片主题 的哈希轮换。
     不用随机数 —— 同一时刻同一会话每次都选同一个引擎，可复现、可单测。 */
  const lastEngine = String(o.lastEngine || '');
  const phase = Math.floor(at / (30 * MIN));       // 半小时一片，避免每次轮询都换
  const base = o.openQuestion === true ? ENGINE.incubation : ENGINES[hash32(String(o.seed || '') + ':' + phase) % ENGINES.length];
  let engine = base;
  if (POLICY.NO_REPEAT && engine === lastEngine) {
    const i = ENGINES.indexOf(engine);
    engine = ENGINES[(i + 1 + (hash32(phase) % (ENGINES.length - 1))) % ENGINES.length];
    if (engine === lastEngine) engine = ENGINES[(i + 1) % ENGINES.length];
  }

  return freeze({
    ok: true,
    due: true,
    engine,
    prompt: PROMPT[engine],
    /* 继承上一次：走神必须接着上次的线索，否则每次都从零开始，不像一个连续的心智。 */
    inherited: lastEngine ? '接着上次的「' + lastEngine + '」继续，不重新起头' : '',
    /* 已经想透的主题交给调用方在生成时避开；这里只做声明，不判断内容。 */
    avoid: freeze(saturated.slice(0, 12)),
    why: o.openQuestion === true ? 'open-question' : 'idle',
    /* 明确：走神产出的是**内部念头**，不是给用户的通知；要不要说、说什么由策略层再判一次。 */
    isNotification: false, modelCalls: 0, writes: 0,
  });
}

/** 今天的走神配额是否还够（宿主自己存时间戳，本模块不持有状态）。 */
export function quotaLeft(runsToday) {
  return Math.max(0, POLICY.MAX_PER_DAY - Math.max(0, Number(runsToday) || 0));
}

export default { plan, quotaLeft, ENGINE, PROMPT, POLICY };
