/* 可接受的介入政策（ComBodied arXiv:2608.10915 的 admissible intervention policy 落地）。
 *
 * 设计约束：
 *   · 独立层，不改 timingGate.mjs 的任何既有判定 —— M4 的 9 条单测与 41 条冒烟语义保持不变；
 *   · fail-closed：consent / reversible / proportionate / userControl 四字段必须显式为 true，
 *     缺失、false、字符串 "true"、null 一律拒绝。不猜、不默认放行；
 *   · 两级判定：第一级纯逻辑（零模型调用），第二级只给 needsGeneration 标记，
 *     由宿主决定是否允许调模型生成自由文本；白名单模板路径恒 false；
 *   · 本模块不写盘、不外发、不读记忆、不持有任何权限字段。
 */
import { createHash } from 'node:crypto';

export const POLICY_FIELDS = Object.freeze([
  'consent', 'reversible', 'proportionate', 'userControl',
]);

export const DENY = Object.freeze({
  NO_CONSENT: 'no-consent',
  NOT_REVERSIBLE: 'not-reversible',
  DISPROPORTIONATE: 'disproportionate',
  NO_USER_CONTROL: 'no-user-control',
  BAD_DECISION: 'bad-decision',
});

export const STAGE = Object.freeze({ LOGIC: 'logic', GENERATE: 'generate' });

const FIELD_CODE = Object.freeze({
  consent: DENY.NO_CONSENT,
  reversible: DENY.NOT_REVERSIBLE,
  proportionate: DENY.DISPROPORTIONATE,
  userControl: DENY.NO_USER_CONTROL,
});

const freeze = (v) => Object.freeze(v);
const sha = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 16);

export function createInterventionPolicy(opts = {}) {
  let checked = 0;
  let blocked = 0;
  let admitted = 0;
  let generations = 0;
  const reasons = Object.create(null);

  /* 只认显式 true。任何其它值都算没给，按「未获同意」处理。 */
  function check(ctx = {}) {
    const o = ctx && typeof ctx === 'object' ? ctx : {};
    checked += 1;
    const failed = [];
    for (const f of POLICY_FIELDS) {
      if (o[f] !== true) failed.push(freeze({ field: f, code: FIELD_CODE[f] }));
    }
    if (failed.length) {
      blocked += 1;
      for (const f of failed) reasons[f.code] = (reasons[f.code] || 0) + 1;
      return freeze({ ok: false, failed, code: failed[0].code, strict: true });
    }
    admitted += 1;
    return freeze({ ok: true, failed: freeze([]), code: null, strict: true });
  }

  /* 把 M4 的判定与介入政策合成一次结论。
     decision.emit=false 时直接保留原 reason，不消耗政策检查次数。 */
  function admit(decision, ctx = {}) {
    const d = decision && typeof decision === 'object' ? decision : null;
    if (!d || d.emit !== true) {
      return freeze({
        ok: false, emit: false, action: 'silent',
        reason: d ? String(d.reason || 'not-admitted') : DENY.BAD_DECISION,
        decision: d, policy: null, needsGeneration: false,
        stage: STAGE.LOGIC, modelCalls: 0,
      });
    }
    const p = check(ctx);
    if (!p.ok) {
      return freeze({
        ok: false, emit: false, action: 'silent', reason: p.code,
        decision: d, policy: p, needsGeneration: false,
        stage: STAGE.LOGIC, modelCalls: 0,
      });
    }
    /* 第二级：只有宿主显式同时放行「自由文本」与「模型生成」才允许调模型。
       默认白名单模板路径不需要模型，needsGeneration 恒 false。 */
    const o = ctx && typeof ctx === 'object' ? ctx : {};
    const needsGeneration = o.allowFreeText === true && o.allowedByHost === true;
    if (needsGeneration) generations += 1;
    return freeze({
      ok: true, emit: true, action: 'speak', reason: 'policy-pass',
      decision: d, policy: p, needsGeneration,
      stage: needsGeneration ? STAGE.GENERATE : STAGE.LOGIC,
      modelCalls: 0,
    });
  }

  /* 显式两级视图：便于影子模式分别统计「逻辑该不该说」与「是否要花一次模型」。 */
  function twoStage(decision, ctx = {}) {
    const r = admit(decision, ctx);
    return freeze({
      stage1: freeze({ emit: !!r.decision && r.decision.emit === true, reason: r.reason, policy: r.policy }),
      stage2: freeze({ needsGeneration: r.needsGeneration, stage: r.stage, modelCalls: 0,
        digest: sha(String(r.reason) + ':' + String(r.stage)) }),
      emit: r.emit, ok: r.ok,
    });
  }

  function stats() {
    return freeze({
      checked, blocked, admitted, generations,
      byReason: freeze({ ...reasons }),
      modelCalls: 0,
      fields: POLICY_FIELDS,
      failClosed: true,
    });
  }

  return freeze({ check, admit, twoStage, stats });
}

export default { createInterventionPolicy, POLICY_FIELDS, DENY, STAGE };
