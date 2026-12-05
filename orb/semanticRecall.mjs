/* 语义召回增强（concept-level recall）—— 补上「换个说法就找不到」的缺口。
 *
 * 诚实边界（最重要）：这里**不是**稠密向量语义嵌入，也不宣称是。
 * 之前方案 B 交付文档里写死了「字符 tf 余弦不是语义嵌入，同义词召回仍受限」，
 * 本模块解决的是其中**可用纯 JS 解决的一半**：
 *   · 内置概念组 / 同义映射（中英、缩写、上下位），把查询扩展成概念词再召回；
 *   · 结构化字段加权（level / title / 时态当前版本），而不是只看正文字符重合；
 *   · 时态一致性：superseded / tombstone / 过期版本降权，不让旧设定抢当前设定的位。
 * 真正需要 embedding 的部分（跨语言近义、隐喻、长句语义）**留可插拔接口 embedFn**：
 *   宿主注入才启用向量通道，未注入时 method 恒为 'concept-lexical'，
 *   并在结果里明确 `embedding:false / semanticEmbedding:false`，不做假宣称。
 *
 * 零外部依赖、零 IO、零模型调用（除非宿主显式注入 embedFn 且自行承担其成本）。
 */
import { tokenize } from './recallIndex.mjs';
/* 心境一致性检索 + 去偏（2026-11-13）：情绪会偏置「先想起哪条」，但必须设上限，
   否则越低落越只想起低落的事（反刍）。偏置量 ±14%，永远压不过相关度。 */
import { valenceOf, moodDelta, debias } from './moodCongruence.mjs';

const freeze = (v) => Object.freeze(v);
const clamp01 = (v) => Math.min(1, Math.max(0, Number(v) || 0));

/* 概念组：同一组内的词视为同一概念。刻意小而可审计，不做「大而全词表」的假象。
   组内词都是小写；中文按原样。新增概念必须显式登记，未知词原样保留。 */
export const CONCEPTS = Object.freeze([
  Object.freeze(['简体中文', '中文', '汉语', '华语', 'zh', 'zh-cn', 'chinese']),
  Object.freeze(['英文', '英语', 'en', 'english']),
  Object.freeze(['深色', '暗色', '夜间模式', 'dark', 'darkmode', '黑夜']),
  Object.freeze(['浅色', '亮色', 'light', '日间']),
  Object.freeze(['主题', '皮肤', '配色', 'theme', 'skin']),
  Object.freeze(['字体', '字号', 'font', 'typeface']),
  Object.freeze(['伙伴', '陪伴', ' companion', '数字生命', 'digital life']),
  Object.freeze(['助理', '助手', 'assistant', 'agent']),
  Object.freeze(['只读', '强制只读', '默认受限', '逐项授权', 'readonly', 'read-only', '不写入']),
  Object.freeze(['记忆', '回想', 'remember', 'memory', 'recall']),
  Object.freeze(['隐私', '私密', '敏感', 'privacy', 'sensitive']),
  Object.freeze(['模型', '大模型', 'llm', 'model', 'gpt']),
  Object.freeze(['接口', 'api', '端点', 'endpoint']),
  Object.freeze(['密钥', 'key', 'apikey', 'token', '凭证']),
  Object.freeze(['任务', 'job', 'task', '派发', 'dispatch']),
  Object.freeze(['文件', '文档', 'file', 'doc', 'document']),
]);

const CONCEPT_INDEX = (() => {
  const m = new Map();
  CONCEPTS.forEach((group, gi) => group.forEach((w) => {
    const k = String(w).trim().toLowerCase();
    if (k && !m.has(k)) m.set(k, gi);
  }));
  return m;
})();

/** 概念扩展：返回原词 + 同组概念词 + 概念 id。未知词原样保留。 */
export function expandConcepts(query) {
  const s = String(query == null ? '' : query).toLowerCase();
  const terms = tokenize(s);
  const groups = new Set();
  const expanded = new Set(terms);
  for (const raw of CONCEPTS) {
    for (const w of raw) {
      const k = String(w).trim().toLowerCase();
      if (k && s.includes(k)) {
        const gi = CONCEPT_INDEX.get(k);
        if (gi != null) groups.add(gi);
        for (const v of CONCEPTS[gi]) expanded.add(String(v).trim().toLowerCase());
      }
    }
  }
  return freeze({
    terms: freeze([...new Set(terms)]),
    expanded: freeze([...expanded]),
    conceptGroups: freeze([...groups]),
    conceptHits: groups.size,
  });
}

/* 字段权重：结构化字段比正文更可信。这里是确定性参数，不是学出来的权重。 */
const FIELD_W = Object.freeze({ title: 1.6, subjective: 1.2, level: 0.8, text: 1.0 });

export function createSemanticRecall(opts = {}) {
  const embedFn = typeof opts.embedFn === 'function' ? opts.embedFn : null;
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  const maxItems = Math.max(1, Number(opts.maxItems) || 5);
  let calls = 0;

  /** 时态一致性权重：当前版本 1.0，过期 / 被取代 / 墓碑直接排除。 */
  function temporalFactor(doc, at) {
    const d = doc && typeof doc === 'object' ? doc : {};
    if (d.tombstone === true || d.superseded === true || d.status === 'superseded') return 0;
    if (d.isCurrent === false) return 0;
    if (d.validTo != null && Number(d.validTo) < Number(at)) return 0;
    let w = 1;
    if (d.untrusted === true || d.trusted === false) w *= 0.35;   // 不可信资料降权，不排除（仍可召回但不抢位）
    /* 用户明确纠错过的条目：降权不删除，避免「记错了」变成硬丢失。 */
    if (d.disputed === true || Number(d.disputed) > 0 || d.disputedAt != null) w *= 0.25;
    return w;
  }

  function lexicalScore(doc, exp) {
    const d = doc && typeof doc === 'object' ? doc : {};
    const title = String(d.title == null ? '' : d.title).toLowerCase();
    const level = String(d.level == null ? '' : d.level).toLowerCase();
    const text = String(d.text == null ? '' : d.text).toLowerCase();
    const subjective = String(d.subjective == null ? '' : d.subjective).toLowerCase();
    let score = 0;
    for (const t of exp.expanded) {
      if (!t) continue;
      if (title.includes(t)) score += FIELD_W.title;
      if (subjective.includes(t)) score += FIELD_W.subjective;
      if (level.includes(t)) score += FIELD_W.level;
      if (text.includes(t)) score += FIELD_W.text;
    }
    /* 概念命中额外加权：解决「汉语」查不到「简体中文」这类同义缺口。 */
    score += exp.conceptHits * 0.5;
    return score;
  }

  function cosine(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return 0;
    let dot = 0, na = 0, nb = 0;
    for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
    return na && nb ? dot / Math.sqrt(na * nb) : 0;
  }

  /* 遗忘曲线的调制项：doc 自带 retention（memoryView 算好的艾宾浩斯保持率）就用它，
     没有就按 1（不衰减）—— 记忆库之外来的语料（临时 doc）不该被凭空打折。
     **下限 0.62**：相关度不能被「新旧」翻盘。掉到 0 也只是回到 62%，
     一条刚写下的无关话术永远压不过一条久远的准确记忆。 */
  function decayFactor(doc) {
    const r = doc && Number(doc.retention);
    if (!Number.isFinite(r)) return 1;
    return 0.62 + 0.38 * Math.max(0, Math.min(1, r));
  }

  /**
   * 召回。docs 由宿主传入（本模块不读记忆库）。
   * embedFn 未注入时 method='concept-lexical' 且 semanticEmbedding:false —— 不假装向量。
   */
  function recall(query, docs = [], opts2 = {}) {
    const o = opts2 && typeof opts2 === 'object' ? opts2 : {};
    const at = Number.isFinite(Number(o.at)) ? Number(o.at) : clock();
    const exp = expandConcepts(query);
    const src = Array.isArray(docs) ? docs : [];
    const k = Math.max(1, Number(o.k) || maxItems);
    calls += 1;

    /* 心境一致性：只有宿主显式给了 mood 才算，否则完全不介入（默认零偏置）。 */
    const mood = (o.mood && typeof o.mood === 'object') ? o.mood : null;
    const rows = [];
    for (const d of src) {
      const tf = temporalFactor(d, at);
      if (!tf) continue;
      const lex = lexicalScore(d, exp);
      const df = decayFactor(d);
      const mv = mood ? valenceOf(String((d && d.text) || '')).v : 0;
      const md = mood ? moodDelta(mv, mood) : 1;
      rows.push({ doc: d, lex, tf, df, md, moodValence: mv, final: lex * tf * df * md });
    }

    let method = 'concept-lexical';
    let semanticEmbedding = false;
    /* 宿主显式注入 embedFn 才启用向量通道；异常一律降级到概念层，不静默当成功。 */
    if (embedFn && o.useEmbedding === true) {
      try {
        const qv = embedFn(String(query || ''));
        if (Array.isArray(qv) && qv.length) {
          method = 'concept-lexical+embedding';
          semanticEmbedding = true;
          for (const r of rows) {
            const dv = embedFn(String((r.doc && r.doc.subjective ? r.doc.subjective + ' ' : '')
              + (r.doc && r.doc.text || '')));
            r.emb = Array.isArray(dv) ? cosine(qv, dv) : 0;
            r.lex += clamp01(r.emb) * 2;
            r.final = r.lex * r.tf * r.df;
          }
        }
      } catch { method = 'concept-lexical'; semanticEmbedding = false; }
    }

    rows.sort((a, b) => (b.final) - (a.final) || String(b.doc.id).localeCompare(String(a.doc.id)));
    const minScore = Number.isFinite(Number(o.minScore)) ? Number(o.minScore) : 0.5;
    const cands = rows.filter((r) => r.final >= minScore).map((r) => ({
      r, id: String((r.doc && r.doc.id) || ''), score: r.final, moodValence: r.moodValence,
    }));
    /* 情绪强度过高时必须去偏：掺一条反向记忆，别让检索把人锁死在同一情绪里。 */
    const db = mood ? debias(cands.slice(0, k), cands, mood) : null;
    const picked = db && db.applied ? db.picked.map((x) => x.r) : cands.slice(0, k).map((x) => x.r);
    return freeze({
      ok: true,
      injected: freeze(picked.map((r) => freeze({
        id: String((r.doc && r.doc.id) || ''),
        text: (() => {
          const fact = String((r.doc && r.doc.text) || '');
          const subject = String((r.doc && r.doc.subjective) || '');
          return (subject ? fact + "（理解：" + subject + "）" : fact).slice(0, 400);
        })(),
        level: String((r.doc && r.doc.level) || ''),
        disputed: r.doc && (r.doc.disputed === true || Number(r.doc.disputed) > 0 || r.doc.disputedAt != null),
        /* score 含遗忘调制；retained 单列保持率，方便调用方解释「为什么这条排后面」。 */
        score: Number(r.final.toFixed(4)),
        retained: Number(r.df.toFixed(4)),
        retention: Number.isFinite(Number(r.doc && r.doc.retention))
          ? Number(Number(r.doc.retention).toFixed(4)) : null,
        tier: String((r.doc && r.doc.tier) || ''),
      }))),
      withheld: Math.max(0, rows.length - picked.length),
      conceptGroups: exp.conceptGroups,
      conceptHits: exp.conceptHits,
      method,
      embedding: semanticEmbedding,
      semanticEmbedding,
      /* 心境一致性是否介入、是否去偏、换掉了哪一条：可核对，不藏。 */
      moodBias: mood
        ? Object.freeze({
          applied: true,
          intensity: Number(mood.intensity) || 0,
          valence: Number(mood.valence) || 0,
          debiased: !!(db && db.applied),
          swapped: db && db.swapped ? db.swapped : null,
        })
        : Object.freeze({ applied: false }),
      /* 遗忘曲线才是本模块「越老越难召回」的那一半，明确写出来免得以后又当成没有。 */
      decay: Object.freeze({
        curve: 'ebbinghaus+power', applied: true, floor: 0.62, modelCalls: 0,
      }),
      /* 明确否认：不是稠密向量语义检索。 */
      note: semanticEmbedding
        ? '概念层 + 宿主注入的 embedding 混合 + 遗忘曲线调制；embedding 由宿主提供并承担成本'
        : '概念词扩展 + 字段加权 + 时态一致性 + 遗忘曲线调制，非稠密向量语义嵌入',
      temporalFiltered: src.length - rows.length,
      modelCalls: 0,
      pureJs: !semanticEmbedding,
    });
  }

  function snapshot() {
    return freeze({ ok: true, calls, concepts: CONCEPTS.length,
      embeddingWired: !!embedFn, defaultMethod: 'concept-lexical',
      semanticEmbeddingByDefault: false,
      decay: freeze({ curve: 'ebbinghaus+power', applied: true, floor: 0.62 }),
      modelCalls: 0, writes: 0 });
  }

  return freeze({ recall, expandConcepts, snapshot });
}

export default { createSemanticRecall, expandConcepts, CONCEPTS };
