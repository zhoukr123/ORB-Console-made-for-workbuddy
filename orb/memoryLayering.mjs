/* memoryLayering.mjs — 记忆自动分层：确定性路由 + 结构化校验 + 归纳提案。
 *
 * 依据（2026-11-16 选型，见 ORB控制台-记忆自动分层选型与VCP渲染插件调研）：
 *   · TriMem：原文证据不能扔；事实只是检索锚点，必须能指回证据；画像层支撑推理。
 *   · Letta：常驻块 / 归档检索 / 离线 dreaming 三层，ORB 已有等价骨架，缺的是晋升通道。
 *   · SkillsBench 反向证据：模型自生成规则 +0.0pp —— soul / rules 绝不自动写，只出提案。
 *
 * 三条硬纪律：
 *   ① 确定性优先：生活痕迹 / 城市槽位 / 显式纠正 由代码硬路由，不让模型猜；
 *   ② 有证据才晋升：L1 锚点必须带 source_ref 指到 L0 证据 id，否则降级 fact 并记审计码；
 *   ③ 画像只出提案：user/project/topic 可自动归纳但带 evidence；soul/rules 只生成待确认项。
 *
 * 纯逻辑：不读写磁盘、不调模型、不碰网络，时间与 id 由调用方注入，可单测。
 */

const freeze = (v) => Object.freeze(v);

export const LEVELS = freeze(['soul', 'user', 'project', 'fact', 'lesson', 'topic', 'rules']);
export const ANCHOR_LEVELS = freeze(['fact', 'lesson', 'topic']);
export const PROFILE_LEVELS = freeze(['user', 'project']);
export const HUMAN_ONLY_LEVELS = freeze(['soul', 'rules']);
export const STATIC_LEVELS = freeze(['soul', 'user', 'rules']);

/* L0 证据来源白名单：只有这些来源能当锚点的证据。 */
export const EVIDENCE_SOURCES = freeze(['trace', 'chat', 'attachment', 'task', 'web', 'manual']);

export const CODE = freeze({
  BAD_LEVEL: 'bad-level',
  NO_SOURCE: 'missing-source-ref',
  UNRESOLVED_SOURCE: 'unresolved-source-ref',
  LOW_CONFIDENCE: 'low-confidence',
  HUMAN_REQUIRED: 'human-confirm-required',
  DEGRADED: 'degraded-to-fact',
  OK: 'ok',
});

const CONFIDENCE_MIN = 0.7;

/** 结构化提取的结果形状校验。它不改内容，只判「能不能当锚点写进去」。 */
export function validateProposal(p, opts = {}) {
  /* 只有调用方显式传了证据清单才校验可达性；不传表示「此处无法核对」，
     记审计码而不是放行，符合「有证据才晋升」的纪律。 */
  const evidenceIds = Array.isArray(opts.evidenceIds) ? opts.evidenceIds : null;
  const has = (id) => !!(evidenceIds && evidenceIds.includes(String(id)));
  const obj = p && typeof p === 'object' && !Array.isArray(p) ? p : {};
  const level = String(obj.level || '');
  const codes = [];
  const content = String(obj.content == null ? '' : obj.content).trim();
  const sourceRef = String(obj.source_ref == null ? '' : obj.source_ref).trim();
  const confidence = Number(obj.confidence);

  if (!LEVELS.includes(level)) codes.push(CODE.BAD_LEVEL);
  if (!content) codes.push(CODE.NO_SOURCE);   // 空内容等同于无证据，先挡住
  if (!sourceRef) codes.push(CODE.NO_SOURCE);
  else if (!has(sourceRef)) codes.push(CODE.UNRESOLVED_SOURCE);
  if (!Number.isFinite(confidence) || confidence < CONFIDENCE_MIN) codes.push(CODE.LOW_CONFIDENCE);

  const needsHuman = HUMAN_ONLY_LEVELS.includes(level);
  if (needsHuman) codes.push(CODE.HUMAN_REQUIRED);

  /* 无论什么错，都不自动写 soul/rules；错了就降级 fact，留审计码。 */
  const acceptable = codes.length === 0;
  if (acceptable) codes.push(CODE.OK);   // 合法也回一个明确的码，回执不自相矛盾
  const degraded = !acceptable && level !== 'fact';
  const writeLevel = acceptable ? level : 'fact';

  return freeze({
    ok: acceptable,
    level: writeLevel,
    proposedLevel: level || '(empty)',
    content,
    title: String(obj.title == null ? '' : obj.title).trim().slice(0, 120),
    source_ref: sourceRef,
    confidence: Number.isFinite(confidence) ? confidence : 0,
    rationale: String(obj.rationale == null ? '' : obj.rationale).trim().slice(0, 240),
    importance: Math.max(1, Math.min(4, Number(obj.importance) || 1)),
    codes: freeze(codes),
    degraded,
    needsHuman,
    /* 待确认项：soul/rules 的提案原样保留，绝不进自动写入通道。 */
    pending: needsHuman ? freeze({
      level, content, title: String(obj.title || '').trim().slice(0, 120),
      source_ref: sourceRef, rationale: String(obj.rationale || '').trim().slice(0, 240),
      code: CODE.HUMAN_REQUIRED,
    }) : null,
  });
}

/** 确定性硬路由：零模型，把「不用猜」的来源直接定层。 */
export function routeDeterministic(kind, opts = {}) {
  const k = String(kind || '');
  const out = (level, extra = {}) => freeze({
    level, deterministic: true, source_ref: String(opts.sourceRef || ''),
    confidence: 1, codes: freeze([CODE.OK]), ...extra,
  });
  switch (k) {
    case 'life-trace':
      return out('fact', { note: '生活痕迹是结构化事件，属锚点层；source_ref 指回 trace seq' });
    case 'city-slot':
      return out('user', { note: '用户自述的城市是稳定画像，归 user' });
    case 'correction':
      return out('lesson', { note: '用户显式纠正是教训层', corrected: 1 });
    case 'compact':
      /* 压缩沿用原 level —— 压缩是重写，不是重新分级。 */
      return out(LEVELS.includes(String(opts.level || '')) ? opts.level : 'fact',
        { note: '压缩沿用原层级' });
    default:
      return null;   // 歧义输入交回调用方，走结构化提议
  }
}

/**
 * 离线归纳提案（dreaming）：多条 L1 锚点 → 一条 L2 画像提案。
 * 只产出 user/project/topic 提案；传进来的 soul/rules 一律转成待确认，绝不自动写。
 */
export function proposeProfile(opts = {}) {
  const level = String(opts.level || 'user');
  const evidence = (Array.isArray(opts.evidence) ? opts.evidence : []).slice(0, 16).map(String);
  const subject = String(opts.subject || '').trim().slice(0, 120);
  const summary = String(opts.summary || '').trim();
  const allow = PROFILE_LEVELS.includes(level) || level === 'topic';
  const blocked = HUMAN_ONLY_LEVELS.includes(level);
  if (!allow && !blocked) return null;
  if (!summary) return null;
  if (allow && evidence.length < 2) return null;   // 画像至少两条证据，防单点过拟合

  const base = freeze({
    level,
    title: subject || '(归纳)',
    content: summary,
    evidence: freeze(evidence),
    source_ref: evidence[0] || '',
    confidence: allow ? 0.85 : 0.6,
    rationale: `由 ${evidence.length} 条锚点归纳`,
    importance: Math.max(1, Math.min(4, Number(opts.importance) || 2)),
  });
  return freeze({
    ...base,
    apply: allow && !blocked,
    needsHuman: blocked,
    /* blocked 时原样留提案，等用户确认；allow 时就是一条可写的画像行。 */
    pending: blocked ? freeze({ ...base, code: CODE.HUMAN_REQUIRED }) : null,
  });
}

/** 给 L0 证据条目算稳定 id（trace 用 seq，其余用调用方给的 id）。 */
export function evidenceId(source, ref) {
  const s = EVIDENCE_SOURCES.includes(String(source || '')) ? String(source) : 'manual';
  const r = String(ref == null ? '' : ref).trim().slice(0, 120);
  return r ? `${s}:${r}` : '';
}

/** 快照：把本层的纪律写成可核对的常量，供状态总览与测试消费。 */
export function snapshot() {
  return freeze({
    ok: true, deterministic: true, modelCalls: 0, writes: 0, outbound: 0,
    anchorLevels: ANCHOR_LEVELS, profileLevels: PROFILE_LEVELS,
    humanOnlyLevels: HUMAN_ONLY_LEVELS, staticLevels: STATIC_LEVELS,
    confidenceMin: CONFIDENCE_MIN, evidenceSources: EVIDENCE_SOURCES,
    degradeCode: CODE.DEGRADED, pendingCode: CODE.HUMAN_REQUIRED,
  });
}

export default {
  LEVELS, CODE, validateProposal, routeDeterministic, proposeProfile,
  evidenceId, snapshot,
};
