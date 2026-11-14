/* 进阶能力编排层：介入政策 / 生命度量 / 不可信外部事件源。
 *
 * 安全要点（本文件存在的理由）：
 *   · policyContext 的四字段**只由宿主形态快照派生**，绝不接受请求体；
 *     否则网页注入可以传 consent:true 把 fail-closed 政策变成摆设。
 *   · 默认影子 observe：只产出「本来该不该说」的结论，永不实际 emit、永不自动外发、
 *     永不生成自由文本（不传 allowFreeText / allowedByHost，needsGeneration 恒 false）。
 *   · 外部事件源恒为 EXTERNAL + untrusted，默认 consent=false —— 外部观察不等于用户同意。
 *   · 零模型调用、零写盘、零外发；不读、不改七层记忆。
 */
import { createInterventionPolicy, DENY as POLICY_DENY } from './interventionPolicy.mjs';
import { createLifeMetrics } from './lifeMetrics.mjs';
import { createExternalEvents } from './externalEvents.mjs';

export const SHADOW = Object.freeze({ OFF: 'off', OBSERVE: 'observe', AUTO: 'auto' });
export const DENY = Object.freeze({
  BAD_INPUT: 'advance-bad-input',
  NO_CHAIN: 'advance-no-chain',
  AUTO_DISABLED: 'advance-auto-disabled',
  FROZEN: 'advance-frozen',
});

const freeze = (v) => Object.freeze(v);
const KEEP = Object.freeze(['event', 'intent', 'value', 'interruption', 'userState', 'decisionRequired']);

/** 服务端唯一入口：把形态事实映射成政策四字段。调用方只能传宿主快照，不能传 HTTP body。 */
export function policyContextFromForm(form = {}) {
  const f = form && typeof form === 'object' ? form : {};
  return freeze({
    consent: f.consent === true,
    reversible: f.reversible === true,
    proportionate: f.proportionate === true,
    userControl: f.userControl === true,
  });
}

/** 剥掉请求体里的权限字段，只留 M4 时机判定需要的结构事实。 */
function sanitizeEvent(input = {}) {
  const o = input && typeof input === 'object' ? input : {};
  const out = {};
  for (const k of KEEP) if (Object.prototype.hasOwnProperty.call(o, k)) out[k] = o[k];
  out.event = String(out.event || '').slice(0, 64);
  out.decisionRequired = o.decisionRequired === true;
  return out;
}

export function createLifeAdvance(opts = {}) {
  const policy = createInterventionPolicy();
  const metrics = createLifeMetrics(opts.metrics);
  const external = createExternalEvents(opts.external);
  const chainFn = typeof opts.chain === 'function' ? opts.chain : null;
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  let mode = SHADOW.OBSERVE;

  /** 两级判定 + 影子结论。decision 由宿主 M4 算，ctx 由宿主形态算，前端两头都插不进手。 */
  function evaluate(input = {}, form = {}) {
    if (!chainFn) return freeze({ ok: false, code: DENY.NO_CHAIN, modelCalls: 0 });
    if (mode === SHADOW.OFF) {
      return freeze({ ok: true, shadow: mode, emit: false, emitted: false, text: null,
        reason: 'shadow-off', decision: null, policy: null, stage: 'logic', modelCalls: 0 });
    }
    const ev = sanitizeEvent(input);
    const chain = chainFn(ev.event, ev);
    const decision = chain && chain.decision ? chain.decision : null;
    const ctx = policyContextFromForm({
      ...form,
      proportionate: form && form.proportionate === true && !!(chain && chain.admitted),
    });
    /* 不传 allowFreeText / allowedByHost：白名单模板路径恒不调模型。 */
    const p = policy.admit(decision, ctx);
    metrics.observeCandidate({
      at: clock(), event: ev.event, admitted: p.emit === true, emitted: false,
    });
    const two = policy.twoStage(decision, ctx);
    return freeze({
      ok: true,
      shadow: mode,
      emit: false, emitted: false, text: null,
      wouldEmit: p.emit === true,
      reason: p.reason,
      decision,
      policy: p,
      policyContext: ctx,
      stage1: two.stage1,
      stage2: two.stage2,
      needsGeneration: false,
      modelCalls: 0, writes: 0, outbound: 0,
    });
  }

  /** 不可信外部事件：摄入 → 影子判定，consent 强制 false，永不自动开口。 */
  function observeExternal(raw = {}, form = {}) {
    const ing = external.ingest(raw);
    if (!ing.ok) {
      return freeze({ ok: false, code: ing.code, reason: ing.reason,
        ignoredFields: ing.ignoredFields, stripped: 0, modelCalls: 0 });
    }
    const c = ing.candidate;
    /* admit() 在 M4 未放行时会短路、不跑政策检查（IP-3 语义）。为了让「外部观察
       不等于用户同意」成为可断言的事实，这里独立做一次显式政策检查并单独返回。 */
    const consentPolicy = policy.check({ ...form, consent: false });
    const r = evaluate({
      event: c.event, intent: 'ambient', value: 0.5, interruption: 0, userState: 'idle',
    }, { ...form, consent: false });
    return freeze({
      ok: true, candidate: c, stripped: ing.stripped, ignoredFields: ing.ignoredFields,
      shadow: r.shadow, wouldEmit: r.wouldEmit, emit: false, emitted: false, text: null,
      reason: r.reason, policy: r.policy, consentPolicy,
      stage1: r.stage1, stage2: r.stage2,
      bodyMemoryWritten: false, outbound: false, modelCalls: 0, writes: 0,
    });
  }

  function annotate(input = {}) {
    const o = input && typeof input === 'object' ? input : {};
    if (o.action === 'drop') return metrics.dropExpected(o.id);
    if (o.action === 'interrupt') return metrics.recordInterruption(o.n);
    if (o.action === 'revoke') return metrics.recordRevocation(o.n);
    return metrics.markExpected({
      id: o.id, at: Number.isFinite(Number(o.at)) ? Number(o.at) : clock(), event: o.event,
    });
  }

  /** auto 本轮不实现：没有用户授权的自动外发通道，明确拒绝而不是假开关。 */
  function setMode(next) {
    if (next === SHADOW.AUTO) {
      return freeze({ ok: false, code: DENY.AUTO_DISABLED, shadow: mode,
        reason: '自动外发需先落地授权模型 V2，当前只开放 off / observe' });
    }
    if (next !== SHADOW.OFF && next !== SHADOW.OBSERVE) {
      return freeze({ ok: false, code: DENY.BAD_INPUT, shadow: mode });
    }
    mode = next;
    return freeze({ ok: true, shadow: mode });
  }

  function snapshot() {
    return freeze({
      ok: true,
      shadow: mode,
      autoEmit: false,
      metrics: metrics.snapshot(),
      policy: policy.stats(),
      external: external.stats(),
      fields: freeze(['consent', 'reversible', 'proportionate', 'userControl']),
      policyContextSource: 'host-only',
      modelCalls: 0, writes: 0, outbound: 0,
    });
  }

  return freeze({
    evaluate, observeExternal, annotate, setMode, snapshot,
    metrics: () => metrics.snapshot(),
    policy: () => policy.stats(),
    externalList: () => external.list(),
    reset: () => { metrics.reset(); external.reset(); return freeze({ ok: true }); },
  });
}

export default { createLifeAdvance, policyContextFromForm, SHADOW, DENY, POLICY_DENY };
