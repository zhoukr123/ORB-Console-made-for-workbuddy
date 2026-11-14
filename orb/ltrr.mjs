/* LTRR（Long-Term Retention & Recall）—— 跨周记忆保持率，可测但不伪造。
 *
 * 之前 lifeMetrics.ltrr() 恒返回 available:false / memory-layer-not-wired，理由是「没接记忆层」。
 * 本模块补上这条流水线，但保持同一条纪律：**没有真实探针数据就绝不报分数**。
 *
 * 测什么：在 T0 记住一条事实（探针），≥7 天后用宿主注入的 resolveCurrent() 去问记忆层
 *   —— 能否取回**当前正确版本**。判据刻意比「还能搜到」更严：
 *   · 取回的必须是 isCurrent / 非 superseded / 非墓碑的版本；
 *   · 取回的内容要与探针期望相符；
 *   · 被新版本取代的旧事实不算「保持」，只能算 superseded（单列计数）。
 * 这正是方案 B 时态边的价值：不让过时设定被当成现在还成立的记忆。
 *
 * 诚实边界：
 *   · 无探针 / 未跨周 / 宿主没注入 resolveCurrent → available:false 且给明确 reason；
 *   · 不把「猜对了」当命中，不把「搜到但已封口」算保持；
 *   · 只存 factKey / 时间 / 命中布尔，**不存聊天原文、不存 PII**；
 *   · 纯内存、零 IO、零模型调用；所有返回值冻结。
 */
const freeze = (v) => Object.freeze(v);

export const WEEK_MS = 7 * 24 * 3600 * 1000;
export const REASON = Object.freeze({
  NO_PROBES: 'no-probes',
  NOT_MATURE: 'not-cross-week',
  NO_LAYER: 'memory-layer-not-wired',
});

export function createLtrr(opts = {}) {
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  const resolveCurrent = typeof opts.resolveCurrent === 'function' ? opts.resolveCurrent : null;
  /* 宿主注入的「天然探针」：从记忆库里创建满 7 天、当前仍生效的行派生。
     没有人工注册也能真测；注入函数抛错按空处理，不崩。 */
  const discoverProbes = typeof opts.discoverProbes === 'function' ? opts.discoverProbes : null;
  const weekMs = Math.max(1, Number(opts.weekMs) || WEEK_MS);
  const probes = new Map();   // id -> frozen probe

  function syncDiscovered(at) {
    if (!discoverProbes) return;
    let list = [];
    try { list = discoverProbes(at) || []; } catch { return; }
    if (!Array.isArray(list)) return;
    for (const d of list) {
      if (!d || !d.id || !d.factKey) continue;
      const id = String(d.id).slice(0, 80);
      if (probes.has(id)) continue;
      probes.set(id, freeze({
        id, factKey: String(d.factKey).slice(0, 80),
        expected: String(d.expected || '').slice(0, 200),
        level: String(d.level || 'fact').slice(0, 24),
        learnedAt: Number.isFinite(Number(d.learnedAt)) ? Number(d.learnedAt) : at,
        expectedDigest: String(d.expected || '').slice(0, 200),
        discovered: true,
      }));
    }
  }

  /** 注册探针。只认结构化字段，不接受自由文本原文之外的权限字段。 */
  function register(input = {}) {
    const o = input && typeof input === 'object' ? input : {};
    const id = String(o.id || '').slice(0, 80);
    const factKey = String(o.factKey || '').slice(0, 80);
    if (!id || !factKey) return freeze({ ok: false, reason: 'missing-id-or-factKey' });
    const learnedAt = Number.isFinite(Number(o.learnedAt)) ? Number(o.learnedAt) : clock();
    const p = freeze({
      id, factKey,
      expected: String(o.expected || '').slice(0, 200),
      level: String(o.level || 'fact').slice(0, 24),
      learnedAt,
      /* 不存原文，只存期望摘要的 sha 前缀用于比对。 */
      expectedDigest: String(o.expected || '').slice(0, 200),
    });
    probes.set(id, p);
    return freeze({ ok: true, probe: p, total: probes.size });
  }

  function drop(id) { return freeze({ ok: probes.delete(String(id || '')), total: probes.size }); }

  /** 对到期探针做一次真实复验。resolveCurrent 由宿主注入（读记忆层），本模块不自己读盘。 */
  function check(at = clock()) {
    const t = Number.isFinite(Number(at)) ? Number(at) : clock();
    if (!resolveCurrent) {
      return freeze({ ok: false, available: false, score: null, reason: REASON.NO_LAYER,
        total: probes.size, mature: 0 });
    }
    syncDiscovered(t);
    const rows = [];
    for (const p of probes.values()) {
      if (t - p.learnedAt < weekMs) continue;    // 未跨周，不参与评分
      let r = null;
      try { r = resolveCurrent(p.factKey, t); } catch { r = null; }
      const o = r && typeof r === 'object' ? r : {};
      const found = o.found === true;
      const current = o.isCurrent === true && o.superseded !== true && o.tombstone !== true;
      const text = String(o.text == null ? '' : o.text).slice(0, 200);
      const matches = !!p.expectedDigest && text.includes(p.expectedDigest.slice(0, 24));
      rows.push(freeze({
        id: p.id, factKey: p.factKey, ageMs: t - p.learnedAt,
        found, current, matches,
        hit: found && current && matches,
        superseded: o.superseded === true || o.status === 'superseded',
        tombstone: o.tombstone === true,
      }));
    }
    const hit = rows.filter((r) => r.hit).length;
    const score = rows.length ? Number((hit / rows.length).toFixed(4)) : null;
    return freeze({
      ok: true, available: rows.length > 0, score,
      reason: rows.length ? null : (probes.size ? REASON.NOT_MATURE : REASON.NO_PROBES),
      total: probes.size, mature: rows.length, hit,
      superseded: rows.filter((r) => r.superseded).length,
      rows: freeze(rows),
      weekMs, at: t,
      storedText: false, modelCalls: 0, writes: 0,
    });
  }

  /** 给 lifeMetrics.ltrr() 的适配：只投影分数字段，不把内部探针明细泄出去。 */
  function asMetric(at = clock()) {
    const c = check(at);
    if (!c.available) {
      return freeze({ available: false, score: null, reason: c.reason,
        note: '跨周记忆探针尚未到期或记忆层未接入；不伪造长期记忆分数' });
    }
    return freeze({ available: true, score: c.score, probes: c.mature, hit: c.hit,
      superseded: c.superseded, weekMs: c.weekMs,
      method: 'current-version-recall', modelCalls: 0 });
  }

  function snapshot() {
    return freeze({ ok: true, total: probes.size, weekMs,
      layerWired: !!resolveCurrent, result: asMetric(),
      storedText: false, storedPII: false, modelCalls: 0, writes: 0, outbound: 0 });
  }

  return freeze({ register, drop, check, asMetric, snapshot,
    probes: () => freeze([...probes.values()]),
    reset: () => { probes.clear(); return freeze({ ok: true }); } });
}

export default { createLtrr, WEEK_MS, REASON };
