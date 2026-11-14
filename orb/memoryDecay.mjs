/* memoryDecay.mjs — 艾宾浩斯遗忘曲线（记忆逐时间遗忘，2026-11-13）
 *
 * 用到的两条 2026 生产实践（见交付文档「参考」）：
 *  1) 保持率 R = e^(-t/S)：S 是稳定度，**每次被召回都会强化**，S ← S·(1 + 0.5·ln(1+r))。
 *     于是「常被用到的事」越记越牢，「从不用的事」自然掉出窗口 —— 这就是「逐时间的遗忘」。
 *  2) 长跨度（>100 天）上指数曲线会「悬崖式」掉光，幂律 R = (1 + t/h)^(-β) 更贴近艾宾浩斯
 *     原始曲线的形状，所以两种都实现，按记忆层选。
 *
 * 纪律：纯函数、零模型、零 IO、零随机；同输入同输出，可单测。
 * 本模块只做「算权重 / 算是否该淘汰」，**不删任何东西** —— 删不删由调用方按自己的
 * 存储语义决定（时态层有 tombstone，痕迹链是 append-only，不能在这里动手）。
 */
const freeze = (v) => Object.freeze(v);

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/* 按七层记忆 / 痕迹来源分档：越「该记住」的，初始稳定度越长。
   stable 越小忘得越快；注意这是**起始**值，召回会把它推长。 */
export const TIERS = freeze({
  immutable: freeze({ stableMs: Infinity, beta: 0, importance: 1.00, evictAt: 0 }),  // 身份 / 承诺 / 偏好：不衰减
  long:      freeze({ stableMs: 180 * DAY, beta: 0.6, importance: 0.85, evictAt: 0.10 }),
  semantic:  freeze({ stableMs: 90 * DAY,  beta: 0.8, importance: 0.70, evictAt: 0.15 }),
  episodic:  freeze({ stableMs: 21 * DAY,  beta: 1.0, importance: 0.55, evictAt: 0.20 }),
  working:   freeze({ stableMs: 1 * DAY,   beta: 1.2, importance: 0.35, evictAt: 0.25 }),
  session:   freeze({ stableMs: 6 * HOUR,  beta: 1.4, importance: 0.20, evictAt: 0.30 }),
});

/* 记忆层 / 痕迹 kind / 来源串 → 档位。认不出来的一律按 episodic（中性偏保守）。
   档位名自己也要能映射到自己：调用方想直接指定档位（memoryView 就是这么干的）时，
   tierFor('immutable') 必须回到 immutable，不能掉进 episodic 兜底 —— 那会让
   「身份记忆不衰减」这条承诺在别名层被悄悄破坏。 */
const TIER_ALIASES = freeze({
  immutable: 'immutable', long: 'long', semantic: 'semantic',
  episodic: 'episodic', working: 'working', session: 'session',
  soul: 'immutable', rules: 'immutable', pinned: 'immutable', fact: 'immutable',
  commitment: 'immutable', preference: 'immutable',
  user: 'long', project: 'long', persona: 'long', lesson: 'long', skill: 'long',
  topic: 'semantic', summary: 'semantic', reflection: 'semantic',
  trace: 'episodic', chat: 'episodic', chat_turn: 'episodic',
  recent: 'working', scratch: 'working',
  affect: 'session', mood: 'session',
});

export function tierFor(kind) {
  const k = String(kind == null ? '' : kind).toLowerCase().replace(/[^a-z_]/g, '');
  const name = TIER_ALIASES[k] || 'episodic';
  return freeze({ name, ...TIERS[name] });
}

/** 稳定度：基础稳定度 × 召回强化。r 次召回后 S = S0·(1 + 0.5·ln(1+r))。 */
export function stabilityOf(baseMs, hits = 0) {
  const base = Number(baseMs);
  if (!Number.isFinite(base) || base <= 0) return Number.isFinite(base) ? base : 0;
  const r = Math.max(0, Number(hits) || 0);
  return base * (1 + 0.5 * Math.log(1 + r));
}

/** 指数保持率 R = e^(-age/S)，落在 (0,1]。 */
export function retention({ ageMs = 0, stabilityMs = Infinity } = {}) {
  const age = Math.max(0, Number(ageMs) || 0);
  const s = Number(stabilityMs);
  if (!Number.isFinite(s) || s <= 0) return Number.isFinite(s) ? 0 : 1;
  return Math.max(0, Math.min(1, Math.exp(-age / s)));
}

/** 幂律保持率 R = (1 + age/h)^(-β)：长跨度更稳，不出现指数悬崖。 */
export function powerRetention({ ageMs = 0, halfLifeMs = DAY, beta = 1 } = {}) {
  const age = Math.max(0, Number(ageMs) || 0);
  const h = Math.max(1, Number(halfLifeMs) || DAY);
  const b = Math.max(0.01, Number(beta) || 1);
  return Math.max(0, Math.min(1, Math.pow(1 + age / h, -b)));
}

/** 一条记忆的当前保持率：按档位选指数 / 幂律，immutable 恒 1。
 *  importance（记忆库自带的 1..4）按 Socius 的实测口径调制稳定度：
 *  身份相关 > 情绪 > 中性事实，重要性越高的越难忘；但**不免除衰减**，
 *  只有 immutable 档（身份 / 承诺 / 偏好）才是真正的「不衰减免死金牌」。 */
export function retentionOf({ at, now, hits = 0, kind = '', importance = 0 } = {}) {
  const t = tierFor(kind);
  if (!Number.isFinite(t.stableMs)) return freeze({ r: 1, tier: t.name, stabilityMs: Infinity });
  const age = Math.max(0, (Number(now) || Date.now()) - (Number(at) || 0));
  const imp = Math.max(0, Math.min(4, Number(importance) || 0));
  const stabilityMs = stabilityOf(t.stableMs * (1 + 0.35 * imp), hits);
  const r = t.beta > 0 && t.stableMs >= 30 * DAY
    /* 幂律分支必须用**强化后**的稳定度：早先误传了 t.stableMs（原始值），
       导致长跨度档的「复习强化」被静默吃掉 —— 曲线在跑，但复习不起作用。 */
    ? powerRetention({ ageMs: age, halfLifeMs: stabilityMs, beta: t.beta })
    : retention({ ageMs: age, stabilityMs });
  return freeze({ r: Number(r.toFixed(6)), tier: t.name, stabilityMs: Math.round(stabilityMs), ageMs: age });
}

/** 该不该从「注入候选」里淘汰。只给判断，不动存储。 */
export function evictable({ r, hits = 0, kind = '' } = {}) {
  const t = tierFor(kind);
  if (!Number.isFinite(t.stableMs)) return false;
  const rr = Number(r);
  if (!Number.isFinite(rr)) return false;
  return rr < t.evictAt && (Number(hits) || 0) === 0;
}

/** 综合分：相关度 × 保持率，再叠加重要性。相似度仍是主项，遗忘只做调制，不能翻盘。 */
export function score({ similarity = 0, r = 1, kind = '' } = {}) {
  const sim = Math.max(0, Math.min(1, Number(similarity) || 0));
  const rr = Math.max(0, Math.min(1, Number(r)));
  const imp = tierFor(kind).importance;
  const mix = sim * (0.55 + 0.45 * rr);
  return Math.max(0, Math.min(1, mix * (0.9 + 0.1 * imp)));
}

/** 预算裁剪：按分数降序取前 budget 条，其余只回数量与原因，内容不出模块。 */
export function trimRanked(rows = [], { budget = 8 } = {}) {
  const list = Array.isArray(rows) ? rows.slice() : [];
  const b = Math.max(0, Number(budget) || 0);
  const sorted = list.sort((a, b2) => (Number(b2.score) || 0) - (Number(a.score) || 0));
  const kept = sorted.slice(0, b);
  const dropped = sorted.slice(b);
  return freeze({
    kept: freeze(kept),
    dropped: dropped.length,
    reasons: freeze(dropped.slice(0, 8).map((x) => freeze({
      id: String((x && x.id) || ''),
      reason: evictable({ r: x && x.r, hits: x && x.hits, kind: x && x.kind })
        ? 'forgotten' : 'budget',
    }))),
    modelCalls: 0,
  });
}

/** 召回强化账（艾宾浩斯复习效应的持久化那一半）。
 *
 *  为什么单独一个账：遗忘曲线本身是纯函数，但「这条被用过几次」必须跨进程活着 ——
 *  否则每次重启回到 r=0，所有记忆又按「第一次见」掉一遍，等于没有曲线。
 *  这份账**只记 id → 次数 + 最近一次时间**，不存任何正文；和记忆本库分开存，
 *  坏了 / 丢了最多是「复习记录归零」，绝不会伤到记忆本身（fail-safe 方向正确）。
 *
 *  注入式 read/write：模块自己不碰 fs，桥决定落哪、单测决定落内存。 */
export const HITS_MAX = 2000;

export function createHitStore(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const read = typeof o.read === 'function' ? o.read : () => null;
  const write = typeof o.write === 'function' ? o.write : () => true;
  const max = Math.max(16, Number(o.max) || HITS_MAX);
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const map = new Map();          // id -> { n, at }
  let writes = 0;
  let loaded = false;

  function load() {
    loaded = true;
    let raw = null;
    try { raw = read(); } catch { raw = null; }
    if (!raw) return;
    let j = null;
    try { j = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { j = null; }
    if (!j || typeof j !== 'object' || j.v !== 1 || typeof j.hits !== 'object' || !j.hits) return;
    for (const [k, v] of Object.entries(j.hits)) {
      const n = Math.max(1, Math.min(10000, Number(v && v.n) || 0));
      if (!n) continue;
      map.set(String(k).slice(0, 120), { n, at: Number(v && v.at) || 0 });
    }
    prune();
  }

  /* 超上限丢最久没用过的：账本本身也要能遗忘，否则它会变成一个只涨不跌的仓库。 */
  function prune() {
    if (map.size <= max) return 0;
    const drop = map.size - max;
    const kept = [...map.entries()].sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, max);
    map.clear();
    for (const [k, v] of kept) map.set(k, v);
    return drop;
  }

  function persist() {
    /* 交出去的是**对象**不是字符串：落盘方式（原子写 / 压缩 / 换存储）归宿主决定。 */
    try { write({ v: 1, at: now(), hits: Object.fromEntries(map) }); writes += 1; return true; }
    catch { return false; }
  }

  function get(id) {
    if (!loaded) load();
    const e = map.get(String(id == null ? '' : id));
    return e ? e.n : 0;
  }

  /** 召回一批 → 各自 +1。同一次调用里重复的 id 只算一次（一次召回不等于复习两次）。 */
  function bump(ids) {
    if (!loaded) load();
    const list = (Array.isArray(ids) ? ids : [ids]).map((x) => String(x == null ? '' : x)).filter(Boolean);
    const uniq = [...new Set(list)].slice(0, 64);
    if (!uniq.length) return freeze({ bumped: 0, persisted: false });
    const at = now();
    for (const id of uniq) {
      const cur = map.get(id);
      map.set(id, { n: (cur ? cur.n : 0) + 1, at });
    }
    const dropped = prune();
    return freeze({ bumped: uniq.length, dropped, persisted: persist() });
  }

  function snapshot() {
    if (!loaded) load();
    return freeze({
      tracked: map.size, max, writes,
      /* 明确：只记次数，不记任何正文；曲线参数由 TIERS 决定。 */
      storesText: false,
      curve: 'ebbinghaus+power',
    });
  }

  return freeze({ get, bump, snapshot, size: () => map.size });
}

export default {
  TIERS, tierFor, stabilityOf, retention, powerRetention, retentionOf,
  evictable, score, trimRanked, createHitStore, HITS_MAX,
};
