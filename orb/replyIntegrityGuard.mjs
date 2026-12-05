/* 回复完整性终检（layered output boundary 的「落地前」一层）
 *
 * 为什么需要这一层（2026-11-22，用户两张截图）：
 *   ① 模型把 system 内部段当正文复述 —— 「用户没有输入新的对话内容……现在是
 *      「运行时信号」触发轮次……1. **人格** 温柔守护者 2. **心境** 轻推（lift）
 *      3. **此刻的开口理由**……」。这些是拼给模型的内部信号，不是台词。
 *      软 prompt（"不要复述"）在 4B 级本地模型上不稳定，必须有确定性兜底。
 *   ② 模型照念话题卡的内部提示 —— 卡原文「问晚上吃什么，自嘲反正自己不会做」
 *      被逐字念成「问晚上吃什么？你该不会连饭都不会做吧」。proactiveContext 里
 *      虽写了"不许念出来"，同样只是软约束。
 *
 * 硬边界（与 confabulationGuard 同一套纪律）：
 *   1) 只拦可判定的高置信子集，其余一律放行 —— 宁可放过，不可乱改语义；
 *   2) 命中只做整条静默（mute，交给上游转成 ORB_MUTE）或固定短语降级，
 *      不生成新叙述、不静默删字；
 *   3) 零模型调用、零写盘、零外发、不记用户原文；
 *   4) 一键回滚：ORB_REPLY_INTEGRITY=0。
 *
 * 依据：业界共识（2025-2026）是「推理/内部脚手架不能当成用户内容」，做法是在
 * model adapter / transcript / channel adapter 各层分别 sanitize，而不是只靠提示词。
 * 本模块对应 ORB 的 model→面板 落地前那一层。
 */
const freeze = (v) => Object.freeze(v);

export const CODES = Object.freeze({
  INTERNAL_DISCLOSURE: 'internal-disclosure',   // 内部 system 段被当正文复述
  THINKING_DISCLOSURE: 'thinking-disclosure',   // 内部规划/措辞策略被当正文复述（2026-12-04）
  CARD_ECHO: 'card-prompt-echo',               // 话题卡内部提示被逐字念出
  UNGROUNDED_MOCKERY: 'ungrounded-mockery',    // 无依据贬低用户
});

export const ACTION = Object.freeze({ MUTE: 'mute', DOWNGRADE: 'downgrade', PASS: 'pass' });

/* 固定降级短语：常量，不含模型生成内容、不含用户文本。 */
const NEUTRAL = Object.freeze({
  [CODES.UNGROUNDED_MOCKERY]: '这话我说得没根据。',
});

/* 内部段复述的强特征：这些措辞只出现在拼给模型的 system 段里，
   正常陪伴回复不会用「根据系统指令 / 运行时信号触发轮次 / **人格**」这种元叙述。
   单条命中即静默 —— 误伤面积极小，正常说话不会这样组织句子。 */
const INTERNAL_PATTERNS = Object.freeze([
  /运行时信号/,
  /用户没有输入(?:新的)?(?:对话)?内容|没有发起新的请求|用户没有输入/,
  /根据系统指令|按照系统指令|系统指令要求|根据系统提示/,
  /触发轮次|这一轮(?:次)?触发/,
  /\*\*人格\*\*|\*\*心境\*\*|\*\*此刻的开口理由\*\*/,
  /此刻的开口理由/,
  /决定是否主动开口|决定要不要主动开口|该不该主动开口/,
  /本句(?:是|为)内部信号|内部信号[，,]不要复述/,
  /回顾当前状态/,
  /自嘲(?:反正|自己)/,          // 话题卡指令动词被当台词念
]);

/* 2026-12-04 新漏判：模型把「内部素材状态 + 人格规则 + 授权状态 + 风格策略」
   整段复述成看似回答的规划文本（截图：用户只是打招呼……语气要短促……句尾用
   「呀/啦/哦/嘛」，感叹号约四成……）。它没有上面任何旧关键词，却百分之百是
   拼给模型的内部脚手架，不是台词。

   判据刻意用「类别组共现」而不是单个词：正常回复偶尔提到其中一类（例如用户
   直接问「你有什么权限」，答「没拿到写授权」）不算；同时出现 ≥2 类才静默。
   另设一条强特征 —— 内部段方括号标签，正常说话不会输出，单条即静默。 */
const PLANNING_GROUPS = Object.freeze([
  /* 授权状态段：[授权状态 · 内部] 的复述 */
  /授权状态(?:[·・]?\s*内部|里|中|列出)|列出的能力(?:都)?是(?:写|可执行)|未获得任何写授权/,
  /* 素材/记忆状态段：[自我 · 内部] 的复述 */
  /(?:没有|无可|缺乏)(?:可引用的|积累到可引用的)|没有刚才的对话历史|(?:不能|不可|不许)编造/,
  /* 人格设定段 */
  /人格(?:要求|设定)|按人格默认设定行事|人格(?:与|和)心境/,
  /* 风格/措辞策略段：这些数字和用字比例只存在于系统提示里 */
  /语气要|句尾用|感叹号(?:约|占|比例)|(?:可以|建议)加一个(?:颜文字|表情)/,
  /* 内部硬规则复述 */
  /必须确保不违反|确保不违反|不要为了显得活跃|用户没问(?:时间|天气|日期)/,
  /* 分析用户意图的自述 —— 陪伴回复自称「用户」本身就是元叙述 */
  /用户(?:只是|仅仅|刚刚|刚)?(?:发来|说|问|打招呼)|分析用户(?:意图|情绪|话)/,
  /* 回复策略自述 */
  /开放式(?:的)?回应|让对方决定下一步|先接住[^\n]{0,10}再回|在回复里(?:稍微)?提一下/,
]);
const STRONG_PLANNING = /\[(?:授权状态|自我)\s*[·・]\s*内部\]/;

/* 无依据贬低用户：只拦「你该不会连 X 都不会 / 你连 X 都做不好」这种
   对用户能力的凭空假设。傲娇人格合法的「笨蛋，别插手，我自己来」不含此结构，
   不会被误伤。命中只降级命中的那一句，不动整段。 */
const MOCKERY_RE = /(?:你(?:该不会|不会|难道)(?:连)?[^。！？\n]{0,12}(?:都)?不会(?:做|用|弄|搞|办|煮|炒|烧|吃)|你连[^。！？\n]{0,10}都(?:不会|做不好|不行))/g;

const normalize = (s) => String(s == null ? '' : s)
  .replace(/[\s，。！？、；：,.!?;:'"“”‘’（）()《》<>「」]/g, '');

/** 话题卡原文被逐字照念：把卡原文切成片段，输出里近乎逐字包含 ≥2 个片段才算。
 *  正常改写（「今天起来走动了没？」）只会保留一个意思，不会把卡里的两个内部动作
 *  （「问……」「说……/自嘲……」）都念出来，因此不会误伤。 */
function cardEcho(cardFact, text) {
  const fact = String(cardFact == null ? '' : cardFact);
  if (!fact.trim()) return false;
  const out = normalize(text);
  let hits = 0;
  for (const seg of fact.split(/[，,；;]/)) {
    const key = normalize(seg);
    if (key.length >= 4 && out.includes(key)) hits += 1;
  }
  return hits >= 2;
}

/**
 * 纯函数终检。
 * @param {string} raw 模型回复原文（已经过 stripFetchTags）
 * @param {{proactive?:boolean, cardFact?:string}} opts 由宿主构造，不接受 HTTP body
 */
export function inspectReplyIntegrity(raw, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const original = String(raw == null ? '' : raw);
  const hits = [];
  const add = (code, count = 1) => {
    let h = hits.find((x) => x.code === code);
    if (!h) { h = { code, count: 0 }; hits.push(h); }
    h.count += count;
  };

  /* ① 内部段复述 —— 整条静默。这是最严重的泄露，先判、短路。 */
  for (const re of INTERNAL_PATTERNS) {
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
    const m = original.match(g);
    if (m && m.length) add(CODES.INTERNAL_DISCLOSURE, m.length);
  }
  if (hits.some((h) => h.code === CODES.INTERNAL_DISCLOSURE)) {
    return freeze({ ok: true, action: ACTION.MUTE, text: original,
      changed: false, codes: freeze(hits.map((h) => h.code)), hits: freeze(hits),
      count: hits.reduce((n, h) => n + h.count, 0),
      modelCalls: 0, writes: 0, outbound: 0, generatedText: false });
  }

  /* ①b 内部规划自述 —— 整条静默。两类以上共现，或内部段方括号标签单条命中。
     与 ① 一样走 mute：不生成新叙述、不静默删字，由上游转 ORB_MUTE 不建气泡。 */
  let planHits = 0;
  for (const re of PLANNING_GROUPS) if (re.test(original)) planHits += 1;
  if (STRONG_PLANNING.test(original) || planHits >= 2) {
    add(CODES.THINKING_DISCLOSURE, Math.max(1, planHits));
    return freeze({ ok: true, action: ACTION.MUTE, text: original,
      changed: false, codes: freeze(hits.map((h) => h.code)), hits: freeze(hits),
      count: hits.reduce((n, h) => n + h.count, 0),
      modelCalls: 0, writes: 0, outbound: 0, generatedText: false });
  }

  /* ② 话题卡内部提示照念 —— 只在主动开口轮、且桥内确实有卡原文时判，整条静默。 */
  if (o.proactive === true && cardEcho(o.cardFact, original)) {
    add(CODES.CARD_ECHO, 1);
    return freeze({ ok: true, action: ACTION.MUTE, text: original,
      changed: false, codes: freeze(hits.map((h) => h.code)), hits: freeze(hits),
      count: 1, modelCalls: 0, writes: 0, outbound: 0, generatedText: false });
  }

  /* ③ 无依据贬低 —— 固定短语降级命中句，不静默整条。 */
  let text = original;
  const mock = text.match(MOCKERY_RE);
  if (mock && mock.length) {
    add(CODES.UNGROUNDED_MOCKERY, mock.length);
    text = text.replace(MOCKERY_RE, NEUTRAL[CODES.UNGROUNDED_MOCKERY]);
  }

  return freeze({ ok: true, action: hits.length ? ACTION.DOWNGRADE : ACTION.PASS, text,
    changed: text !== original, codes: freeze(hits.map((h) => h.code)), hits: freeze(hits),
    count: hits.reduce((n, h) => n + h.count, 0),
    modelCalls: 0, writes: 0, outbound: 0, generatedText: false,
    scope: 'deterministic-high-confidence' });
}

/** 桥进程内累计统计，只读快照；不落盘。 */
export function createReplyIntegrityGuard() {
  const byCode = Object.create(null);
  let inspected = 0, muted = 0, downgraded = 0;
  function check(raw, opts) {
    const r = inspectReplyIntegrity(raw, opts);
    inspected += 1;
    if (r.action === ACTION.MUTE) muted += 1;
    if (r.action === ACTION.DOWNGRADE) downgraded += 1;
    for (const h of r.hits) byCode[h.code] = (byCode[h.code] || 0) + h.count;
    return r;
  }
  function snapshot() {
    return freeze({ ok: true, inspected, muted, downgraded,
      byCode: freeze({ ...byCode }), scope: 'deterministic-high-confidence',
      modelCalls: 0, writes: 0, outbound: 0, persistent: false });
  }
  return freeze({ check, snapshot, inspect: inspectReplyIntegrity, CODES, ACTION });
}

export default { inspectReplyIntegrity, createReplyIntegrityGuard, CODES, ACTION };
