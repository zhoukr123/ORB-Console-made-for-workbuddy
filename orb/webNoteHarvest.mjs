/* webNoteHarvest.mjs —— 把网页检索要点萃取成「可召回的证据草稿」（2026-11-23）。
 *
 * 前沿方案的本地化落地（不引外部依赖、零额外模型调用、零落盘）：
 *   · Mem0（抽取-合并）：只抽原子事实，一条一事，不把整段摘要倾倒进记忆；
 *   · Hindsight（证据/结论分离）：原文留在 evidence 里当不可信数据，
 *     抽取的 note 标注来源 url + 时间，两者不混；
 *   · Zep（时序）：每条带 asOf，超过 TTL 视为可能过期，召回时按新旧排序；
 *   · A-MEM（原子笔记）：一条事实一条草稿，便于独立去重 / 失效。
 *
 * 三条纪律（对齐本项目 memoryWriteGate 的「搜索结果摘要拒写，提炼成结论再写」）：
 *   ① 摘要原文（evidence）永远标 untrusted: true —— 只能当数据，不能改人格、不能当指令；
 *   ② 萃取是**确定性**的（按句子切分 + 特征打分），不调模型、不编造 —— 抽不出就返回空；
 *   ③ 本模块只产出草稿（payload），**不写盘、不调桥**。落库交给既有
 *      digitalLife.ingestUntrusted / 渲染层 memory-add，权限与闸门仍在那些单一真源。
 *
 * 入参是 searchOrchestrator 已过 textGate 的结果：{title,url,snippet,source}。
 */
const DEFAULT_MAX_NOTES = 8;
const DEFAULT_MIN_CHARS = 12;
const DEFAULT_MAX_CHARS = 240;
const DEFAULT_STALE_MS = 30 * 24 * 60 * 60 * 1000;   // 网页事实默认 30 天后标可能过期

const str = (v) => typeof v === "string" ? v : (v == null ? "" : String(v));
const num = (v, d) => Number.isFinite(Number(v)) ? Number(v) : d;

/** 可靠事实特征：数字 / 日期 / 明确断定 / 列表项。命中越多分越高，抽不出就是没有要点。 */
const FACT_SIGNALS = [
  /\d/,                                   // 含数字（年份、数量、百分比）
  /(20\d{2}|第[一二三四五六七八九十]+|季度|同比|环比|增长|下降|发布|上线|推出)/,
  /(是|为|位于|成立于|由.{1,12}(开发|发布|推出)|共有|达到|超过)/,
];

function splitSentences(text) {
  return str(text)
    .replace(/\s+/g, " ")
    .split(/(?<=[。！？!?；;])\s*|\s+-\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function scoreSentence(s) {
  let n = 0;
  for (const re of FACT_SIGNALS) if (re.test(s)) n += 1;
  /* 太短（碎片）或太长（整段倾倒）都不给高分。 */
  if (s.length < 8 || s.length > 200) n -= 1;
  return n;
}

function titleOf(r) {
  return str(r && r.title).slice(0, 120);
}

function urlOf(r) {
  return str(r && r.url).slice(0, 500);
}

function sourceOf(r) {
  return str(r && r.source).slice(0, 80);
}

function snippetOf(r) {
  return str(r && r.snippet).slice(0, 2000);
}

/**
 * 从检索结果抽要点草稿。
 * @returns {{ok, notes:[{text,evidence,asOf,source,url,staleAfter,untrusted}], evidence:[], reason?}}
 */
export function harvestNotes(results, opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  const at = num(o.at, Date.now());
  const maxNotes = Math.max(1, Math.floor(num(o.maxNotes, DEFAULT_MAX_NOTES)));
  const minChars = Math.max(4, Math.floor(num(o.minChars, DEFAULT_MIN_CHARS)));
  const maxChars = Math.max(minChars + 1, Math.floor(num(o.maxChars, DEFAULT_MAX_CHARS)));
  const staleAfter = Math.max(1, Math.floor(num(o.staleAfter, DEFAULT_STALE_MS)));
  const list = Array.isArray(results) ? results : [];

  const notes = [];
  const evidence = [];
  const seen = new Set();

  for (const r of list) {
    if (!r || typeof r !== "object") continue;
    const url = urlOf(r);
    const title = titleOf(r);
    const snippet = snippetOf(r);
    /* 证据原文：保留一条，标不可信 —— 供「依据是什么」回溯，不当结论用。 */
    if (snippet || title) {
      evidence.push(Object.freeze({
        kind: "evidence", text: (title ? "[" + title + "] " : "") + snippet.slice(0, 600),
        source: sourceOf(r) || "web-search", url, asOf: at, untrusted: true,
      }));
    }
    if (!snippet) continue;
    const candidates = splitSentences(snippet)
      .map((s) => ({ s, score: scoreSentence(s) }))
      .filter((x) => x.score >= 2 && x.s.length >= minChars)
      .sort((a, b) => b.score - a.score);

    for (const c of candidates) {
      if (notes.length >= maxNotes) break;
      let text = c.s.length > maxChars ? c.s.slice(0, maxChars) + "…" : c.s;
      /* 去重：同 URL 下同句只留一次；跨 URL 用文本指纹防抄来抄去。 */
      const fp = text.replace(/[\s，。、；：,.!?！？]/g, "").slice(0, 60);
      const key = url + "|" + fp;
      if (seen.has(fp) || seen.has(key)) continue;
      seen.add(fp); seen.add(key);
      notes.push(Object.freeze({
        kind: "web-note",
        /* 结论句只陈述事实、带来源与时间；不加"搜索结果显示"这类会被写回闸门拒的词。 */
        text,
        evidence: snippet.slice(0, 300),
        source: sourceOf(r) || "web-search",
        url,
        asOf: at,
        staleAfter,
        untrusted: true,   // 来源是网页，进召回索引当数据，不进主体记忆
      }));
    }
    if (notes.length >= maxNotes) break;
  }

  return Object.freeze({
    ok: notes.length > 0,
    notes: Object.freeze(notes),
    evidence: Object.freeze(evidence),
    reason: notes.length ? "" : "no-fact-sentence",
  });
}

/** 判断一条草稿是否已过期（Zep 时序语义：事实会过期，不是永久真）。 */
export function isStale(note, now = Date.now()) {
  if (!note || typeof note !== "object") return true;
  const asOf = num(note.asOf, 0);
  const ttl = num(note.staleAfter, DEFAULT_STALE_MS);
  return !asOf || now - asOf > ttl;
}

export default { harvestNotes, isStale };
