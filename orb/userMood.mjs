/* userMood.mjs — 按用户说的话判定此刻心情（确定性、零模型、不存原话）
 *
 * 为什么用确定性规则而不是让模型判：模型判「你难过」会顺着用户情绪走（迎合），
 * 而且每轮多一次调用。这里要的只是「这一轮他大概什么状态」，用词表 + 强化词 +
 * 否定窗口 + 标点就能拿到可核对的结论；判断结果只落成**白名单事件 id**，
 * 原话一个字都不进状态（只在返回值里留 16 位 digest，用于去重与回归）。
 *
 * 输出语义（不是心理诊断，是表达层的输入）：
 *   distress 难受 / 焦虑 / 委屈 / 撑不住  → 需要实质支持，不抢话
 *   tired    累 / 熬夜 / 没力气          → 降低打扰与开口冲动
 *   angry    生气 / 被冒犯               → 先接住，再谈事；不道歉式灭火
 *   bright   开心 / 顺利 / 有成就感       → 氛围可以亮一点
 *   neutral  没判出来                    → 什么都不做（不硬造情绪）
 */
const freeze = (v) => Object.freeze(v);
const sha16 = (() => {
  /* 这里不引 node:crypto：本模块要能在渲染侧同构跑。用确定性 FNV-1a 32 位双通道拼 16 位。 */
  function fnv(s, seed) {
    let h = seed >>> 0;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  }
  return (s) => fnv(s, 0x811c9dc5) + fnv(s, 0x7fffffff);
})();

const DISTRESS = [
  '难受', '难过', '委屈', '焦虑', '抑郁', '崩了', '崩溃', '撑不住', '压力大', '压力好大',
  '烦死', '好烦', '很烦', '心累', '心慌', '害怕', '恐慌', '孤独', '想哭', '哭了',
  '绝望', '无助', '失望', '沮丧', '挫败', '被骂', '挨骂', '背锅', '受不了', '喘不过气',
];
const TIRED = [
  '累', '好累', '很累', '困', '没睡', '失眠', '熬夜', '通宵', '疲惫', '没力气',
  '睁不开眼', '头昏', '头疼', '头晕', '不想动', '提不起劲', '打不起精神',
];
const ANGRY = [
  '气死', '生气', '火大', '恼火', '恶心', '离谱', '过分', '凭什么', '受够',
  '忍不了', '气人', '破防', '骂人',
];
const BRIGHT = [
  '开心', '高兴', '太好了', '搞定', '成了', '成功', '顺利', '舒服', '放松',
  '喜欢', '爽', '棒', '厉害', '谢谢', '感谢', '好玩', '有意思', '成就感',
];
const SUPPORT_ASK = ['怎么办', '帮我', '救我', '陪我', '说说', '聊聊', '在吗', '在不在'];
const INTENSIFY = ['很', '太', '特别', '非常', '超级', '巨', '极其', '真的', '超', '好'];
const NEGATORS = ['不', '没', '别', '无', '并不', '不太', '没有'];

/* 命中即认为强度不低，直接给「需要支持」。 */
const HARD_DISTRESS = ['撑不住', '崩溃', '想哭', '绝望', '喘不过气', '受不了', '救救我'];

function countHits(text, words) {
  const hits = [];
  for (const w of words) if (text.includes(w)) hits.push(w);
  /* 子串去重：「好累」命中了就不该再算一次「累」，「压力好大」也不再算一次「压力大」。
     不去重会把强度虚抬一倍，还会让 competitive 排序被长词绑架。 */
  return hits.filter((w) => !hits.some((o) => o !== w && o.includes(w)));
}

/* 假否定：这些词里含否定字，但不是否定语气（「特别开心」的「别」、「别人」的「别」）。
   不过滤掉就会把「今天特别好」判成 neutral —— 实测踩过。 */
const NEG_FALSE = /特别|别人|别的|分别|区别|性别|级别|告别|个别|无论|没法/g;

/* 否定窗口：命中的词前面 4 个字内有否定词 → 视为反义（「不开心」不是 bright，
   「不累」不是 tired）。简化处理：只翻成 neutral，不反向加分 —— 宁可漏判，不硬造。 */
function negated(text, word) {
  const i = text.indexOf(word);
  if (i < 0) return false;
  const pre = text.slice(Math.max(0, i - 4), i).replace(NEG_FALSE, '');
  return NEGATORS.some((n) => pre.includes(n));
}

function punctuationScore(text) {
  let s = 0;
  const bang = (text.match(/[!！]/g) || []).length;
  const quest = (text.match(/[?？]/g) || []).length;
  if (bang >= 2) s += 0.12;
  if (quest >= 2) s += 0.08;
  if (/(…|\.\.\.)/.test(text)) s += 0.06;
  if (/[。]$/.test(text.trim()) === false && text.length > 8) s += 0.04;
  return Math.min(0.3, s);
}

/** 主入口。text 只在本次调用内使用，返回值不含原文。 */
export function analyze(text) {
  const raw = String(text == null ? '' : text);
  const t = raw.toLowerCase().slice(0, 600);
  if (!t.trim()) {
    return freeze({ ok: true, label: 'neutral', intensity: 0, cues: freeze([]),
      needsSupport: false, digest: sha16(''), storedText: false, modelCalls: 0 });
  }
  const d = countHits(t, DISTRESS).filter((w) => !negated(t, w));
  const f = countHits(t, TIRED).filter((w) => !negated(t, w));
  const a = countHits(t, ANGRY).filter((w) => !negated(t, w));
  const b = countHits(t, BRIGHT).filter((w) => !negated(t, w));
  const ask = countHits(t, SUPPORT_ASK);
  const boost = countHits(t, INTENSIFY).length ? 0.12 : 0;

  /* 竞争规则：先看「撑不住」这类硬信号，再看条数，条数相同按 distress > angry > tired > bright。
     刚强不是目标，避免把所有负面都算成 distress（生气和难过需要不同的回应）。 */
  const hard = countHits(t, HARD_DISTRESS).length > 0;
  const rows = [
    { label: 'distress', n: d.length + (hard ? 3 : 0) + ask.length * 0.5 },
    { label: 'angry', n: a.length },
    { label: 'tired', n: f.length },
    { label: 'bright', n: b.length },
  ].sort((x, y) => y.n - x.n);
  const top = rows[0];
  if (!top || top.n <= 0) {
    return freeze({ ok: true, label: 'neutral', intensity: 0, cues: freeze([]),
      needsSupport: false, digest: sha16(raw), storedText: false, modelCalls: 0 });
  }
  /* 强度：命中条数逐条递增，封顶 0.9；再叠强化词与标点。 */
  const base = Math.min(0.9, 0.32 + 0.16 * top.n + boost + punctuationScore(t));
  const intensity = Number(Math.min(0.95, base).toFixed(3));
  const needsSupport = top.label === 'distress' ? intensity >= 0.4 : false;
  /* cues 只放**规则序号**，不放命中的词 —— 命中词本身就是原话的一部分。 */
  const cues = freeze([].concat(
    d.slice(0, 2).map((_, i) => 'd#' + DISTRESS.indexOf(d[i])),
    f.slice(0, 2).map((_, i) => 'f#' + TIRED.indexOf(f[i])),
    a.slice(0, 2).map((_, i) => 'a#' + ANGRY.indexOf(a[i])),
    b.slice(0, 2).map((_, i) => 'b#' + BRIGHT.indexOf(b[i])),
    ask.slice(0, 2).map((_, i) => 's#' + SUPPORT_ASK.indexOf(ask[i])),
  ).slice(0, 6));
  return freeze({
    ok: true, label: top.label, intensity, cues, hard,
    needsSupport, digest: sha16(raw),
    /* 四个方向的命中条数（纯数字，不含任何词）。eventsFrom 用它判断「混在一起的
       第二种状态要不要也进分量」—— 用户说「好累又委屈」时，energy 和 closeness 都该动。 */
    counts: freeze({ distress: d.length, angry: a.length, tired: f.length, bright: b.length }),
    /* 明确标注：这是「读到的状态」，不是心理诊断，也不冒充共情本身。 */
    inferred: true, diagnosis: false, storedText: false, modelCalls: 0,
  });
}

/** 心情 → 允许派发的白名单事件 id（强度不够就不派发，避免每句话都改情绪）。
 *
 *  2026-11-14：从「只给最高分那一档」改成「主 + 次各一条」。
 *  原因是一个实测出来的缺陷：「唉，我最近好累，有点撑不住」里「撑不住」同时命中
 *  DISTRESS 与 HARD_DISTRESS，硬信号 +3 把 tired 彻底压死，于是 `user.tired` 永远
 *  派发不出去 —— energy 分量在对话侧等于没有入口，只有深夜 / 久离 / 疲劳这些背景
 *  路径能动它。用户说"我累了"，结果状态里最该动的那一维纹丝不动，这正是要修的东西。
 *
 *  补一条次的规则：次标签必须有实质命中（count >= 1），不做任何凭空推断；
 *  两个标签映射到同一事件时去重；总数仍受 2 条上限约束。 */
export function eventsFrom(mood, opts = {}) {
  const m = mood && typeof mood === 'object' ? mood : {};
  const min = Number.isFinite(Number(opts.minIntensity)) ? Number(opts.minIntensity) : 0.35;
  if (!(Number(m.intensity) >= min)) return freeze([]);

  const toEvent = (label) => {
    if (label === 'distress' || label === 'angry') return 'user.distress';
    if (label === 'tired') return 'user.tired';
    if (label === 'bright') return 'user.bright';
    return '';
  };

  const out = [];
  const primary = toEvent(m.label);
  if (primary) out.push(primary);

  const counts = m.counts && typeof m.counts === 'object' ? m.counts : null;
  if (counts) {
    const ranked = ['distress', 'angry', 'tired', 'bright']
      .filter((k) => k !== m.label && Number(counts[k]) > 0)
      .sort((x, y) => Number(counts[y]) - Number(counts[x]));
    for (const k of ranked) {
      const ev = toEvent(k);
      if (ev && out.indexOf(ev) < 0) { out.push(ev); break; }
    }
  }
  return freeze(out.slice(0, 2));
}

/** 表达层方向提示：给 grounding 的一句话，不替模型写台词。 */
export function feedbackHint(mood) {
  const m = mood && typeof mood === 'object' ? mood : {};
  if (!m.label || m.label === 'neutral') return '';
  const strong = Number(m.intensity) >= 0.6;
  if (m.label === 'distress') {
    return strong
      ? '对方这轮明显难受：先接住情绪、问清最卡的一点，别急着给方案，也别抢话。'
      : '对方这轮有点低落：语气放缓，先回应感受，再决定要不要给建议。';
  }
  if (m.label === 'angry') return '对方在气头上：先承认他的处境合理，不急着解释或道歉式灭火；等他愿意再谈事实。';
  if (m.label === 'tired') return '对方这轮很累：短句回应，别追加任务，必要时提一句先歇会儿。';
  if (m.label === 'bright') return '对方心情不错：可以顺着这个劲头多说一句，但不要抢走他的成就感。';
  return '';
}

export default { analyze, eventsFrom, feedbackHint };
