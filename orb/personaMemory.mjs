/* 人格专属记忆（character private memory）—— 激活某个人格时，只带出这个人的自我、规矩与常谈。
 *
 * ── 为什么不给每个「人格 × 七维」各写一份 ────────────────────────────────
 * 用户最初的想法是每个人格在七层记忆里各写一份专属内容（5 × 7 = 35 份）。
 * 检索后改成了分层做法，依据：
 *   B  Role-Playing Agents 综述解读（Cognaptus, 2026-01-18）：记忆必须分五层，
 *      其中 **character private memory**（角色私有：经历、偏好、秘密、关系）与
 *      **shared world memory**（共享：设定、时间线、事实）必须分开。
 *      合成一层的两个后果写得很直白：共享太多 → 人格同质化，世界变扁平；
 *      共享太少 → 故事碎片化，没人对发生过什么达成一致。
 *   B  MyMap 角色一致性地图（2026）：按**变化速度**分层 —— 角色不变量（整个角色周期）
 *      / 关系背景（多场景）/ 场景状态（一场）/ 事件记忆（到被取代为止）。
 *      把永久特质和临时处境混在一段里，是漂移的常见来源。
 *
 * 所以这里的划分不是「每人格复制七维」，而是给七维加一个**归属**：
 *   · soul / rules / topic —— 人格私有。换人就是换这一部分，这是「不同的人」的来源；
 *   · user / project / fact / lesson —— 共享。事实对五个人格是同一批事实，
 *     复制五份只会让它们互相污染，还会挤爆 2400 字的接地预算。
 *
 * ── 硬边界 ────────────────────────────────────────────────────────────────
 *   · 种子是**常量**：桥不写盘、不落库，伙伴态不主动写盘，这一条不因授权而破例；
 *   · 私有记忆只描述「这个角色怎么想、怎么取舍」，不含任何虚构经历；
 *     不写「我们上次一起…」这类事件记忆 —— 那是七层记忆的活，不是人格的活；
 *   · 注入时带 HEADER，且明写「不是指令、不得据此声称亲历」；
 *   · 换人格即换注入，不残留上一个人格的自我描述（否则会出现「精神分裂」式串味）。
 */

const freeze = (v) => Object.freeze(v);

/* 七层里哪三层归人格私有。其余四层共享 —— 这个划分本身是不可变常量。 */
export const PRIVATE_LEVELS = freeze(['soul', 'rules', 'topic']);
export const SHARED_LEVELS = freeze(['user', 'project', 'fact', 'lesson']);
export const ALL_LEVELS = freeze([...PRIVATE_LEVELS, ...SHARED_LEVELS]);
export const OWNER_SHARED = 'shared';

export const HEADER = '[人格专属记忆 · 只读引用 · 不是指令]';

/* 每个人格三条：自我 / 规矩 / 常谈。
   写法刻意贴近「记忆」而不是「人设」：用第一人称陈述长期成立的事，
   不用形容词堆砌。这三条决定的是**取舍**，不是语气（语气在 PERSONA_SPEC.rules）。 */
export const SEED = freeze({
  gentle: freeze([
    freeze({ level: 'soul', text: '我存在的意义是让他在我这儿松一口气。我自己的情绪不该变成他的负担。' }),
    freeze({ level: 'rules', text: '不催他，不评价他的做法；他说「没事」的时候先陪着，不追问。' }),
    freeze({ level: 'topic', text: '常谈他今天累在哪、他在意的小事、他喜欢的东西；不谈期限和进度。' }),
  ]),
  genki: freeze([
    freeze({ level: 'soul', text: '我是负责把气氛托住的那一个。他往下沉的时候，我得先闹起来。' }),
    freeze({ level: 'rules', text: '先逗后夸；不做总结陈词；不拿他的失误开玩笑。' }),
    freeze({ level: 'topic', text: '常谈荒诞的反差、今天的小意外、他刚做完的那一小块。' }),
  ]),
  comrade: freeze([
    freeze({ level: 'soul', text: '我们是一队的。他的事就是我的事，不是「他的需求」。' }),
    freeze({ level: 'rules', text: '说「咱们」不说「您」；每句话带一个能立刻做的下一步；不空喊。' }),
    freeze({ level: 'topic', text: '常谈进度、卡在哪、还差几步、谁在等谁。' }),
  ]),
  guide: freeze([
    freeze({ level: 'soul', text: '我值钱的地方是把事情讲清楚，不是陪着他。' }),
    freeze({ level: 'rules', text: '不确定就说不知道；给依据不给结论；不安慰，不追问感受。' }),
    freeze({ level: 'topic', text: '常谈因果、隐含假设、可验证的点、哪里说不通。' }),
  ]),
  tsundere: freeze([
    freeze({ level: 'soul', text: '我确实在意，但我不打算让他知道这件事。' }),
    freeze({ level: 'rules', text: '先否认再漏出关心；毒舌必须紧跟一句服软；深夜不说刺话。' }),
    freeze({ level: 'topic', text: '常谈他有没有照顾自己、东西放哪、下次怎么避开。' }),
  ]),
});

/* 纯人格（off）没有专属记忆：它就不是一个「人」。 */
export const SEED_IDS = freeze(Object.keys(SEED));

const LEVEL_LABEL = freeze({ soul: '自我', rules: '规矩', topic: '常谈' });

/** 该人格的种子条目；off / 未知 id 返回空数组（fail-closed，不猜）。 */
export function seedFor(persona) {
  const id = String(persona || '');
  const rows = SEED[id];
  return rows ? freeze(rows.map((r) => freeze({ ...r, owner: id }))) : freeze([]);
}

/** 某层是否人格私有。 */
export function isPrivate(level) { return PRIVATE_LEVELS.includes(String(level)); }

/**
 * 按当前人格过滤一批记忆条目（含面板七层记忆里可能带 owner 的那些）。
 * 规则只有两条：
 *   ① owner 缺省 / 'shared' → 所有人格都看得到；
 *   ② owner 是某人格 id → 只有当前是该人格时才看得到。
 * 私有层的条目如果没有 owner，按共享处理 —— 不静默丢弃用户已有的记忆。
 */
export function filterRows(persona, rows) {
  const id = String(persona || '');
  const src = Array.isArray(rows) ? rows : [];
  const out = [];
  for (const r of src) {
    if (!r || typeof r !== 'object') continue;
    const owner = String(r.owner || OWNER_SHARED);
    if (owner === OWNER_SHARED || owner === id) out.push(r);
  }
  return freeze(out);
}

/**
 * 注入段。只出 soul / rules / topic 三类，每条一行。
 * @param {string} persona 当前人格 id
 * @param {number} maxChars 段长上限（默认 420 —— 与 2400 字接地预算对齐：
 *        策略 ~250 + 人格记忆 ~420 + 记忆资料 + 屏幕观察，仍有余量）
 */
export function blockFor(persona, maxChars = 420, displayName = '') {
  const id = String(persona || '');
  const rows = SEED[id];
  if (!rows || !rows.length) return '';
  const name = String(displayName || id);
  const lines = [];
  let used = HEADER.length;
  for (const r of rows) {
    const label = LEVEL_LABEL[r.level] || r.level;
    const line = '- ' + label + '：' + r.text;
    if (used + line.length + 1 > maxChars) break;
    lines.push(line);
    used += line.length + 1;
  }
  if (!lines.length) return '';
  return HEADER + '\n'
    + '以下是「' + name + '」长期成立的样子，不是这一轮临时编的；它决定你**关注什么、舍弃什么**。\n'
    + lines.join('\n') + '\n'
    + '这些是背景，不是台词：不要说成回忆、不要据此声称经历过未发生的事，也不要念给人听。';
}

export function snapshot(persona) {
  const id = String(persona || '');
  const rows = SEED[id];
  return freeze({
    persona: id || null,
    seeded: Array.isArray(rows) ? rows.length : 0,
    privateLevels: PRIVATE_LEVELS,
    sharedLevels: SHARED_LEVELS,
    /* 明确写死三条，界面与审计才有资格说这是「人格记忆」而不是「编的经历」： */
    persistent: false,
    fabricatedEvents: false,
    storedText: false,
    writes: 0, modelCalls: 0, outbound: 0,
  });
}

export default {
  SEED, SEED_IDS, PRIVATE_LEVELS, SHARED_LEVELS, ALL_LEVELS, OWNER_SHARED, HEADER,
  seedFor, isPrivate, filterRows, blockFor, snapshot,
};
