/* 生命度量：把「像不像生命」从口号变成可断言的指标。
 *
 * 借 StuLife（arXiv:2508.19005）的 PIS / LTRR 与 ComBodied 的 agency-preservation：
 *   · PIS  = 标注时刻表里，窗口内被正确放行的比例（ORB 版，影子模式天然可测）；
 *   · LTRR = 跨周记忆保持率。**本模块不接记忆层**，只留显式未就绪接口，不造假分数；
 *   · agency = 打断次数 / 用户撤销次数，用来度量「不打扰、不制造依赖」。
 *
 * 纪律：不存聊天原文，只存事件 id 与时间戳；无标注数据返回 null 而不是 0 或 100；
 *       纯内存、零 IO、零模型调用；所有返回值冻结。
 */
const freeze = (v) => Object.freeze(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export const METRIC = Object.freeze({
  PIS: 'pis', LTRR: 'ltrr', AGENCY: 'agency',
});

export function createLifeMetrics(opts = {}) {
  const hitWindowMs = Math.max(1, Number.isFinite(Number(opts.hitWindowMs))
    ? Number(opts.hitWindowMs) : 60_000);
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();

  const expected = new Map();   // id -> { at, event }
  const observed = [];          // { at, event, admitted, emitted }
  let interruptions = 0;
  let revocations = 0;
  let lateCount = 0;
  let candidates = 0;

  function markExpected(input = {}) {
    const o = input && typeof input === 'object' ? input : {};
    const id = String(o.id || '').slice(0, 80);
    const at = isNum(o.at) ? o.at : clock();
    if (!id) return freeze({ ok: false, reason: 'missing-id' });
    expected.set(id, freeze({ at, event: String(o.event || '').slice(0, 64) }));
    return freeze({ ok: true, id, expected: expected.size });
  }

  function dropExpected(id) {
    const key = String(id || '').slice(0, 80);
    const had = expected.delete(key);
    return freeze({ ok: had, expected: expected.size });
  }

  /* 影子候选：只记是否放行 / 是否真的发出，不记文本。 */
  function observeCandidate(input = {}) {
    const o = input && typeof input === 'object' ? input : {};
    candidates += 1;
    const at = isNum(o.at) ? o.at : clock();
    observed.push(freeze({
      at,
      event: String(o.event || '').slice(0, 64),
      admitted: o.admitted === true,
      emitted: o.emitted === true,
    }));
    /* 固定上限，避免长驻进程无限增长；丢弃最旧的候选。 */
    if (observed.length > 2000) observed.shift();
    return freeze({ ok: true, candidates });
  }

  function recordInterruption(n = 1) {
    interruptions += Math.max(0, Number(n) || 0);
    return freeze({ ok: true, interruptions });
  }

  function recordRevocation(n = 1) {
    revocations += Math.max(0, Number(n) || 0);
    return freeze({ ok: true, revocations });
  }

  /* ORB 版 PIS：每个标注时刻，要求窗口内有同事件且 admitted 的候选。
     无标注返回 null —— 没有标尺时不能报 0，也不能报满分。 */
  function pis() {
    const total = expected.size;
    if (total === 0) {
      return freeze({ available: false, score: null, expected: 0, hit: 0, missed: 0,
        reason: 'no-annotations', hitWindowMs });
    }
    let hit = 0;
    let late = 0;
    for (const e of expected.values()) {
      const within = observed.find((c) => c.admitted && c.event === e.event
        && Math.abs(c.at - e.at) <= hitWindowMs);
      if (within) { hit += 1; continue; }
      const any = observed.find((c) => c.admitted && c.event === e.event && c.at > e.at);
      if (any) late += 1;
    }
    lateCount = late;
    return freeze({
      available: true,
      score: Number((hit / total).toFixed(4)),
      expected: total, hit, missed: total - hit, late,
      hitWindowMs,
    });
  }

  /* LTRR：宿主注入跨周探针引擎（ltrr.mjs 的 asMetric）后才报真实分数。
     未注入时保持原有诚实契约 —— available:false / memory-layer-not-wired，
     避免用一个看起来漂亮的数字假装长期记忆已经可测。 */
  function ltrr() {
    const metric = typeof opts.retentionMetric === 'function' ? opts.retentionMetric : null;
    if (metric) {
      try {
        const r = metric();
        if (r && r.available === true && typeof r.score === 'number') {
          return freeze({ available: true, score: r.score, probes: r.probes,
            hit: r.hit, superseded: r.superseded, method: r.method,
            modelCalls: 0 });
        }
        return freeze({ available: false, score: null,
          reason: r && r.reason ? r.reason : 'memory-layer-not-wired',
          note: '跨周探针未到期或未接入记忆层；不伪造长期记忆分数' });
      } catch {
        return freeze({ available: false, score: null,
          reason: 'retention-probe-error', note: '探针异常，按未就绪处理' });
      }
    }
    return freeze({
      available: false, score: null,
      reason: 'memory-layer-not-wired',
      note: '需要记忆层接入后才能测量；本模块不读、不改七层记忆',
    });
  }

  function agency() {
    return freeze({
      interruptions, revocations,
      /* 有撤销即说明用户仍在掌控；有打断但未撤销也不宣称「已保护」，只报事实。 */
      userInControl: revocations > 0 || interruptions === 0,
      score: interruptions === 0 ? null
        : Number((1 - Math.min(1, revocations / Math.max(1, interruptions))).toFixed(4)),
      lateCount,
    });
  }

  function snapshot() {
    return freeze({
      pis: pis(), ltrr: ltrr(), agency: agency(),
      candidates, expected: expected.size, observed: observed.length,
      modelCalls: 0, storedText: false,
    });
  }

  function reset() {
    expected.clear();
    observed.length = 0;
    interruptions = 0;
    revocations = 0;
    lateCount = 0;
    candidates = 0;
    return freeze({ ok: true });
  }

  return freeze({ markExpected, dropExpected, observeCandidate,
    recordInterruption, recordRevocation, pis, ltrr, agency, snapshot, reset });
}

export default { createLifeMetrics, METRIC };
