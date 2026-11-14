/* M6 recallIndex —— BM25 + 时间窗本地召回（构建期内建，零外部依赖）。
 *
 * 机制借自 N.E.K.O 的 recall_memory，但只落纯 JS 本地实现，不引向量库、不联网：
 *   BM25 词项打分 → 时间窗过滤 → 新鲜度排名与词项排名做 RRF 融合 → 注入门槛
 *   → 防重复语料（最近注入过的不再重复塞进上下文）。
 *
 * 两条对外承诺：
 *   · 「另有 N 条未注入」可查，但未命中门槛的**内容一个字都不出模块**，只给数量；
 *   · 零模型调用：召回是纯计算，判断要不要召回由 timingGate 负责，不在本模块里调模型。
 */

export const REFUSE = Object.freeze({ BAD_INPUT: 'bad-input' });

/* 遗忘曲线：召回排序里的「新鲜度」不再只看到期时间，而是按艾宾浩斯保持率逐时间衰减，
   被召回过的条目稳定度上升（见 memoryDecay.mjs）。仍零模型、零 IO。 */
import { retentionOf } from "./memoryDecay.mjs";

/* 中文没有空格：单字 + 相邻二元组当词项，英文/数字按词切。不引分词库。 */
export function tokenize(text) {
  const s = String(text == null ? '' : text).toLowerCase();
  const out = [];
  for (const m of s.matchAll(/[a-z0-9_]+/g)) out.push(m[0]);
  for (const m of s.matchAll(/[\u3400-\u9fff]+/g)) {
    const run = m[0];
    for (let i = 0; i < run.length; i++) {
      out.push(run[i]);
      if (i + 1 < run.length) out.push(run.slice(i, i + 2));
    }
  }
  return out;
}

const K1 = 1.5;
const B = 0.75;
const RRF_K = 60;

export function createRecallIndex(opts = {}) {
  const docs = [];
  const usedAt = new Map();            // 防重复语料：docId -> 最近注入时刻
  const hits = new Map();              // 召回次数：遗忘曲线里的强化量 r（不写盘）
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  const minScore = Number.isFinite(Number(opts.minScore)) ? Number(opts.minScore) : 0.35;
  const windowMs = Math.max(1, Number.isFinite(Number(opts.windowMs)) ? Number(opts.windowMs) : 30 * 24 * 3600 * 1000);
  const cooldownMs = Math.max(0, Number.isFinite(Number(opts.cooldownMs)) ? Number(opts.cooldownMs) : 10 * 60 * 1000);
  let seq = 0;
  let withheld = 0;
  let expired = 0;
  let repeated = 0;
  let modelCalls = 0;                 // 恒 0

  function add(input = {}) {
    const o = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const text = typeof o.text === 'string' ? o.text.trim() : '';
    if (!text) return Object.freeze({ ok: false, code: REFUSE.BAD_INPUT, reason: 'text 不能为空' });
    seq += 1;
    const id = typeof o.id === 'string' && o.id ? o.id : 'doc-' + seq;
    const at = Number.isFinite(Number(o.at)) ? Number(o.at) : clock();
    const d = Object.freeze({
      id, text, at,
      source: typeof o.source === 'string' ? o.source : '',
      untrusted: o.untrusted === true,
      terms: Object.freeze(tokenize(text)),
    });
    docs.push(d);
    return Object.freeze({ ok: true, id, terms: d.terms.length });
  }

  function bm25(queryTerms) {
    const inWindow = docs.filter((d) => clock() - d.at <= windowMs);
    expired = docs.length - inWindow.length;
    const N = inWindow.length;
    if (!N) return [];
    const avgdl = inWindow.reduce((s, d) => s + d.terms.length, 0) / N || 1;
    const df = new Map();
    for (const t of new Set(queryTerms)) {
      df.set(t, inWindow.filter((d) => d.terms.includes(t)).length);
    }
    return inWindow.map((d) => {
      let score = 0;
      const tf = new Map();
      for (const t of d.terms) tf.set(t, (tf.get(t) || 0) + 1);
      for (const [t, n] of df) {
        if (!n) continue;
        const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
        const f = tf.get(t) || 0;
        score += idf * (f * (K1 + 1)) / (f + K1 * (1 - B + B * d.terms.length / avgdl));
      }
      return { doc: d, score };
    }).sort((a, b) => b.score - a.score);
  }

  /* RRF 融合两套排名：词项相关度 + 时间新鲜度。分数只用于排序，不直接当内容输出。
     时间那一半换成遗忘曲线保持率：同样「旧」，被反复召回过的条目掉得慢，从不被用的掉得快。 */
  function fuse(bm, queryTerms, now = clock()) {
    const byTime = [...bm].sort((a, b) => b.doc.at - a.doc.at);
    const rrf = new Map();
    bm.forEach((x, i) => rrf.set(x.doc.id, (rrf.get(x.doc.id) || 0) + 1 / (RRF_K + i + 1)));
    byTime.forEach((x, i) => rrf.set(x.doc.id, (rrf.get(x.doc.id) || 0) + 1 / (RRF_K + i + 1)));
    const maxRrf = 2 / (RRF_K + 1);
    return bm.map((x) => {
      const ret = retentionOf({
        at: x.doc.at, now, hits: hits.get(x.doc.id) || 0, kind: x.doc.source || 'episodic',
      });
      const base = (rrf.get(x.doc.id) || 0) / maxRrf;
      return {
        doc: x.doc,
        bm25: x.score,
        rrf: rrf.get(x.doc.id) || 0,
        /* 0.55 是「相关度不能被遗忘翻盘」的下限：掉到 0 也只是回到 55%，不会凭新旧反超。 */
        norm: base * (0.55 + 0.45 * ret.r),
        decay: ret.r,
        tier: ret.tier,
        overlap: queryTerms.filter((t) => x.doc.terms.includes(t)).length,
      };
    }).sort((a, b) => b.norm - a.norm);
  }

  function recall(query, opts2 = {}) {
    const o = opts2 && typeof opts2 === 'object' ? opts2 : {};
    const q = tokenize(query);
    /* 空查询不该退化成「把全部记忆列出来」：fail-closed，只回数量。 */
    if (!q.length) {
      return Object.freeze({
        ok: true, injected: Object.freeze([]), withheld: docs.length,
        repeated: 0, expired, queryTerms: 0, modelCalls,
        hint: docs.length ? '另有 ' + docs.length + ' 条未注入' : '',
      });
    }
    const k = Math.max(1, Number.isFinite(Number(o.k)) ? Number(o.k) : 3);
    const gate = Number.isFinite(Number(o.minScore)) ? Number(o.minScore) : minScore;
    const now = clock();
    const ranked = fuse(bm25(q), q, now);
    const candidates = [];
    let repeatedSkipped = 0;
    /* 必须遍历全部候选再截断：命中 k 条就 break 会让「另有 N 条未注入」统计缺一块，
       对外承诺就成了假数字。 */
    for (const r of ranked) {
      const cooled = now - (usedAt.get(r.doc.id) ?? -Infinity) >= cooldownMs;
      if (r.norm < gate || (q.length && r.overlap === 0)) continue;
      if (!cooled) { repeatedSkipped += 1; repeated += 1; continue; }
      candidates.push(r);
    }
    const picked = candidates.slice(0, k);
    for (const r of picked) {
      usedAt.set(r.doc.id, now);
      /* 召回即强化：同一条被用过，稳定度上升，下次更慢掉出去（艾宾浩斯复习效应）。 */
      hits.set(r.doc.id, (hits.get(r.doc.id) || 0) + 1);
    }
    /* 未注入 = 窗口内全部候选减去真正带出去的：含被门槛挡下、被 k 截断、被防重复压下的。 */
    withheld = ranked.length - picked.length;
    /* 只把命中门槛的条目内容带出去；被压下的只给数量。 */
    return Object.freeze({
      ok: true,
      injected: Object.freeze(picked.map((r) => Object.freeze({
        id: r.doc.id, text: r.doc.text, source: r.doc.source,
        untrusted: r.doc.untrusted, score: Number(r.norm.toFixed(4)),
        /* 保持率是排序依据的一部分，对调用方可解释；内容仍只出命中的那些。 */
        retained: Number((r.decay == null ? 1 : r.decay).toFixed(4)),
        tier: String(r.tier || ''),
      }))),
      withheld,
      repeated: repeatedSkipped,
      expired,
      queryTerms: q.length,
      modelCalls,
      hint: withheld > 0 ? '另有 ' + withheld + ' 条未注入' : '',
    });
  }

  /* 状态总览用：只给数量与配置，不泄露任何未注入文档内容。 */
  function summary() {
    return Object.freeze({
      indexed: docs.length, withheld, expired, repeated,
      windowMs, minScore, modelCalls,
      antiRepetitionTracked: usedAt.size,
      /* 遗忘曲线是否生效：有被强化过的条目数 + 曲线口径。 */
      decay: Object.freeze({ curve: 'ebbinghaus+power', reinforced: hits.size, modelCalls: 0 }),
    });
  }

  return Object.freeze({ add, recall, summary, tokenize });
}

export default { createRecallIndex, tokenize, REFUSE };
