/* memoryCorrection.mjs —— 确定性纠错通道（2026-12-01）
 *
 * 用户明确说「你记错了」时，不靠模型猜：
 *   · 识别显式纠错；
 *   · 在候选记忆里按「事实 + 理解」文本相似度找目标；
 *   · 返回 disputed 清单让前端走既有 memory-update 标 disputed；
 *   · 召回侧降权；若仍被问到，让角色说「记不太清了」，不硬编。
 *
 * 纯函数：零 IO、零模型、零写盘。
 */
import { tokenize } from "./contextStore.mjs";
import { matchText, disputedFactor, UNCERTAIN_HINT } from "./understandingView.mjs";

const freeze = (v) => Object.freeze(v);
const str = (v) => typeof v === "string" ? v : (v == null ? "" : String(v));

/* 刻意小、可审计：只收明确纠错说法，不把「不对吧」这种含糊语气当事实改写。 */
export const CORRECTION_RE = /(?:你|刚才|之前|记忆里|上面)?(?:记错了|记错|记的不对|说错了|搞错了|纠正一下)/;
export const MIN_SCORE = 0.12;
export const MAX_TARGETS = 3;

export function detectCorrection(text) {
  const s = str(text).slice(0, 500);
  const m = CORRECTION_RE.exec(s);
  if (!m) return freeze({ ok: false, code: "no-correction", reason: "未出现明确纠错说法" });
  const remainder = (s.slice(0, m.index) + " " + s.slice(m.index + m[0].length)).trim();
  return freeze({
    ok: true,
    code: "explicit-correction",
    phrase: m[0],
    targetHint: remainder.slice(0, 200),
    reason: "用户明确纠错，目标条目标 disputed 并从召回降权",
  });
}

/** 按理解视图文本匹配纠错目标；返回给前端的只是待标记清单，不写盘。 */
export function planCorrection(text, rows = [], opts = {}) {
  const d = detectCorrection(text);
  if (!d.ok) return freeze({ ok: false, ...d, disputed: [], hint: UNCERTAIN_HINT, writes: 0 });
  const o = opts && typeof opts === "object" ? opts : {};
  const min = Number.isFinite(Number(o.minScore)) ? Number(o.minScore) : MIN_SCORE;
  const max = Math.max(1, Math.min(8, Math.floor(Number(o.maxTargets) || MAX_TARGETS)));
  const qTokens = tokenize(d.targetHint || text);
  const list = Array.isArray(rows) ? rows : [];
  const scored = [];
  for (const r of list) {
    if (!r || typeof r !== "object") continue;
    if (r.isCurrent === false || r.tombstone === true || r.superseded === true) continue;
    const hay = new Set(tokenize(matchText(r)));
    let hit = 0;
    for (const t of qTokens) if (hay.has(t)) hit += 1;
    const score = hit / Math.max(1, qTokens.length);
    if (score < min) continue;
    scored.push({ r, score });
  }
  scored.sort((a, b) => b.score - a.score || str(b.r.id).localeCompare(str(a.r.id)));
  const disputed = freeze(scored.slice(0, max).map(({ r, score }) => freeze({
    id: String(r.id || ""),
    level: String(r.level || ""),
    text: str(r.text || r.content).slice(0, 200),
    subjective: str(r.subjective).slice(0, 200),
    score: Number(score.toFixed(4)),
    factor: disputedFactor(r),
  })).filter((x) => x.id));
  return freeze({
    ok: disputed.length > 0,
    code: disputed.length ? "disputed" : "no-target",
    phrase: d.phrase,
    targetHint: d.targetHint,
    reason: disputed.length ? d.reason : "纠错说法已识别，但没有匹配到可标记的当前记忆",
    disputed,
    hint: UNCERTAIN_HINT,
    writes: 0,
    needsMemoryUpdate: disputed.length > 0,
  });
}

export default {
  CORRECTION_RE, MIN_SCORE, MAX_TARGETS,
  detectCorrection, planCorrection,
};
