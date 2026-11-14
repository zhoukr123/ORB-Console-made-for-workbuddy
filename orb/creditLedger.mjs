/* creditLedger.mjs — 收益分配：把「有用」记到具体动作与记忆条目上（2026-11-13）
 *
 * 为什么需要它：主动开口、召回哪几条记忆、要不要花观测预算，这些都是**决策**。
 * 决策好坏不能只看「刚才有没有被理」，要能回答「说了这句 → 用户接了 → 到底是不是这条
 * 起了作用」。前沿把这叫 credit assignment（信用 / 收益分配），长程 agent 里它是
 * 训练信号的核心；这里不做训练，只做**可核对的账**：
 *
 *   · 每次出手先开一张「要约」（offer）：这次说了什么类型的话、用了哪几条接地资料；
 *   · 用户随后有没有领受（settle）：回话 / 采纳 / 沉默，以及隔了多久；
 *   · 领受就把收益按**边际贡献**分给这次用到的条目（等分是 Shapley 的退化近似，
 *     条目越多单条份额越小 —— 这条规则本身就是「别把功劳全记给最后一句」）；
 *   · 沉默是轻负收益，不是 0：说错话没人理会比不开口更糟。
 *
 * 纪律：确定性、零模型、零 IO、有界（条目上限 + 环形账本）。只记 id 与数值，不记原话。
 */
const freeze = (v) => Object.freeze(v);
const str = (v, n = 80) => String(v == null ? '' : v).trim().slice(0, n);

export const CHANNEL = freeze({
  PROACTIVE: 'proactive',   // 主动开口
  REPLY: 'reply',           // 被动回答（用户先说话）
  REST_PROMPT: 'rest',      // 休息提醒
  REPAIR: 'repair',         // 冲突修复
  OBSERVE: 'observe',       // 花预算去看一眼
});

export const OUTCOME = freeze({
  ADOPTED: 'adopted',       // 用户明确采纳 / 继续追问同一条线
  ENGAGED: 'engaged',       // 回话了，但没明确采纳
  IGNORED: 'ignored',       // 窗口内没动静
  REJECTED: 'rejected',     // 明确否定 / 撤回
});

const TUNE = freeze({
  adopted: 1.6,
  engaged: 1.0,
  ignored: -0.25,
  rejected: -1.2,
  /* 越快被接住，越可能是这句话起的作用；超过窗口基本说明是别的原因。 */
  latencyFullMs: 20 * 1000,
  latencyZeroMs: 5 * 60 * 1000,
});

export function createCreditLedger(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const now = typeof o.now === 'function' ? o.now : Date.now;
  const maxItems = Math.max(16, Math.min(Number(o.maxItems) || 400, 2000));
  const pendingMs = Math.max(1000, Number(o.pendingMs) || 5 * 60 * 1000);

  const items = new Map();      // id -> { id, kind, credit, hits, lastAt }
  const pending = new Map();    // turnId -> offer
  const journal = [];           // 有界环形：{ at, turnId, outcome, credit, shared }
  const stats = { offers: 0, settled: 0, adopted: 0, ignored: 0, rejected: 0, forgot: 0 };

  function touch(id, kind) {
    const key = str(id, 120);
    if (!key) return null;
    let it = items.get(key);
    if (!it) {
      if (items.size >= maxItems) {
        /* 有界：挤掉收益最低且最久没被用到的那条。 */
        let worst = null;
        for (const v of items.values()) {
          if (!worst || v.credit < worst.credit || (v.credit === worst.credit && v.lastAt < worst.lastAt)) worst = v;
        }
        if (worst) { items.delete(worst.id); stats.forgot += 1; }
      }
      it = { id: key, kind: str(kind, 24) || 'unknown', credit: 0, hits: 0, lastAt: now() };
      items.set(key, it);
    }
    return it;
  }

  /** 开一张要约。items 是这次「用到的材料」（召回条目 / 观测 / 记忆层 id）。 */
  function offer(input = {}) {
    const a = input && typeof input === 'object' ? input : {};
    const turnId = str(a.turnId, 64) || ('t' + (stats.offers + 1));
    const channel = str(a.channel, 24) || CHANNEL.REPLY;
    const list = Array.isArray(a.items) ? a.items.slice(0, 32) : [];
    const record = {
      turnId, channel, at: now(),
      items: list.map((x) => freeze({ id: str(x && x.id, 120), kind: str(x && x.kind, 24) })),
      /* 主动开口的门槛更高：没人理就是负分。 */
      weight: channel === CHANNEL.PROACTIVE ? 1.0 : 0.6,
      settled: false,
    };
    pending.set(turnId, record);
    stats.offers += 1;
    /* 超时未结算的，按沉默结掉，别让账悬着。 */
    sweep();
    return freeze({ ok: true, turnId, channel, items: record.items.length, pending: pending.size });
  }

  function settleOne(rec, outcome, latencyMs) {
    if (rec.settled) return null;
    rec.settled = true;
    const base = outcome === OUTCOME.ADOPTED ? TUNE.adopted
      : outcome === OUTCOME.ENGAGED ? TUNE.engaged
        : outcome === OUTCOME.REJECTED ? TUNE.rejected : TUNE.ignored;
    const lat = Math.max(0, Number(latencyMs) || 0);
    const fresh = outcome === OUTCOME.IGNORED ? 1
      : Math.max(0, Math.min(1, 1 - (lat - TUNE.latencyFullMs) / (TUNE.latencyZeroMs - TUNE.latencyFullMs)));
    const credit = Number((base * rec.weight * (0.6 + 0.4 * fresh)).toFixed(4));
    const n = Math.max(1, rec.items.length);
    /* 边际贡献等分：条目越多，单条分到的越少（Shapley 的退化近似，防「最后一句独吞功劳」）。 */
    const shared = Number((credit / n).toFixed(4));
    for (const it of rec.items) {
      const cell = touch(it.id, it.kind);
      if (!cell) continue;
      cell.credit = Number((cell.credit + shared).toFixed(4));
      cell.hits += 1;
      cell.lastAt = now();
    }
    stats.settled += 1;
    if (outcome === OUTCOME.ADOPTED) stats.adopted += 1;
    else if (outcome === OUTCOME.IGNORED) stats.ignored += 1;
    else if (outcome === OUTCOME.REJECTED) stats.rejected += 1;
    journal.push(freeze({ at: now(), turnId: rec.turnId, channel: rec.channel, outcome, credit, shared, items: n }));
    if (journal.length > 500) journal.splice(0, journal.length - 500);
    return freeze({ ok: true, turnId: rec.turnId, outcome, credit, shared, items: n });
  }

  function settle(input = {}) {
    const a = input && typeof input === 'object' ? input : {};
    const rec = pending.get(str(a.turnId, 64));
    if (!rec) return freeze({ ok: false, code: 'no-pending-offer' });
    const outcome = Object.values(OUTCOME).includes(String(a.outcome)) ? String(a.outcome) : OUTCOME.IGNORED;
    const r = settleOne(rec, outcome, Number(a.latencyMs) || (now() - rec.at));
    pending.delete(rec.turnId);
    return r || freeze({ ok: false, code: 'already-settled' });
  }

  /** 超时自动按沉默结算：不允许「账一直挂着」。 */
  function sweep(at = now()) {
    let n = 0;
    for (const [id, rec] of pending) {
      if (at - rec.at < pendingMs) continue;
      settleOne(rec, OUTCOME.IGNORED, at - rec.at);
      pending.delete(id);
      n += 1;
    }
    return freeze({ ok: true, swept: n });
  }

  function view() {
    const rows = [...items.values()].sort((a, b) => b.credit - a.credit);
    return freeze({
      ok: true,
      items: rows.slice(0, 20).map((x) => freeze({ ...x })),
      worst: rows.slice(-5).reverse().map((x) => freeze({ ...x })),
      pending: freeze([...pending.values()].map((r) => freeze({
        turnId: r.turnId, channel: r.channel, at: r.at, items: r.items.length,
      }))),
      journal: freeze(journal.slice(-20)),
      stats: freeze({ ...stats, tracked: items.size, pending: pending.size }),
     /* 这是账，不是奖励模型：不参与任何线上决策的自动调参。 */
      modelCalls: 0,
    });
  }

  /** 给策略层用的一个数：某个通道最近的平均收益（-1.2 ~ 1.6）。 */
  function channelScore(channel, windowN = 20) {
    const rows = journal.filter((j) => j.channel === channel).slice(-windowN);
    if (!rows.length) return 0;
    return Number((rows.reduce((s, j) => s + j.credit, 0) / rows.length).toFixed(4));
  }

  return freeze({
    offer, settle, sweep, view, channelScore,
    stats: () => freeze({ ...stats, tracked: items.size, pending: pending.size }),
    reset: () => { items.clear(); pending.clear(); journal.length = 0; return freeze({ ok: true }); },
  });
}

export default { CHANNEL, OUTCOME, createCreditLedger };
