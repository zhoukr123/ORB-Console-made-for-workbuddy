/* 检索结果内容抽检（讲义 P0-2，2026-11-17）
 *
 * 施嘉伟的教训：命中数正常 ≠ 内容可用。PDF 解析失败会把原始字节写进库，
 * 结构层只看"有没有命中"就会放过。本模块只做确定性内容抽检：
 *   · 可打印字符比例、替换字符比例、控制字符比例、最小可读长度；
 *   · 不调用模型、不发请求、不翻正文进上下文；
 *   · 判定失败要给固定 reasonCode，由调用方转成 degraded 回执。
 */
export const CODE = "content-unreadable";

const PRINTABLE = /[\p{L}\p{N}\p{P}\p{Zs}]/u;
const MIN_LEN = 8;

function ratio(n, d) { return d > 0 ? n / d : 0; }
const str = (v) => String(v == null ? "" : v);

/** 对一段候选正文做内容级抽检。空串交给调用方按"无结果"处理，不在这里误报。 */
export function inspectText(value) {
  const s = str(value);
  const len = s.length;
  let printable = 0, replacement = 0, control = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (ch === "\uFFFD") replacement += 1;
    else if ((cp < 32 && ch !== "\n" && ch !== "\r" && ch !== "\t") || cp === 127) control += 1;
    else if (PRINTABLE.test(ch)) printable += 1;
  }
  const pr = ratio(printable, len);
  const rr = ratio(replacement, len);
  const cr = ratio(control, len);
  const ok = len < MIN_LEN || (pr >= 0.70 && rr <= 0.02 && cr <= 0.05);
  return Object.freeze({
    ok,
    code: ok ? "" : CODE,
    length: len,
    printableRatio: Math.round(pr * 1000) / 1000,
    replacementRatio: Math.round(rr * 1000) / 1000,
    controlRatio: Math.round(cr * 1000) / 1000,
    reason: ok ? "" : "正文可打印字符不足或含解析失败字节",
  });
}

/** 检查一条检索结果：标题与摘要任一不可用就判该条不可用。 */
export function inspectItem(item) {
  if (!item || typeof item !== "object") return inspectText("");
  const title = inspectText(item.title);
  const snippet = inspectText(item.snippet == null ? item.summary : item.snippet);
  const ok = title.ok && snippet.ok;
  return Object.freeze({
    ok,
    code: ok ? "" : CODE,
    title,
    snippet,
  });
}

/** 批量抽检：只要有一条不可用就整组判失败，避免把"半坏"的资料喂给模型。 */
export function filterResults(results) {
  const arr = Array.isArray(results) ? results : [];
  const bad = [];
  arr.forEach((r, i) => {
    const c = inspectItem(r);
    if (!c.ok) bad.push({ index: i, title: c.title.code, snippet: c.snippet.code });
  });
  return Object.freeze({
    ok: bad.length === 0,
    code: bad.length ? CODE : "",
    results: bad.length ? [] : arr.slice(),
    rejected: Object.freeze(bad),
  });
}

/** 把抽检结果贴到 provider schema 上；后续 normalizeL4 会保留这个 reasonCode。 */
export function applyToResult(res) {
  const src = res && typeof res === "object" ? res : {};
  if (src.ok !== true) return src;
  const qc = filterResults(src.results);
  if (qc.ok) return src;
  return { ...src, ok: false, degraded: true, reasonCode: CODE, results: [], contentCheck: qc };
}

/** L4 边界调用名：语义与 applyToResult 相同，只是让接线点一眼看得出在哪一层。 */
export const applyToL4 = applyToResult;
