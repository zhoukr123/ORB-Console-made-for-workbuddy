/* 确定性「八股骨架」终检（de-slop gate）
 *
 * 为什么需要这一层：
 *   confabulationGuard 管「别编造」，textGate 管「别被注入」，但没人管「说得像不像人」。
 *   模型同时被「不撒谎 / 不越界 / 不注水 / 不碎片化」四条压着，会退化成客服腔：
 *   开头「总的来说」，中间「首先／其次／最后」，结尾「希望对你有帮助」。
 *   这些话没有一个字是假的，但也没有一个字是活人会说的。
 *   提示词能纠正大半，但提示词是**请求自觉**；真正落地要靠一道可验证的确定性门禁。
 *
 * ⚠️ 第二轮修正（重要，别改回去）：
 *   第一版把这层写成了「见一个删一个」。用 10 万条 B 站评论实测后发现方向错了一半 ——
 *   「首先/其次/综上」这类起头的**真人密度是 0.5/千字，是十个高频句式里最高的**。
 *   真人本来就说这些话。真正的问题不是「有」，而是「饱和」：
 *   AI 的密度是人类的 5~37 倍（「最…的是」37 倍、「先…再…」41 倍、破折号 16 倍）。
 *   所以正确做法是**压到真人密度**，不是禁掉。禁词表禁不住念头，禁了「不是…而是」，
 *   它换张皮就回来；把密度压下去，它自己就稀疏了。
 *
 *   于是本模块分成两类规则：
 *     A) **AI 独有、真人几乎不说** —— 客服套话、空转前缀、宏大开头、自我指称出戏。
 *        真人语料里这些密度≈0，无条件删是对的。
 *     B) **真人爱说、AI 说爆了** —— 总结腔起头、三连骨架。
 *        按 `quotaFor()` 算出的配额放行，只有超出配额才动手删，且**从尾部删**（保住开头）。
 *     C) **句式密度诊断，只报不改** —— 「不是X而是Y」「最…的是」「先…再…」等。
 *        改这些必然要动语义，违反下面的第 1 条硬边界，所以只计数、只打点，一个字都不碰。
 *
 * 硬边界（与 confabulationGuard 同源，但方向相反 —— 它管「删掉假的」，这里管「删掉空的」）：
 *   1) **只删骨架，不删内容**。命中的只有连接词、客服收尾、空转前缀；
 *      承载信息的句子一个字都不动。
 *   2) **绝不因长度动手**。不截断、不摘要、不合并句子、不改写语义。
 *      结果比原文短，是因为套话本身没有信息量，不是因为有字数上限。
 *      本模块**没有**任何长度上限参数，也不接受这类参数。
 *   3) **绝不碰表情**。颜文字 / emoji / 波浪号 / 语气词 / 叠字全部豁免 ——
 *      那是语气的一部分，是人味的来源，不是噪音。所有规则里都没有匹配它们的字符类，
 *      标点清理也只动中文句号逗号的重复，不碰任何非标点字符。
 *   4) 零模型调用、零写盘、零外发、不读用户原文以外的任何东西。
 *   5) 只记命中类型与次数，不记正文。
 *   6) 删空了就回退原文 —— 宁可留一句套话，也不能把消息弄没。
 *
 * 性能契约（这条决定了它能不能挂在对话主链上）：
 *   纯同步正则，零 IO、零 await、零模型调用。挂在 `done` 帧之后的原地替换里，
 *   不参与逐 token 的过程，因此**不影响首字延迟**。十来个正则跑一遍千字文本是微秒级。
 *   别在这里加任何需要联网、读文件、调模型的东西 —— 那会把零成本变成每次对话都付费。
 */
const freeze = (v) => Object.freeze(v);

/* 超长保护：只用于「放弃检查」，**不是**内容上限。
   超过它就原样返回，一个字都不改 —— 宁可漏检，也绝不截断用户的回答。 */
export const SKIP_OVER_CHARS = 100000;

/* 配额保底门槛：低于这个长度，B 类句式一次都不许出现。
   理由：短回复里出现「总的来说」几乎必然是摘要腔，真人说一句短话不会先做总结陈词。
   超过这个长度才按密度给配额 —— 200 字给 1 次，之后按密度线性放大。 */
export const SOFT_MIN_CHARS = 200;

export const CODES = Object.freeze({
  SERVICE_CLOSER: 'service-closer',
  SUMMARY_OPENER: 'summary-opener',
  EMPTY_OPENER: 'empty-opener',
  GRAND_OPENER: 'grand-opener',
  SELF_LABEL: 'self-label',
  TRIAD_SCAFFOLD: 'triad-scaffold',
});

/* ------------------------------------------------------------------ *
 * A 类：AI 独有，真人几乎不说 → 无条件删
 * ------------------------------------------------------------------ */

/* 客服套话：整句删。这些句子只有服务姿态，不携带任何信息。 */
const SERVICE_CLOSERS = Object.freeze([
  '希望对你有帮助',
  '希望这些能帮到你',
  '希望以上内容对你有帮助',
  '希望这个回答对你有帮助',
  '希望这些对你有帮助',
  '如果你还有其他问题',
  '如果你有任何问题',
  '如果你还有问题',
  '还有其他问题随时',
  '还有什么可以帮你的',
  '还有什么能帮到你的',
  '很高兴为你解答',
  '很高兴能帮到你',
  '我很乐意帮助你',
  '随时为你服务',
  '随时告诉我',
]);

/* 空转前缀：说了等于没说，删掉不影响任何信息。
   ⚠️ 刻意不含「总之」「简而言之」「一句话」「说到底」—— 那些是真人嘴里的正常口语。 */
const EMPTY_OPENERS = Object.freeze([
  '值得注意的是',
  '需要指出的是',
  '需要说明的是',
  '值得一提的是',
  '不得不说',
  '客观来讲',
  '客观地说',
  '应该说',
]);

/* 宏大开头：一句话什么都没说就先铺一个时代背景。整句删。 */
const GRAND_OPENERS = Object.freeze([
  '在当今这个',
  '在这个信息爆炸的时代',
  '随着人工智能的',
  '随着技术的不断',
  '随着科技的不断',
  '在数字化时代',
  '在信息化时代',
]);

/* 自我指称出戏：只删**句首**那个限定从句，绝不删「我是 AI」这类如实回答。 */
const SELF_LABELS = Object.freeze([
  '作为一个 AI',
  '作为一个AI',
  '作为人工智能',
  '作为 AI 助手',
  '作为AI助手',
  '作为一个语言模型',
  '作为一个大语言模型',
  '作为一个大模型',
]);

/* ------------------------------------------------------------------ *
 * B 类：真人爱说、AI 说爆了 → 按配额删
 * ------------------------------------------------------------------ */

/* 总结腔起头：只删前缀，不动后面的实质内容。
   长词在前 —— 正则交替按从左到右优先，「综上所述」不会被「综上」切走。
   尾随分隔符一起吃掉，避免留下孤零零的逗号。 */
const SUMMARY_RE = /(总的来说|综上所述|总而言之|综上)[，,、：:\s\u3000]?/g;

/* 三连骨架：三个同时出现才算八股。只删连接词本身，内容一个字不动。 */
const TRIAD_MARKS = Object.freeze(['首先', '其次', '最后']);

/* ------------------------------------------------------------------ *
 * C 类：AI 高频句式 → 只诊断，不改
 * ------------------------------------------------------------------ */

/* 密度基准：来自 10 万条 B 站评论（其中 3000 条 ≥150 字的长评论，96 万字）的公开实测。
   单位是「每千字出现次数」。human 是真人密度，ai 是同一批句式在 AI 评论里的密度
   （只有六项有公开实测值，其余为 null —— 未知就标未知，不编造）。
   ⚠️ 口径差异要说清：那份语料是短评，本模块面对的常见文本是解释性对话，
      「先…再…」「越…越」在解释性回答里天然更多。所以这组数字只当**量级参考**，
      用来判断「是不是饱和到 AI 那个程度」，不是精确对表。配额与阈值都按宁松勿严取。 */
export const HUMAN_PER1K = freeze({
  'roadmap': 0.5,
  'de-copula': 0.37,
  'triple': 0.23,
  'emdash': 0.22,
  'really': 0.17,
  'yue': 0.16,
  'not-but': 0.06,
  'most-de': 0.05,
  'first-then': 0.01,
  'notonly': 0.01,
});

/* 句式的 AI 侧实测密度。null = 没有公开数据，判据退回「真人 × 默认倍数」。
   ⚠️ 这里最关键的一条是 yue（越…越）：真人 0.16、AI 0.22，只有 1.4 倍 ——
      它根本不是 AI 指纹。给它和「最…的是」（37 倍）用同一个阈值，就是拿尺子量两种东西。 */
export const AI_PER1K = freeze({
  'not-but': 0.57,
  'most-de': 1.86,
  'first-then': 0.41,
  'triple': 2.55,
  'emdash': 3.43,
  'yue': 0.22,
  'de-copula': null,
  'really': null,
  'notonly': null,
  'roadmap': null,
});

/* ai 未知时的兜底倍数。取 5 是这批句式倍数的中位估计，不是拍的。 */
const DEFAULT_AI_RATIO = 5;

/* 句式表。tier=strict 的只允许出现在长文里；soft 的每几百字允许一个。
   正则与 id 均对齐上游 dsh-fish-tone 的 lib/structures.js，方便直接对照实测数据。 */
export const FRAMES = freeze([
  { id: 'not-but', label: '不是X而是Y', tier: 'strict', per1k: 0.06,
    re: /不是[^。！？]{1,24}(?:，\s*(?:这|那|它|就)?是|而是)/g },
  { id: 'most-de', label: '最…的是', tier: 'strict', per1k: 0.05,
    re: /最[^，。]{1,8}的是/g },
  { id: 'first-then', label: '先…再…', tier: 'strict', per1k: 0.01,
    re: /先[^，。]{1,10}再/g },
  { id: 'notonly', label: '不仅…更', tier: 'strict', per1k: 0.01,
    re: /不仅[^，。]{1,12}(?:更|还)/g },
  { id: 'de-copula', label: 'X的是Y', tier: 'soft', per1k: 0.37,
    re: /[^的，。！？]{1,8}的是[^，。]/g },
  { id: 'triple', label: '三段并列', tier: 'soft', per1k: 0.23,
    re: /[^，。、]{2,8}、[^，。、]{2,8}、[^，。、]{2,8}/g },
  { id: 'emdash', label: '破折号', tier: 'soft', per1k: 0.22, re: /——+|—/g },
  { id: 'yue', label: '越…越', tier: 'soft', per1k: 0.16, re: /越[^，。]{1,8}越/g },
  { id: 'really', label: '真正/本质上', tier: 'soft', per1k: 0.17,
    re: /(?:真正|本质上|归根结底)/g },
  { id: 'roadmap', label: '首先/其次/综上', tier: 'soft', per1k: 0.5,
    re: /(?:首先|其次|综上所述|总而言之)/g },
].map((f) => freeze({
  ...f,
  ai: AI_PER1K[f.id],
  /* 「到 AI 那个程度了」的判据：有实测就用 AI 密度，没有就退回真人 × 5。 */
  aiDensity: AI_PER1K[f.id] ?? f.per1k * DEFAULT_AI_RATIO,
})));

/* 文体基线：句式总数 / 千字。真人写长了反而更省，因为长文自己有结构。 */
export const REGISTERS = freeze({
  chat: { label: '闲聊', per1k: 0.8 },
  note: { label: '随手记', per1k: 1.3 },
  explain: { label: '解释', per1k: 2.0 },
  argue: { label: '论证', per1k: 2.4 },
  steps: { label: '步骤', per1k: 2.6 },
});

/* 绝对次数下限：单一句式至少出现 2 次才谈得上「饱和」。
   为什么必须有这条：密度是「每千字次数」，小样本折算出来必然爆表 ——
   200 字里一个破折号就是 22 倍。只看倍数，每条短回复都会被判超标，统计全是噪声。
   加了下限，判断的是「同一个句式反复用了」，那才是 AI 的指纹。 */
export const MIN_DENSITY_HITS = 2;

/**
 * 按真人密度算「这段文本里允许出现几次」。
 * @param {number} chars 文本长度
 * @param {number} per1k 真人密度（每千字次数）
 * @param {'soft'|'strict'} [mode] soft 为线上默认；strict 只给诊断/测试用
 * @returns {number} 允许次数（整数，>= 0）
 */
export function quotaFor(chars, per1k, mode) {
  const n = Number(chars) || 0;
  const d = Number(per1k) || 0;
  const expect = (d * n) / 1000;
  if (mode === 'strict') return Math.floor(expect);
  /* 密度为 0 的句式没有「配额」这回事 —— 保底 1 次只对真实存在的句式成立。 */
  if (d <= 0) return 0;
  /* soft：短文本零容忍；够长了按密度 ×2 给额度。
     ×2 的余量是刻意的（与上游 budget() 同口径）——
     误删一句真人话，比漏掉一句套话更伤；压得太均匀，本身也是机器味。 */
  if (n < SOFT_MIN_CHARS) return 0;
  return Math.max(1, Math.round(expect * 2));
}

const SENTENCE_BOUNDARY = /[。！？!?…\n]/;

/* 从 idx 开始，吃到本句结束符（含）。返回结束位置（不含则到文本末尾）。 */
function sentenceEndAt(s, idx) {
  for (let i = idx; i < s.length; i += 1) {
    if (SENTENCE_BOUNDARY.test(s[i])) return i + 1;
  }
  return s.length;
}

/* 判断 idx 是否在句首（文本开头，或前面只有空白 / 句界）。 */
function atSentenceStart(s, idx) {
  let i = idx - 1;
  while (i >= 0 && (s[i] === ' ' || s[i] === '\t' || s[i] === '\u3000')) i -= 1;
  if (i < 0) return true;
  return SENTENCE_BOUNDARY.test(s[i]);
}

/* 删掉 [from, to) 区间；返回新文本。绝不因长度做任何额外处理。 */
function cut(s, from, to) {
  return s.slice(0, from) + s.slice(to);
}

/* 删除整句（短语命中 → 吃到句末）。返回 { text, removed } 。 */
function dropSentenceContaining(s, phrase) {
  const i = s.indexOf(phrase);
  if (i < 0) return null;
  const end = sentenceEndAt(s, i);
  /* 句首若是空白，一并吃掉，避免留下缩进。 */
  let start = i;
  while (start > 0 && (s[start - 1] === ' ' || s[start - 1] === '\u3000')) start -= 1;
  return { text: cut(s, start, end), removed: end - start };
}

/* 删除句首前缀（含紧跟的逗号 / 冒号 / 空格）。 */
function dropOpenerAt(s, phrase) {
  let from = 0;
  let found = -1;
  while (from <= s.length) {
    const i = s.indexOf(phrase, from);
    if (i < 0) break;
    if (atSentenceStart(s, i)) { found = i; break; }
    from = i + 1;
  }
  if (found < 0) return null;
  let end = found + phrase.length;
  while (end < s.length && /[，,、：:\s\u3000]/.test(s[end])) end += 1;
  return { text: cut(s, found, end), removed: end - found };
}

/* B 类专用：按配额删「句首命中」，从尾部删。
   从尾部删的理由：结尾的总结陈词最难忍（话都说完了又给你套一句），
   开头的「总的来说」在配额内就留着 —— 真人真的会这么说。 */
function pruneOpenersByQuota(s, re, quota) {
  const spots = [];
  re.lastIndex = 0;
  let m = re.exec(s);
  while (m !== null) {
    if (m[0].length > 0 && atSentenceStart(s, m.index)) {
      spots.push({ from: m.index, to: m.index + m[0].length });
    }
    if (re.lastIndex <= m.index) re.lastIndex = m.index + 1;
    m = re.exec(s);
  }
  const over = spots.length - quota;
  if (over <= 0) return { text: s, removed: 0, hits: 0 };
  let text = s;
  /* 倒序删除，下标不会因前一次删除而漂移。 */
  for (let i = spots.length - 1; i >= spots.length - over; i -= 1) {
    text = cut(text, spots[i].from, spots[i].to);
  }
  return { text, removed: over, hits: over };
}

/* 三件齐全的组数 = 三个连接词各自出现次数的最小值。 */
function triadGroups(s) {
  let min = Infinity;
  for (const m of TRIAD_MARKS) {
    const n = (s.match(new RegExp(m, 'g')) || []).length;
    if (n < min) min = n;
  }
  return Number.isFinite(min) ? min : 0;
}

/* 删掉所有三连连接词。只动这三个词 + 紧跟的逗号，内容零改动。 */
function stripTriad(s) {
  let text = s;
  for (const m of TRIAD_MARKS) {
    text = text.replace(new RegExp(m + '[，,、]?', 'g'), '');
  }
  return text;
}

/* 标点清理：只处理因整句删除留下的重复句号 / 空行。
   ⚠️ 只动中文句号与换行，绝不触碰颜文字、emoji、波浪号、语气词。 */
function tidy(s) {
  let t = s;
  t = t.replace(/。\s*。/g, '。');
  t = t.replace(/[，,]\s*[，,]/g, '，');
  t = t.replace(/\n{3,}/g, '\n\n');
  t = t.replace(/^[\s\u3000]+/, '');
  t = t.trim();
  /* 收尾只剩一个孤零零的标点：去掉，但保留 ! ? ~ … 这些有语气的。 */
  t = t.replace(/^[。，、：:]\s*/, '');
  return t;
}

/* ------------------------------------------------------------------ *
 * 密度诊断：只报不改
 * ------------------------------------------------------------------ */

/**
 * 统计一组 AI 高频句式的密度，与真人基准对比。**不改任何文本。**
 * 单独导出，方便宿主只诊断不干预（比如灰度期先看数据再决定开不开删）。
 * @param {string} raw
 */
/* 微标记：一个词换一种关系，或留一块白。不加信息，只加「有人在听」。
   数字是 10 万条评论量的（每千字）。三组 AI 的缺陷方向**不一样**：
     relate（也 / 还）—— 数量差不多（3.40 vs 2.87），差别在**位置**；
     hedge（好像 / 应该 / 感觉 / 可能）—— AI 明显欠用，5 倍、3 倍 —— 它不猜；
     intensify（根本 / 简直 / 特别 / 贼）—— AI 欠用一个量级 —— 它不夸张。
   「人一激动就往下加词，AI 从头到尾都是同一个音量。」
   这一组是「删」解决不了的 —— 删不出语气，只能靠提示词让它自己说。 */
export const MARKS = freeze([
  { ch: '也', kind: 'relate', human: 3.4, ai: 2.87 },
  { ch: '还', kind: 'relate', human: 3.37, ai: 3.22 },
  { ch: '反正', kind: 'relate', human: 0.06, ai: 0.02 },
  { ch: '好像', kind: 'hedge', human: 0.25, ai: 0.09 },
  { ch: '应该', kind: 'hedge', human: 0.41, ai: 0.08 },
  { ch: '感觉', kind: 'hedge', human: 0.7, ai: 0.24 },
  { ch: '可能', kind: 'hedge', human: 0.53, ai: 0.17 },
  { ch: '估计', kind: 'hedge', human: 0.07, ai: 0.03 },
  { ch: '根本', kind: 'intensify', human: 0.15, ai: 0.03 },
  { ch: '全都', kind: 'intensify', human: 0.04, ai: 0.0 },
  { ch: '简直', kind: 'intensify', human: 0.07, ai: 0.01 },
  { ch: '特别', kind: 'intensify', human: 0.17, ai: 0.02 },
  { ch: '贼', kind: 'intensify', human: 0.07, ai: 0.0 },
  { ch: '巨', kind: 'intensify', human: 0.09, ai: 0.0 },
  { ch: '竟然', kind: 'intensify', human: 0.07, ai: 0.01 },
  { ch: '到底', kind: 'intensify', human: 0.14, ai: 0.02 },
  { ch: '明明', kind: 'intensify', human: 0.08, ai: 0.02 },
]);

/** 真人这三组的基准线（每千字）。低于留白线 = 句句在下断言。 */
export const MARK_LINES = freeze({ relate: 6.8, hedge: 2.0, intensify: 0.9 });

/* 词表只有十几个单字/双字，正则预编译一次就够 —— 别每段话重建十七个 RegExp。 */
const MARK_RE = MARKS.map((m) => ({ ...m, re: new RegExp(m.ch, 'g') }));

/** 每千字微标记密度。关系类、留白类、加强类分开算。只报，绝不加字。 */
export function markDensity(raw) {
  const src = String(raw == null ? '' : raw);
  const chars = Math.max(1, src.length);
  let relate = 0;
  let hedge = 0;
  let intensify = 0;
  for (const m of MARK_RE) {
    const n = (src.match(m.re) || []).length;
    if (!n) continue;
    if (m.kind === 'relate') relate += n;
    else if (m.kind === 'intensify') intensify += n;
    else hedge += n;
  }
  const r = (n) => +((n / chars) * 1000).toFixed(2);
  const relateP = r(relate);
  const hedgeP = r(hedge);
  const intensifyP = r(intensify);
  return freeze({
    chars,
    relate: relateP,
    hedge: hedgeP,
    intensify: intensifyP,
    lines: MARK_LINES,
    /* 留白和加强欠用 —— 这两条是「删」补不回来的，交给提示词层。 */
    thin: freeze([
      ...(hedgeP < MARK_LINES.hedge * 0.5 ? ['hedge'] : []),
      ...(intensifyP < MARK_LINES.intensify * 0.5 ? ['intensify'] : []),
    ]),
    changingText: false,
  });
}

/**
 * 猜这段是什么文体。规则很土，但每条都能说清为什么。
 * 文体决定基线 —— 闲聊里出现一个框架就刺眼，步骤说明里「先…再…」是真干活。
 */
export function registerOf(raw) {
  const s = String(raw == null ? '' : raw);
  const n = s.length;
  const count = (re) => (s.match(re) || []).length;

  const casual = count(/哈哈|笑死|草|emmm|嗯嗯|诶|啊这|233|awsl|好耶/g)
    + count(/\p{Extended_Pictographic}/gu) + count(/[（(][^)）]{0,6}[)）]/g);
  const steps = count(/然后|接着|第一步|第二步|之后|再是|最后|先是/g);
  const argue = count(/但是|可是|其实|问题是|然而|不过|反而|恰恰|我觉得|我认为|说句|不是这样/g);
  const explain = count(/因为|所以|也就是说|相当于|意思是|本质上|原因|意味着|换句话说/g);

  if (casual >= 2) return 'chat';
  if (steps >= 3) return 'steps';
  if (n < 40) return 'chat';
  if (argue >= 2) return 'argue';
  if (explain >= 2) return 'explain';
  if (n < 150) return 'note';
  return 'explain';
}

/**
 * 收集所有命中，带位置，**不去重**。十个正则只跑这一遍 ——
 * 计数和扎堆都从这份结果里看，别再各自 match 一次（那是把成本翻倍）。
 * @returns {{id: string, label: string, tier: string, at: number, span: string}[]}
 */
function frameSpans(raw) {
  const src = String(raw == null ? '' : raw);
  const all = [];
  for (const f of FRAMES) {
    const re = new RegExp(f.re.source, f.re.flags.includes('g') ? f.re.flags : f.re.flags + 'g');
    for (const m of src.matchAll(re)) {
      all.push({ id: f.id, label: f.label, tier: f.tier, at: m.index ?? 0, span: m[0] });
      if (!m[0]) re.lastIndex += 1;
    }
  }
  return all.sort((a, b) => a.at - b.at);
}

/**
 * 找出所有命中，带位置，**去重**。同一截字不要被两个句式各算一次
 * （「最值得的是」同时像「最…的是」和「X的是Y」）—— 留更具体的那个：strict 优先，其次 span 更长。
 * @returns {{id: string, label: string, tier: string, at: number, span: string}[]}
 */
export function frameHits(raw) {
  const all = frameSpans(raw);
  const rank = (h) => (h.tier === 'strict' ? 2 : 1) * 100 + h.span.length;
  const kept = [];
  for (const h of all) {
    const end = h.at + h.span.length;
    const dup = kept.find((k) => h.at < k.at + k.span.length && k.at < end);
    if (!dup) { kept.push(h); continue; }
    if (rank(h) > rank(dup)) kept[kept.indexOf(dup)] = h;
  }
  return kept.sort((a, b) => a.at - b.at);
}

/**
 * 滑窗扎堆：最多几个命中、最多种句式。
 * ⚠️ 这是配额看不见的维度 —— 真人会重复自己的习惯（同种来两次），
 *    AI 会轮换工具箱（一段里三种各一次）。所以**不同种**扎堆才是指纹：
 *    同一个 100 字窗口里出现 ≥2 种不同句式 —— 真人长篇 5.6%，AI 19.6%（3.5 倍）。
 */
export function cluster(hs, width = 100) {
  let maxHits = 0;
  let maxDistinct = 0;
  let at = -1;
  for (let i = 0; i < hs.length; i += 1) {
    const a = hs[i].at;
    const win = hs.filter((h) => h.at >= a && h.at < a + width);
    if (win.length > maxHits) { maxHits = win.length; at = a; }
    const d = new Set(win.map((h) => h.id)).size;
    if (d > maxDistinct) { maxDistinct = d; at = a; }
  }
  return freeze({ width, maxHits, maxDistinct, at });
}

/* 判档文案。阈值对着语料校准过：10 万条真人评论里判成 heavy/template 的 0.4%，2180 条 AI 评论里 16.3%。 */
export const BANDS = freeze({
  clean: { label: '像人', tone: '密度和扎堆程度都在真人范围里。' },
  slight: { label: '略重', tone: '稍微多了一点，还不刺眼。' },
  heavy: { label: '重', tone: '已经能看出来了，读的人会觉得这人在端着。' },
  template: { label: '模板腔', tone: '这段不是写出来的，是套出来的。' },
});

/**
 * 统计一组 AI 高频句式的密度、扎堆、文体、微标记，与真人基准对比。**不改任何文本。**
 * 单独导出，方便宿主只诊断不干预（比如灰度期先看数据再决定开不开删）。
 * @param {string} raw
 */
export function density(raw) {
  const text = String(raw == null ? '' : raw);
  const chars = text.length;
  const counts = Object.create(null);
  const per1k = Object.create(null);
  const ratio = Object.create(null);
  const over = [];
  const warm = [];

  /* 一次 matchAll 拿全命中，计数和扎堆都从它身上看 —— 十个正则不再跑第二遍。 */
  const spans = frameSpans(text);
  for (const f of FRAMES) counts[f.id] = 0;
  for (const h of spans) counts[h.id] = (counts[h.id] || 0) + 1;

  for (const f of FRAMES) {
    const n = counts[f.id];
    const d = chars > 0 ? (n * 1000) / chars : 0;
    per1k[f.id] = Math.round(d * 100) / 100;
    ratio[f.id] = Math.round((f.per1k > 0 ? d / f.per1k : 0) * 10) / 10;
    const saturated = n >= MIN_DENSITY_HITS;
    /* 判据是「到没到 AI 那个绝对密度」，不是「几倍于真人」——
       「越…越」只有 1.4 倍，用倍数判它永远不响；用绝对值判，它才算得准。 */
    if (saturated && d >= f.aiDensity) over.push(f.id);
    else if (saturated && d >= (f.per1k + f.aiDensity) / 2) warm.push(f.id);
  }

  /* 最烫的那条：超出 AI 密度最多的那一项，且达到绝对次数下限。 */
  let hottest = null;
  let top = -Infinity;
  for (const f of FRAMES) {
    if (counts[f.id] < MIN_DENSITY_HITS) continue;
    const gap = per1k[f.id] - f.aiDensity;
    if (gap > top) { top = gap; hottest = f.id; }
  }

  const reg = registerOf(text);
  const base = REGISTERS[reg];
  const cl = cluster(spans);
  /* 短文本的比率没有统计意义（30 字里出现 1 个 = 33/千字），按 120 字起算。 */
  const denom = Math.max(chars, 120);
  const totalPer1k = +((spans.length / denom) * 1000).toFixed(1);
  const expected = +((base.per1k * denom) / 1000).toFixed(2);
  const surplus = +(spans.length - expected).toFixed(2);

  const short = chars < 150;
  let band;
  if (spans.length === 0) band = 'clean';
  else if (cl.maxDistinct >= 3) band = 'template';
  else if (cl.maxDistinct >= 2) band = 'heavy';
  else if (surplus >= 3) band = 'heavy';
  else if (short && spans.length >= 2) band = 'heavy';
  else if (surplus >= 1.5) band = 'slight';
  else if (short && spans.length >= 1) band = 'slight';
  else band = 'clean';

  return freeze({
    chars,
    counts: freeze(counts),
    per1k: freeze(per1k),
    ratio: freeze(ratio),
    over: freeze(over),
    warm: freeze(warm),
    hottest,
    minHits: MIN_DENSITY_HITS,
    humanPer1k: HUMAN_PER1K,
    aiPer1k: AI_PER1K,
    /* 总量维度：跟**文体基线**比，不是跟单个句式比。 */
    register: reg,
    registerLabel: base.label,
    baseline: base.per1k,
    totalHits: spans.length,
    totalPer1k,
    expected,
    surplus,
    cluster: cl,
    band,
    bandLabel: BANDS[band].label,
    marks: markDensity(text),
    changingText: false,
    scope: 'density-report-only',
    /* 这层看不见什么 —— 写下来，免得后来者以为它管全部。 */
    blind: '只认句式。换个说法把同一句再说一遍、每段都收个小结论、语气齐得不像人 —— 这些它看不见。',
  });
}

/**
 * 纯函数检查。只接受一个参数 —— 物理上无法传入任何长度/选项。
 * @param {string} raw 模型回复文本
 */
export function inspectVoice(raw) {
  const original = String(raw == null ? '' : raw);
  /* 超长只跳过检查，绝不截断。 */
  if (original.length > SKIP_OVER_CHARS) {
    return freeze({
      ok: true, status: 'skipped', text: original, changed: false,
      hits: freeze([]), codes: freeze([]), count: 0,
      removedChars: 0, lengthCapped: false, truncated: false,
      modelCalls: 0, writes: 0, outbound: 0,
      scope: 'deterministic-skeleton',
      skipReason: 'over-char-budget',
      density: null,
    });
  }

  let text = original;
  const hits = [];
  let total = 0;

  /* 命中只记类型与次数；删除量最后统一用长度差算，避免各分支漏记（审计要准）。 */
  const record = (code, n) => {
    if (!n) return;
    hits.push(freeze({ code, count: n }));
    total += n;
  };

  /* ① 客服套话：整句删。逐条处理，每条最多删到没有为止（防重复出现）。 */
  for (const p of SERVICE_CLOSERS) {
    let n = 0;
    for (let guard = 0; guard < 8; guard += 1) {
      const r = dropSentenceContaining(text, p);
      if (!r) break;
      text = r.text; n += 1;
    }
    record(CODES.SERVICE_CLOSER, n);
  }

  /* ② 总结腔起头：B 类，按配额删。配额以**原文长度**算，不随删改滚动。 */
  const summaryQuota = quotaFor(original.length, HUMAN_PER1K['roadmap'], 'soft');
  const summary = pruneOpenersByQuota(text, SUMMARY_RE, summaryQuota);
  if (summary.hits) {
    text = summary.text;
    record(CODES.SUMMARY_OPENER, summary.hits);
  }

  /* ③ 空转前缀：A 类，无条件删。说法不同，处理同上。 */
  for (const p of EMPTY_OPENERS) {
    let n = 0;
    for (let guard = 0; guard < 4; guard += 1) {
      const r = dropOpenerAt(text, p);
      if (!r) break;
      text = r.text; n += 1;
    }
    record(CODES.EMPTY_OPENER, n);
  }

  /* ④ 宏大开头：整句删。只在句首位置才算——句中被引用不算。 */
  for (const p of GRAND_OPENERS) {
    if (!text.includes(p)) continue;
    const at = text.indexOf(p);
    if (!atSentenceStart(text, at)) continue;
    const end = sentenceEndAt(text, at);
    text = cut(text, at, end);
    record(CODES.GRAND_OPENER, 1);
  }

  /* ⑤ 自我指称：只删句首限定从句；「我是 AI」这类如实回答不在规则内。 */
  for (const p of SELF_LABELS) {
    const at = text.indexOf(p);
    if (at < 0 || !atSentenceStart(text, at)) continue;
    let end = at + p.length;
    /* 吃掉紧跟的「，我」/「, 我」，让「作为一个 AI，我觉得…」变成「我觉得…」。 */
    const tail = text.slice(end);
    const m = /^[，,、]?\s*我/.exec(tail);
    if (m) end += m[0].length - 1;   // 保留「我」
    text = cut(text, at, end);
    record(CODES.SELF_LABEL, 1);
  }

  /* ⑥ 三连骨架：B 类，按配额删。配额同样按原文长度算。 */
  const triadQuota = quotaFor(original.length, HUMAN_PER1K['roadmap'], 'soft');
  const groups = triadGroups(text);
  if (groups > triadQuota) {
    const before = text;
    text = stripTriad(text);
    if (text !== before) record(CODES.TRIAD_SCAFFOLD, groups);
  }

  text = tidy(text);

  /* 删空了就回退原文 —— 宁可留一句套话，也不能把消息弄没。 */
  if (!text) {
    return freeze({
      ok: true, status: 'clean', text: original, changed: false,
      hits: freeze([]), codes: freeze([]), count: 0,
      removedChars: 0, lengthCapped: false, truncated: false,
      modelCalls: 0, writes: 0, outbound: 0,
      scope: 'deterministic-skeleton',
      revertedEmpty: true,
      density: density(original),
    });
  }

  return freeze({
    ok: true,
    status: total ? 'simplified' : 'clean',
    text,
    changed: total > 0,
    hits: freeze(hits),
    codes: freeze(hits.map((h) => h.code)),
    count: total,
    /* 只做审计，不参与任何判断。用长度差算，含 tidy 清掉的重复标点。 */
    removedChars: Math.max(0, original.length - text.length),
    originalChars: original.length,
    finalChars: text.length,
    /* 明确声明：本模块没有、也不接受任何长度上限。 */
    lengthCapped: false,
    truncated: false,
    modelCalls: 0, writes: 0, outbound: 0,
    scope: 'deterministic-skeleton',
    /* 配额与实际用量，方便线上核对「是不是删过头了」。 */
    quota: freeze({ 'summary-opener': summaryQuota, 'triad-scaffold': triadQuota }),
    /* 诊断原始输出的句式密度 —— 用原文算，不随删改滚动，统计才诚实。 */
    density: density(original),
  });
}

/** 桥进程内累计统计，只读快照；不持久化、不落盘。 */
export function createVoiceGuard() {
  const byCode = Object.create(null);
  const byFrame = Object.create(null);
  const byFrameOver = Object.create(null);
  const byBand = Object.create(null);
  let inspected = 0;
  let simplified = 0;
  let totalHits = 0;
  let removedChars = 0;
  let densityOver = 0;
  let densityWarm = 0;
  let clusterTemplate = 0;
  let markThinHedge = 0;
  let markThinIntensify = 0;

  function check(raw) {
    const r = inspectVoice(raw);
    inspected += 1;
    if (r.changed) simplified += 1;
    totalHits += r.count;
    removedChars += r.removedChars || 0;
    for (const h of r.hits) byCode[h.code] = (byCode[h.code] || 0) + h.count;

    const d = r.density;
    if (d) {
      for (const f of FRAMES) {
        const n = d.counts[f.id] || 0;
        if (n) byFrame[f.id] = (byFrame[f.id] || 0) + n;
      }
      if (d.over.length) {
        densityOver += 1;
        for (const id of d.over) byFrameOver[id] = (byFrameOver[id] || 0) + 1;
      } else if (d.warm.length) {
        densityWarm += 1;
      }
      byBand[d.band] = (byBand[d.band] || 0) + 1;
      if (d.cluster.maxDistinct >= 3) clusterTemplate += 1;
      if (d.marks.thin.includes('hedge')) markThinHedge += 1;
      if (d.marks.thin.includes('intensify')) markThinIntensify += 1;
    }
    return r;
  }

  function snapshot() {
    return freeze({
      ok: true, inspected, simplified, totalHits, removedChars,
      byCode: freeze({ ...byCode }),
      /* 密度诊断（只报不改）累计：多少次判定超标 / 偏高，以及各句式总命中数。 */
      densityOver, densityWarm,
      byFrame: freeze({ ...byFrame }),
      byFrameOver: freeze({ ...byFrameOver }),
      /* 判档分布 + 扎堆 + 微标记欠用 —— 这三个是「删」以外的信号，用来决定要不要动提示词。 */
      byBand: freeze({ ...byBand }),
      clusterTemplate,
      markThin: freeze({ hedge: markThinHedge, intensify: markThinIntensify }),
      scope: 'deterministic-skeleton',
      densityMode: 'soft',
      humanPer1k: HUMAN_PER1K,
      aiPer1k: AI_PER1K,
      markLines: MARK_LINES,
      lengthCapped: false,
      preservesEmoji: true,
      rewritesSemantics: false,
      modelCalls: 0, writes: 0, outbound: 0,
      persistent: false,
    });
  }

  return freeze({ check, snapshot, inspectVoice, density, markDensity, CODES });
}

export default {
  inspectVoice, createVoiceGuard, density, quotaFor, CODES,
  FRAMES, HUMAN_PER1K, AI_PER1K, REGISTERS, BANDS, MARKS, MARK_LINES,
  frameHits, cluster, registerOf, markDensity, MIN_DENSITY_HITS,
  SKIP_OVER_CHARS, SOFT_MIN_CHARS,
};
