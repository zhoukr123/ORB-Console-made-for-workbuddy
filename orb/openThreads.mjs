/* C-1 openThreads —— 未完成线程（分支森林）· 纯逻辑，零模型、零 IO、零随机。
 *
 * 依据（2026-11-13 第五轮复查）：
 *   ArborMem 的「交互状态森林」与 BranchMemEval 测的是同一件事 ——
 *   多任务交织时，正确做法不是把历史压成一条线性摘要，而是**每个未完成线程一条分支**，
 *   各自带断点与承诺。用户从三天前那条支线回来时，agent 要能接上，而不是问「你刚才说什么」。
 *
 * 与 interruptRecovery 的分工（两者刻意不同，别混）：
 *   · interruptRecovery 管**一轮对话之内**被打断：不存正文，只存意图与送达边界，绝不自动重说；
 *   · openThreads 管**跨会话没做完的事**：必须存一句话锚点才可能在几天后接上。
 *     所以这里的边界不是「不存内容」，而是「存到刚好够用就停」——
 *     锚点 ≤ 60 字、可单独擦除、默认不进模型上下文、**永不主动催**。
 *
 * 四条纪律（每条都对应一种「做成待办清单就毁了」的失败模式）：
 *   1. **这不是待办清单**。线程只回答「他问起时我从哪接」，不产生催促、不进主动开口的默认素材。
 *   2. **球在谁那边决定催不催**。用户说「我想想」→ waiting-user，再久也不催；
 *      是我答应的事 → waiting-orb，才轮到「我该动手了」。
 *   3. **提过没人接就收声**。同一线程被提起 MAX_HITS 次用户都没接 → 自动 park，不做复读机。
 *   4. **自然过期**。堆到四十条还永不消失的记忆不是记忆，是垃圾场。
 */

export const STATE = Object.freeze({
  OPEN: 'open',
  WAITING_USER: 'waiting-user',
  WAITING_ORB: 'waiting-orb',
  PARKED: 'parked',
  DONE: 'done',
});
export const STATE_IDS = Object.freeze(Object.values(STATE));

export const ORIGIN = Object.freeze({ USER: 'user', ORB: 'orb', BOTH: 'both' });
export const STAKE = Object.freeze({ LOW: 'low', NORMAL: 'normal', HIGH: 'high' });

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/* 过期与催促口径。分 stake 给期限：随口一提的事两周就够，重要的事留三个月。 */
export const TTL = Object.freeze({ low: 14 * DAY, normal: 30 * DAY, high: 90 * DAY });
export const MAX_THREADS = 40;
export const ANCHOR_MAX = 60;      // 一句话锚点上限：够接上，不够复述
export const MAX_HITS = 3;         // 提过几次没人接就收声
export const ORB_DUE_MS = 1 * DAY; // 我答应的事，隔一天才提醒自己
export const OPEN_DUE_MS = 3 * DAY;
/* waiting-user 永远不进 due：他说「我想想」，三天后去问就是催命。 */
export const DUE = Object.freeze({ WAITING_ORB: ORB_DUE_MS, OPEN: OPEN_DUE_MS });

const clampStake = (s) => (Object.values(STAKE).includes(s) ? s : STAKE.NORMAL);
const clampOrigin = (o) => (Object.values(ORIGIN).includes(o) ? o : ORIGIN.USER);
const clampState = (s) => (Object.values(STATE).includes(s) ? s : STATE.OPEN);

/* 锚点清洗：只留一行，压掉换行与连续空白，超长硬截。
   不做「智能摘要」—— 那要模型，就破坏了纯逻辑；宁可截断也不要让一条记录膨胀成正文。 */
export function clampAnchor(v) {
  const s = String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (!s) return '';
  return s.length <= ANCHOR_MAX ? s : s.slice(0, ANCHOR_MAX - 1) + '…';
}

/* 线程的「值」：给 timingGate 当 value 用。低优先的事不该因为挂着就变得重要。 */
export function stakeWeight(stake) {
  if (stake === STAKE.HIGH) return 0.85;
  if (stake === STAKE.LOW) return 0.35;
  return 0.6;
}

/* 线索词：只产「建议」，不落库。桥侧决定要不要真开一条线程。
   刻意窄 —— 宁可漏，不要凭空造出一堆用户没说过的事。 */
const OPEN_QUEUE = /(?:回头再|改天再|晚点再|下次再|之后再说|先这样|先放放|待会儿聊|再找你说|这事先记着)/;
const WAIT_USER = /(?:我想想|我考虑一下|我琢磨|再说吧|让我想想|缓一缓)/;
const WAIT_ORB = /(?:我这就去|我帮你(?:查|看|找|问)|稍后给你|回头(?:发|告诉|给)你|我查一下|我去确认|等下给你)/;
const PARK = /(?:别管了|不用了|算了|不搞了|先搁着|暂时不弄)/;

/** 词法线索：返回建议动作与命中词。不写状态、不存任何东西。 */
export function hints(text = '') {
  const t = String(text || '');
  if (!t) return Object.freeze({ action: 'none', cue: '' });
  /* park 排在 open 之前：「算了不用了」里也可能带「先这样」，收声优先。 */
  const park = t.match(PARK);
  if (park) return Object.freeze({ action: 'park', cue: park[0] });
  const orb = t.match(WAIT_ORB);
  if (orb) return Object.freeze({ action: 'waiting-orb', cue: orb[0] });
  const user = t.match(WAIT_USER);
  if (user) return Object.freeze({ action: 'waiting-user', cue: user[0] });
  const open = t.match(OPEN_QUEUE);
  if (open) return Object.freeze({ action: 'open', cue: open[0] });
  return Object.freeze({ action: 'none', cue: '' });
}

export function createOpenThreads(opts = {}) {
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  const ttl = { ...TTL, ...(opts.ttl && typeof opts.ttl === 'object' ? opts.ttl : {}) };
  const max = Number.isFinite(Number(opts.max)) ? Math.max(1, Number(opts.max)) : MAX_THREADS;
  const maxHits = Number.isFinite(Number(opts.maxHits)) ? Math.max(1, Number(opts.maxHits)) : MAX_HITS;
  const threads = new Map();   // key -> record
  let seq = 0;
  let expired = 0;
  let parkedByHits = 0;

  const ttlOf = (stake) => (Number.isFinite(Number(ttl[stake])) ? Number(ttl[stake]) : TTL.normal);

  /* 过期的惰性清理：不新增定时器（ORB 的既有纪律），只在读的时候顺手扫。
     done 立即不可见；parked 到期静默消失，不漏「已过期」提示。 */
  function sweep(at) {
    for (const [key, r] of threads) {
      if (r.state === STATE.DONE) { threads.delete(key); continue; }
      if (at - r.touchedAt > ttlOf(r.stake)) { threads.delete(key); expired += 1; }
    }
  }

  function trim() {
    if (threads.size <= max) return 0;
    /* 满了先淘汰最旧的低优先线程；low 没了才动 normal。high 不参与淘汰。 */
    const order = [...threads.values()].sort((a, b) => {
      const rank = { low: 0, normal: 1, high: 2 };
      const d = rank[a.stake] - rank[b.stake];
      return d !== 0 ? d : a.touchedAt - b.touchedAt;
    });
    let removed = 0;
    for (const r of order) {
      if (threads.size <= max) break;
      if (r.stake === STAKE.HIGH) continue;
      threads.delete(r.key); removed += 1; expired += 1;
    }
    return removed;
  }

  const freeze = (v) => Object.freeze(v);

  /* 登记或更新一条线程。同 key 视为同一件事（这件事被反复提起，不该长成三条）。 */
  function open(input = {}) {
    const o = input && typeof input === 'object' ? input : {};
    const at = Number.isFinite(Number(o.at)) ? Number(o.at) : clock();
    const title = clampAnchor(o.title || o.text || '');
    const key = String(o.key || '').trim() || (title ? 'th-' + title.slice(0, 12) : '');
    if (!key) return freeze({ ok: false, reason: 'bad-input' });
    sweep(at);
    const prev = threads.get(key);
    if (prev) {
      const next = {
        ...prev,
        title: title || prev.title,
        origin: o.origin ? clampOrigin(o.origin) : prev.origin,
        stake: o.stake ? clampStake(o.stake) : prev.stake,
        promise: o.promise === undefined ? prev.promise : clampAnchor(o.promise),
        resume: o.resume === undefined ? prev.resume : clampAnchor(o.resume),
        state: o.state ? clampState(o.state) : prev.state,
        touchedAt: at,
        hits: prev.hits,          // 更新不等于又提了一次
      };
      threads.set(key, next);
      return freeze({ ok: true, updated: true, key, thread: freeze(view(next, at)) });
    }
    seq += 1;
    const rec = {
      key,
      id: seq,
      title,
      origin: clampOrigin(o.origin),
      stake: clampStake(o.stake),
      state: clampState(o.state),
      promise: clampAnchor(o.promise),
      resume: clampAnchor(o.resume),
      openedAt: at,
      touchedAt: at,
      hits: 0,
      parkWhy: '',
    };
    threads.set(key, rec);
    trim();
    return freeze({ ok: true, updated: false, key, thread: freeze(view(rec, at)) });
  }

  function view(r, at) {
    return {
      key: r.key, id: r.id, title: r.title, origin: r.origin, stake: r.stake,
      state: r.state, promise: r.promise, resume: r.resume,
      openedAt: r.openedAt, touchedAt: r.touchedAt, hits: r.hits,
      ageMs: Math.max(0, at - r.openedAt), idleMs: Math.max(0, at - r.touchedAt),
      dueMs: ttlOf(r.stake) - Math.max(0, at - r.touchedAt),
    };
  }

  const byKey = (k) => threads.get(String(k == null ? '' : k).trim());

  function touch(key, at) {
    const r = byKey(key);
    if (!r) return freeze({ ok: false, reason: 'not-found' });
    const now = Number.isFinite(Number(at)) ? Number(at) : clock();
    r.touchedAt = now;
    return freeze({ ok: true, key: r.key, state: r.state });
  }

  /* 被提起一次。hits 到顶还没结果 → 自动 park，不做复读机。 */
  function noteMention(key, at) {
    const r = byKey(key);
    if (!r) return freeze({ ok: false, reason: 'not-found' });
    const now = Number.isFinite(Number(at)) ? Number(at) : clock();
    r.hits += 1;
    r.touchedAt = now;
    if (r.hits >= maxHits && r.state !== STATE.PARKED && r.state !== STATE.DONE) {
      r.state = STATE.PARKED;
      r.parkWhy = 'asked-too-many-times';
      parkedByHits += 1;
      threads.delete(r.key);
      return freeze({ ok: true, key: r.key, parked: true, hits: r.hits, why: 'asked-too-many-times' });
    }
    return freeze({ ok: true, key: r.key, parked: false, hits: r.hits, left: Math.max(0, maxHits - r.hits) });
  }

  function setState(key, state, why = '') {
    const r = byKey(key);
    if (!r) return freeze({ ok: false, reason: 'not-found' });
    r.state = clampState(state);
    r.parkWhy = String(why || '');
    r.touchedAt = clock();
    if (r.state === STATE.DONE) threads.delete(r.key);
    return freeze({ ok: true, key: r.key, state: r.state });
  }

  const park = (key, why = '') => setState(key, STATE.PARKED, String(why || ''));
  const close = (key) => setState(key, STATE.DONE);
  const resume = (key) => setState(key, STATE.OPEN);

  /* 该不该提一嘴。**注意：这不是催促清单**，只给上层一个候选，说不说由 timingGate 定。
     而且 waiting-user 永远不进 here：球在对方手里时，等多久都不该催。 */
  function dueFor(at) {
    const now = Number.isFinite(Number(at)) ? Number(at) : clock();
    sweep(now);
    const out = [];
    for (const r of threads.values()) {
      if (r.state !== STATE.OPEN && r.state !== STATE.WAITING_ORB) continue;
      const need = r.state === STATE.WAITING_ORB ? ORB_DUE_MS : OPEN_DUE_MS;
      if (now - r.touchedAt >= need) {
        out.push(freeze({
          key: r.key, state: r.state, stake: r.stake, value: stakeWeight(r.stake),
          idleMs: Math.max(0, now - r.touchedAt), title: r.title, promise: r.promise,
        }));
      }
    }
    return freeze(out.sort((a, b) => b.value - a.value || a.idleMs - b.idleMs));
  }

  function list(query = {}) {
    const q = query && typeof query === 'object' ? query : {};
    const now = Number.isFinite(Number(q.at)) ? Number(q.at) : clock();
    sweep(now);
    let rows = [...threads.values()];
    if (q.state) rows = rows.filter((r) => r.state === clampState(q.state));
    if (q.stake) rows = rows.filter((r) => r.stake === clampStake(q.stake));
    if (q.origin) rows = rows.filter((r) => r.origin === clampOrigin(q.origin));
    return freeze(rows
      .sort((a, b) => b.touchedAt - a.touchedAt)
      .map((r) => freeze(view(r, now))));
  }

  /* 断点：他问「上次那个事」时给表达层的一句话。没有就明确说没有，不许编。 */
  function resumeFor(key) {
    const r = byKey(key);
    if (!r) return freeze({ ok: false, reason: 'not-found', text: '' });
    if (!r.resume && !r.promise && !r.title) {
      return freeze({ ok: true, key: r.key, text: '', honest: '这条只剩时间，没有内容可接' });
    }
    return freeze({
      ok: true, key: r.key, state: r.state, stake: r.stake,
      title: r.title, promise: r.promise, resume: r.resume, hits: r.hits,
    });
  }

  /* 按关键词找：他提到「换工作」时，把那条线程捞出来。纯子串，不做语义。
     语义那一层（semanticRecall）已存在，这里只负责结构。 */
  function find(text, at) {
    const q = String(text || '').trim();
    if (!q) return freeze([]);
    const now = Number.isFinite(Number(at)) ? Number(at) : clock();
    sweep(now);
    const hits = [];
    for (const r of threads.values()) {
      const hay = r.title + ' ' + r.promise + ' ' + r.resume;
      /* 取最长公共子串太贵；这里用「标题内的两字片段是否出现」，够用且确定性。 */
      let score = 0;
      for (let i = 0; i + 2 <= r.title.length; i += 1) {
        if (q.includes(r.title.slice(i, i + 2))) score += 1;
      }
      if (q.includes(r.title)) score += r.title.length;
      if (score > 0) hits.push(freeze({ ...view(r, now), score, hayLen: hay.length }));
    }
    return freeze(hits.sort((a, b) => b.score - a.score).slice(0, 5));
  }

  /* 接地段用的一小段。只在「被问到」或「新会话开场且确实有挂着的事」时注入。
     措辞里必须带禁令 —— 没有禁令，模型会把它当待办清单逐条汇报。 */
  function digest(query = {}) {
    const q = query && typeof query === 'object' ? query : {};
    const now = Number.isFinite(Number(q.at)) ? Number(q.at) : clock();
    const cap = Number.isFinite(Number(q.max)) ? Math.max(1, Number(q.max)) : 3;
    sweep(now);
    const rows = [...threads.values()]
      .filter((r) => r.state !== STATE.DONE)
      .sort((a, b) => b.touchedAt - a.touchedAt)
      .slice(0, cap);
    if (!rows.length) return freeze({ text: '', count: 0, items: freeze([]) });
    const lines = rows.map((r) => {
      const who = r.origin === ORIGIN.ORB ? '我答应的' : r.origin === ORIGIN.BOTH ? '两边都提过' : '他提的';
      const idle = humanIdle(now - r.touchedAt);
      const tail = r.promise ? '（我答应了：' + r.promise + '）'
        : r.resume ? '（断点：' + r.resume + '）' : '';
      return '· 「' + r.title + '」— ' + who + '，' + idle + tail;
    });
    return freeze({
      count: rows.length,
      items: freeze(rows.map((r) => freeze(view(r, now)))),
      text: [
        '[未完成 · 事实] 手上挂着 ' + rows.length + ' 件还没聊完的事：',
        ...lines,
        '这不是待办清单。<b>不要主动逐条汇报</b>，也不要说「我们之前聊过」。他问起哪件就接哪件，从断点继续，不要从头问。',
      ].join('\n'),
    });
  }

  function erase(key) {
    const r = byKey(key);
    if (!r) return freeze({ ok: true, erased: false });
    threads.delete(r.key);
    return freeze({ ok: true, erased: true, key: r.key });
  }

  function eraseAll() {
    const n = threads.size;
    threads.clear();
    return freeze({ ok: true, erased: n });
  }

  function stats() {
    const byState = {};
    for (const s of STATE_IDS) byState[s] = 0;
    for (const r of threads.values()) byState[r.state] = (byState[r.state] || 0) + 1;
    return freeze({
      total: threads.size, byState, expired, parkedByHits, seq, max, maxHits,
      /* 只报计数，不报内容 —— 快照会被端点吐出去。 */
    });
  }

  return freeze({
    open, touch, noteMention, park, close, resume, setState,
    dueFor, list, resumeFor, find, digest, erase, eraseAll, stats,
  });
}

function humanIdle(ms) {
  const m = Math.max(0, Number(ms) || 0);
  if (m < HOUR) return Math.max(1, Math.round(m / MIN)) + ' 分钟前';
  if (m < DAY) return Math.round(m / HOUR) + ' 小时前';
  return Math.round(m / DAY) + ' 天前';
}

export default { createOpenThreads, hints, clampAnchor, stakeWeight, STATE, ORIGIN, STAKE, TTL, DUE };
