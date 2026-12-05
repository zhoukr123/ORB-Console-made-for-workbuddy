/* understandingView.mjs —— 轻量理解视图（2026-12-01）
 *
 * 挂在 memoryWriteGate 旁，不另起落库路径：每条候选都带
 *   subjective（角色解读） + asOf + source；
 * 主观解读先过既有写回闸门，事实原文照常保留，认知修正另记。
 *
 * 「失约 + 解释」案例：事实「他今天没来」不删不改；
 * 解释「是临时加班，不是故意失约」作为 subjective 单独挂在理解视图里，
 * 召回时按理解匹配，但注入时仍显式区分事实与解读。
 *
 * 纯函数：零 IO、零模型、零新存储。
 */
import { checkWriteback } from "./memoryWriteGate.mjs";

const freeze = (v) => Object.freeze(v);
const str = (v) => typeof v === "string" ? v : (v == null ? "" : String(v));
const num = (v, d) => Number.isFinite(Number(v)) ? Number(v) : d;
const cap = (s, n) => str(s).length > n ? str(s).slice(0, n - 1) + "…" : str(s);

export const UNCERTAIN_HINT = "记不太清了";
export const SUBJECTIVE_MAX = 600;

/** 事实 + 理解拼成召回文本；理解只在主观解读存在时参与。 */
export function matchText(row) {
  const r = row && typeof row === "object" ? row : {};
  return [str(r.content || r.text), str(r.title), str(r.subjective)]
    .filter(Boolean).join(" ");
}

/** disputed 条目的召回乘数：降权而非删除，避免“记错了”变成硬删除。 */
export function disputedFactor(row) {
  const r = row && typeof row === "object" ? row : {};
  return (r.disputed === true || Number(r.disputed) > 0 || r.disputedAt != null) ? 0.25 : 1;
}

/**
 * 构建一条理解候选。subjective 走既有写回闸门；被拒时只丢解读，不丢事实。
 * @returns {{ok, subjective, asOf, source, matchText, gated, gateCode}}
 */
export function buildUnderstanding(candidate = {}, opts = {}) {
  const c = candidate && typeof candidate === "object" && !Array.isArray(candidate) ? candidate : {};
  const o = opts && typeof opts === "object" ? opts : {};
  const at = Number.isFinite(Number(c.asOf)) ? Number(c.asOf)
    : (Number.isFinite(Number(o.now)) ? Number(o.now) : Date.now());
  const content = cap(str(c.content || c.text || c.fact), 2000);
  const raw = cap(str(c.subjective || c.interpretation), SUBJECTIVE_MAX).trim();
  let subjective = "";
  let gated = false;
  let gateCode = "";
  if (raw) {
    const g = checkWriteback({ payload: { text: raw }, provenance: { source: str(c.source) || "local" } });
    if (g.ok) subjective = raw;
    else { gated = true; gateCode = g.code; }
  }
  const source = str(c.source || o.source || "local").slice(0, 80) || "local";
  return freeze({
    ok: true,
    subjective,
    asOf: at,
    source,
    fact: content,
    matchText: [content, str(c.title), subjective].filter(Boolean).join(" "),
    gated,
    gateCode,
    uncertainHint: UNCERTAIN_HINT,
  });
}

export default {
  UNCERTAIN_HINT, SUBJECTIVE_MAX,
  buildUnderstanding, matchText, disputedFactor,
};
