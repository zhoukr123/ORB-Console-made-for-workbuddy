/* memoryWriteRouter.mjs —— 分层写回决策器（2026-12-01）
 *
 * 补上此前缺的最后一截：草稿/提炼结果不再由调用方随口指定 level，也不再
 * 一律倒成 fact。这里按「来源 + 内容信号」决定进哪一层、重要度多少、要不要拒写。
 *
 * 纪律（与 memoryLayering.mjs 同源，不另起一套）：
 *   ① 纯函数、零 IO、零模型调用，bridge 与面板共用同一份判定；
 *   ② 外部网页事实（untrusted）只能落 fact，永远不能冒充 user / soul / rules；
 *   ③ soul / rules 绝不自动写，只出待确认提案，写入层降级为 fact；
 *   ④ 写回规模与一次性内容仍过 memoryWriteGate，拒写要带可读理由；
 *   ⑤ 本模块只产出「写回计划」，不碰记忆库，落库仍走既有 memory-add 通道。
 */
import { checkWriteback } from "./memoryWriteGate.mjs";
import {
  LEVELS, HUMAN_ONLY_LEVELS, CODE,
  validateProposal, routeDeterministic,
} from "./memoryLayering.mjs";
import { buildUnderstanding as buildUnderstandingView } from "./understandingView.mjs";

const freeze = (v) => Object.freeze(v);

export { LEVELS };
export const WEB_SAFE_LEVELS = freeze(["fact"]);

/* 与 contextStore 的结构化摘要分类同名映射（contextStore 保持零 import，故这里同步一份）。 */
export const CONTEXT_LEVELS = freeze({
  "偏好/纠正": "user",
  "决策/结论": "fact",
  "未完/下一步": "topic",
  "文件/链接": "project",
  "关键事实": "fact",
});

const INFER = freeze([
  ["user", /(记住|记着|偏好|喜欢|不喜欢|讨厌|习惯|我在用|我一直|以后都|请以后|不要默认)/],
  ["soul", /(人格|语气|口吻|说话方式|表现得像|persona|assistant should)/i],
  ["rules", /(原则|准则|必须|不得|永远|始终|禁止|一律|绝不|不可再)/],
  ["lesson", /(踩坑|教训|失败|报错|修法|修复|原因是|不要再用|改回|别再)/],
  ["topic", /(正在|进行中|待办|下一步|接下来|目标|计划|挂起|未完成|回头再)/],
  ["project", /(项目|仓库|工程|路径|文件|配置|部署|orb|bridge\.mjs|package\.json|\.mjs|\.js|\.json)/i],
]);

const num = (v, d) => Number.isFinite(Number(v)) ? Number(v) : d;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, num(v, lo)));
const str = (v) => typeof v === "string" ? v : (v == null ? "" : String(v));
const cap = (s, n) => str(s).length > n ? str(s).slice(0, n - 1) + "…" : str(s);

function textOf(input) {
  const o = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  for (const k of ["content", "text", "note", "summary", "body"]) {
    if (typeof o[k] === "string" && o[k].trim()) return o[k].trim();
  }
  return "";
}

function proposedLevel(text, input) {
  const kind = str(input.kind).toLowerCase();
  const hard = routeDeterministic(kind, {
    sourceRef: str(input.source_ref || input.url),
    level: input.level,
  });
  if (hard) return freeze({ level: hard.level, reason: "deterministic-route", codes: hard.codes, extra: hard });
  if (LEVELS.includes(input.level)) return freeze({ level: input.level, reason: "explicit-level", codes: freeze([CODE.OK]) });
  for (const [level, re] of INFER) {
    if (re.test(text)) return freeze({ level, reason: "inferred-level", codes: freeze([CODE.OK]) });
  }
  return freeze({ level: "fact", reason: "default-fact", codes: freeze([CODE.OK]) });
}

function importanceOf(level, input, text) {
  let n = clamp(input.importance, 1, 4);
  if (!Number.isFinite(Number(input.importance))) {
    n = (level === "user" || level === "soul" || level === "rules") ? 3 : 2;
  }
  if (/(核心|关键|重要|必须|千万)/.test(text)) n += 1;
  return clamp(n, 1, 4);
}

/** 判定一条写回计划；不写盘、不调模型。 */
export function routeWrite(input, opts = {}) {
  const o = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const config = opts && typeof opts === "object" ? opts : {};
  const text = textOf(o).slice(0, 2000);
  const minChars = Math.max(4, Math.floor(clamp(config.minChars, 4, 200)));
  if (!text) return freeze({ ok: false, code: "empty", reason: "没有可写内容", level: null });
  if (text.length < minChars) {
    return freeze({ ok: false, code: "too-short", reason: "内容太短，不值得长期记", level: null });
  }

  const untrusted = o.untrusted === true || str(o.kind).toLowerCase() === "web-note";
  const gate = checkWriteback({ payload: { text }, provenance: { source: str(o.source) || "unknown", untrusted } });
  if (!gate.ok) {
    return freeze({ ok: false, code: gate.code, reason: gate.reason, level: null });
  }

  const prop = proposedLevel(text, o);
  const proposed = untrusted ? "fact" : prop.level;
  const sourceRef = str(o.source_ref || o.url || o.evidence).slice(0, 160) || "";
  const confidence = untrusted ? 0.95 : (prop.reason === "explicit-level" || prop.reason === "deterministic-route" ? 0.9 : 0.75);
  const evidenceIds = Array.isArray(config.evidenceIds)
    ? config.evidenceIds.map(String)
    : (sourceRef ? [sourceRef] : []);
  const v = validateProposal({
    level: proposed,
    content: text,
    title: cap(o.title, 80),
    source_ref: sourceRef,
    confidence,
    importance: importanceOf(proposed, o, text),
    rationale: `分层写回决策：${prop.reason}`,
  }, { evidenceIds });

  /* validateProposal 已把无证据的画像层、soul/rules 提案降级为 fact，
     这里只补外部来源隔离与可读理由，不绕过它的结论。 */
  const level = untrusted ? "fact" : v.level;
  const needsHuman = untrusted ? false : v.needsHuman;
  const codes = untrusted ? [...new Set([...prop.codes, CODE.DEGRADED])] : v.codes;
  const source = str(o.source) || (untrusted ? "web-note" : "proposal");
  const understanding = buildUnderstandingView({
    content: text,
    title: o.title,
    subjective: o.subjective || o.interpretation,
    source,
    asOf: o.asOf,
  }, { now: config.now, source });
  return freeze({
    ok: true,
    level,
    proposed_level: proposed,
    subjective: understanding.subjective,
    asOf: understanding.asOf,
    understandingSource: understanding.source,
    understandingGated: understanding.gated,
    understandingGateCode: understanding.gateCode,
    understandingMatchText: understanding.matchText,
    importance: untrusted ? 2 : v.importance,
    title: cap(o.title, 80) || cap(text, 40),
    content: text,
    project: str(o.project).slice(0, 60) || null,
    source,
    source_ref: sourceRef || null,
    provenance: untrusted ? "deterministic" : (o.provenance === "proposal" ? "proposal" : "deterministic"),
    untrusted,
    needsHuman,
    pending: untrusted ? null : v.pending,
    codes: freeze(codes),
    reason: untrusted ? "untrusted-external-fact" : (needsHuman ? CODE.HUMAN_REQUIRED : prop.reason),
    confidence: untrusted ? 0.95 : confidence,
    corrected: prop.extra && prop.extra.corrected ? 1 : 0,
  });
}

/** 批量判定；坏的单独留下理由，不让一条脏数据拖垮整批。 */
export function routeBatch(items, opts = {}) {
  const list = Array.isArray(items) ? items : [items];
  const routed = [];
  const rejected = [];
  for (let i = 0; i < list.length; i += 1) {
    const r = routeWrite(list[i], opts);
    if (r.ok) routed.push(freeze({ ...r, index: i }));
    else rejected.push(freeze({ index: i, code: r.code, reason: r.reason }));
  }
  return freeze({
    ok: routed.length > 0,
    routed: freeze(routed),
    rejected: freeze(rejected),
    stats: freeze({ input: list.length, routed: routed.length, rejected: rejected.length }),
  });
}

export function levelForContextKind(kind) {
  return CONTEXT_LEVELS[str(kind)] || "fact";
}

export default {
  LEVELS, WEB_SAFE_LEVELS, CONTEXT_LEVELS,
  routeWrite, routeBatch, levelForContextKind,
};
