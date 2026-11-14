/* affectSessions.mjs — 情绪按会话保存（2026-11-13 用户口径落地）
 *
 * 口径（用户明确设定，不要改回去）：
 *  · **情绪不做跨会话全局持久化**，它只活在「这条会话」里：会话存在即情绪存在。
 *  · 关闭控制台后再打开同一条会话，情绪**不是从零开始** —— 按经过时间衰减回放到现在。
 *  · 通过记忆迁移其他内容，情绪不参与迁移（导出包不带情绪）。
 *
 * 存什么：九维 / 快变量数值 + 事件链尾部（事件 id + 时间戳 + 摘要）+ 用户五档覆写。
 * 不存什么：聊天原文、PII、画面内容、任何可反推原话的字段。事件表本来就只存 id。
 *
 * 纪律：
 *  - 纯逻辑 + 注入式 IO（read/write），因此可单测、不绑 fs；
 *  - 单文件、按会话 id 索引、LRU 淘汰到 maxSessions，journal 尾部限长 —— 有界；
 *  - sessionId 走白名单字符集，非法一律拒，绝不拼路径（单文件存储，本来也没有路径拼接）；
 *  - 写失败不抛：回 { ok:false }，由调用方记日志，绝不假装存好了。
 */
const FREEZE = (v) => Object.freeze(v);
const ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
const JOURNAL_MAX = 40;

export function normalizeSessionId(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || !ID_RE.test(s)) return '';
  return s;
}

export function createAffectSessions(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const now = typeof o.now === 'function' ? o.now : Date.now;
  const read = typeof o.read === 'function' ? o.read : () => null;
  const write = typeof o.write === 'function' ? o.write : () => false;
  const maxSessions = Math.max(1, Math.min(Number(o.maxSessions) || 100, 500));

  const stats = { saves: 0, loads: 0, restored: 0, pruned: 0, writeFails: 0, rejected: 0 };

  function loadAll() {
    let j = null;
    try { j = read(); } catch { j = null; }
    if (!j || typeof j !== 'object') return { version: 1, sessions: {} };
    const src = j.sessions && typeof j.sessions === 'object' ? j.sessions : {};
    const out = {};
    for (const k of Object.keys(src)) {
      const id = normalizeSessionId(k);
      const rec = src[k];
      if (!id || !rec || typeof rec !== 'object') continue;
      out[id] = rec;
    }
    return { version: 1, sessions: out };
  }

  function persist(all) {
    const ids = Object.keys(all.sessions);
    if (ids.length > maxSessions) {
      ids.sort((a, b) => (Number(all.sessions[a].at) || 0) - (Number(all.sessions[b].at) || 0));
      const drop = ids.slice(0, ids.length - maxSessions);
      for (const id of drop) delete all.sessions[id];
      stats.pruned += drop.length;
    }
    try {
      const ok = write(all) !== false;
      if (!ok) stats.writeFails += 1;
      return ok;
    } catch {
      stats.writeFails += 1;
      return false;
    }
  }

  /** 存一条会话的当前情绪。state 必须是 affectState.exportState() 的形状。 */
  function save(sessionId, state) {
    const id = normalizeSessionId(sessionId);
    if (!id) { stats.rejected += 1; return FREEZE({ ok: false, code: 'bad-session-id' }); }
    const s = state && typeof state === 'object' ? state : null;
    if (!s || s.v !== 1) return FREEZE({ ok: false, code: 'bad-snapshot' });
    const all = loadAll();
    all.sessions[id] = {
      id,
      at: Number(s.at) || now(),
      savedAt: now(),
      seq: Math.max(0, Number(s.seq) || 0),
      dims: s.dims || {},
      fast: s.fast || {},
      chainBase: String(s.chainBase || ''),
      journal: Array.isArray(s.journal) ? s.journal.slice(-JOURNAL_MAX) : [],
      moodOverride: s.moodOverride || null,
    };
    const ok = persist(all);
    if (ok) stats.saves += 1;
    return FREEZE({ ok, sessionId: id, sessions: Object.keys(all.sessions).length,
      storedText: false, containsPII: false });
  }

  function load(sessionId) {
    const id = normalizeSessionId(sessionId);
    if (!id) { stats.rejected += 1; return FREEZE({ ok: false, code: 'bad-session-id' }); }
    stats.loads += 1;
    const all = loadAll();
    const rec = all.sessions[id];
    if (!rec) return FREEZE({ ok: true, sessionId: id, found: false });
    return FREEZE({ ok: true, sessionId: id, found: true, record: rec });
  }

  /** 把某条会话的情绪装进 affectState。没存过就是「新会话从基线开始」。 */
  function restore(sessionId, affectState) {
    const id = normalizeSessionId(sessionId);
    if (!id) return FREEZE({ ok: false, code: 'bad-session-id' });
    if (!affectState || typeof affectState.importState !== 'function') {
      return FREEZE({ ok: false, code: 'no-affect-state' });
    }
    const r = load(id);
    if (!r.found) return FREEZE({ ok: true, sessionId: id, found: false, restored: false, idleMs: 0 });
    const imp = affectState.importState({
      v: 1, at: r.record.at, seq: r.record.seq,
      dims: r.record.dims, fast: r.record.fast,
      chainBase: r.record.chainBase, journal: r.record.journal,
      moodOverride: r.record.moodOverride,
    });
    if (imp && imp.ok) stats.restored += 1;
    return FREEZE({ ok: !!(imp && imp.ok), sessionId: id, found: true,
      restored: !!(imp && imp.ok), idleMs: (imp && imp.idleMs) || 0,
      storedText: false });
  }

  function drop(sessionId) {
    const id = normalizeSessionId(sessionId);
    if (!id) return FREEZE({ ok: false, code: 'bad-session-id' });
    const all = loadAll();
    if (!all.sessions[id]) return FREEZE({ ok: true, sessionId: id, removed: false });
    delete all.sessions[id];
    return FREEZE({ ok: persist(all), sessionId: id, removed: true });
  }

  function list() {
    const all = loadAll();
    return FREEZE(Object.keys(all.sessions).map((id) => FREEZE({
      sessionId: id,
      at: Number(all.sessions[id].at) || 0,
      savedAt: Number(all.sessions[id].savedAt) || 0,
      seq: Number(all.sessions[id].seq) || 0,
    })).sort((a, b) => b.savedAt - a.savedAt));
  }

  return FREEZE({
    save, load, restore, drop, list,
    stats: () => FREEZE({ ...stats, maxSessions, journalMax: JOURNAL_MAX }),
  });
}

export default { createAffectSessions, normalizeSessionId };
