/* M3 capabilityFlow —— 值级污点 + sink 策略表 + 注册统一准入（构建期内建，零外部依赖）。
 *
 * 为什么是「值级」而不是「请求级」：远程清单、网页正文、屏幕截图、OCR、ASR 里的
 * 内容本身不可信，但会把其中一段混进看起来完全正常的参数里。只判「这个请求来自
 * 哪个入口」没用，必须让每个值自己带着 capability 走，派生时继承最脏的那个。
 *
 * 统一准入（admitRegistration）是刻意放在这里的：pluginHost.register 是插件注册的
 * 唯一收敛点，bridge.mjs 的 HTTP 注册入口和 pluginEcosystem.installAll 最终都落到它。
 * 只在外层调度插检查，这两条旁路就绕过去了。
 */

import { createHash } from 'node:crypto';

export const TAINT = Object.freeze({ TRUSTED: 'trusted', UNTRUSTED: 'untrusted' });

export const SINKS = Object.freeze({
  MEMORY_READ: 'memory.read',
  PAGE_READ: 'page.read',
  BROWSER_READ: 'browser.read',
  SEARCH_READ: 'search.read',
  EVENTS_LOG: 'events.log',
  MODEL_PROMPT: 'model.prompt',
  MEMORY_APPEND: 'memory.append',
  PERSONA_WRITE: 'persona.write',
  FILE_WRITE: 'file.write',
  SHELL_EXEC: 'shell.exec',
  OUTBOX_SEND: 'outbox.send',
  API_CALL_REGISTER: 'api_call_register',
  PLUGIN_INSTALL: 'plugin.install',
  /* 看 / 动分离的桌面能力。两者都不进 READ_ONLY_SINKS：伙伴态默认不给看也不给动。 */
  DESKTOP_OBSERVE: 'desktop.observe',
  DESKTOP_CONTROL: 'desktop.control',
});

/* 只读 sink：伙伴形态 / 急停期间唯一放行的集合。 */
export const READ_ONLY_SINKS = Object.freeze([
  SINKS.MEMORY_READ, SINKS.PAGE_READ, SINKS.BROWSER_READ,
  SINKS.SEARCH_READ, SINKS.EVENTS_LOG, SINKS.MODEL_PROMPT,
]);

export const DENY = Object.freeze({
  TAINTED: 'capability-tainted',
  UNKNOWN_SINK: 'capability-unknown-sink',
  MISSING_ORIGIN: 'capability-missing-origin',
  READ_ONLY: 'capability-read-only',
  DANGEROUS_DESCRIPTOR: 'capability-dangerous-descriptor',
  BAD_VALUE: 'capability-bad-value',
});

/* 允许不可信值**作为输入**的 sink 只有读类；写 / 执行 / 外发 / 注册一律不许。
   MODEL_PROMPT 允许不可信内容作为「数据」进上下文，但要求调用方显式标 asData，
   由系统提示词层保证它不会被当指令（伙伴形态 CHAT_RULES 已落实）。 */
const SINK_POLICY = Object.freeze({
  [SINKS.MEMORY_READ]: { allowUntrusted: true },
  [SINKS.PAGE_READ]: { allowUntrusted: true },
  [SINKS.BROWSER_READ]: { allowUntrusted: true },
  [SINKS.SEARCH_READ]: { allowUntrusted: true },
  [SINKS.EVENTS_LOG]: { allowUntrusted: true },
  [SINKS.MODEL_PROMPT]: { allowUntrusted: true, requireAsData: true },
  [SINKS.MEMORY_APPEND]: { allowUntrusted: false },
  [SINKS.PERSONA_WRITE]: { allowUntrusted: false },
  [SINKS.FILE_WRITE]: { allowUntrusted: false },
  [SINKS.SHELL_EXEC]: { allowUntrusted: false },
  [SINKS.OUTBOX_SEND]: { allowUntrusted: false },
  [SINKS.API_CALL_REGISTER]: { allowUntrusted: false, requireOriginHash: true },
  [SINKS.PLUGIN_INSTALL]: { allowUntrusted: false, requireOriginHash: true },
  /* 桌面动作只接受可信值；审批票 hash 由 desktopAgent 自己绑定，不在这一层重复收凭证，
     否则 desktop.enable 这类无票动作会被误判成缺凭证。 */
  [SINKS.DESKTOP_OBSERVE]: { allowUntrusted: false },
  [SINKS.DESKTOP_CONTROL]: { allowUntrusted: false },
});

export const DANGEROUS_CAPABILITIES = Object.freeze([
  SINKS.SHELL_EXEC, SINKS.FILE_WRITE, SINKS.OUTBOX_SEND, SINKS.API_CALL_REGISTER,
]);

const sha256 = (v) => createHash('sha256').update(String(v)).digest('hex');
const freeze = (v) => Object.freeze(v);
const deny = (code, reason, extra = {}) => freeze({ ok: false, code, reason, ...extra });

export function tag(value, taint = TAINT.TRUSTED, meta = {}) {
  const t = taint === TAINT.UNTRUSTED ? TAINT.UNTRUSTED : TAINT.TRUSTED;
  return freeze({
    __cap: true, value, taint: t,
    originHash: typeof meta.originHash === 'string' ? meta.originHash : null,
    source: typeof meta.source === 'string' ? meta.source : '',
    depth: 0,
  });
}

/* 派生值继承最脏的 taint：任何一个输入不可信，结果就不可信。 */
export function derive(value, ...inputs) {
  const caps = inputs.filter((x) => x && x.__cap === true);
  const dirty = caps.some((c) => c.taint === TAINT.UNTRUSTED);
  const originHash = (caps.find((c) => c.originHash) || {}).originHash || null;
  return freeze({
    __cap: true, value,
    taint: dirty ? TAINT.UNTRUSTED : TAINT.TRUSTED,
    originHash,
    source: (caps.find((c) => c.source) || {}).source || '',
    depth: caps.reduce((m, c) => Math.max(m, Number(c.depth) || 0), 0) + 1,
  });
}

/* 把远程清单 / 网页 / 屏幕 / OCR / ASR 的原始输入整棵标成不可信。
   有深度与节点上限，防止恶意深嵌套把解析打爆。 */
export function parseUntrusted(raw, source = 'remote') {
  const originHash = sha256(JSON.stringify(raw == null ? null : raw) + '|' + source);
  let nodes = 0;
  const walk = (v, d) => {
    nodes += 1;
    if (d > 6 || nodes > 2000) return '[truncated]';
    if (Array.isArray(v)) return v.slice(0, 200).map((x) => walk(x, d + 1));
    if (v && typeof v === 'object') {
      const o = {};
      for (const k of Object.keys(v).slice(0, 100)) o[k] = walk(v[k], d + 1);
      return o;
    }
    return typeof v === 'string' ? v.slice(0, 4000) : v;
  };
  return freeze({
    __cap: true, value: freeze(walk(raw, 0)), taint: TAINT.UNTRUSTED,
    originHash, source: String(source).slice(0, 80), depth: 0,
  });
}

export function createCapabilityFlow() {
  const stats = { allowed: 0, denied: 0, registrations: 0, taintedBlocked: 0 };

  function guard(sink, input, ctx = {}) {
    const policy = SINK_POLICY[sink];
    if (!policy) { stats.denied += 1; return deny(DENY.UNKNOWN_SINK, '未知 sink，拒绝（fail-closed）', { sink }); }
    if (ctx.readOnly === true && !READ_ONLY_SINKS.includes(sink)) {
      stats.denied += 1;
      return deny(DENY.READ_ONLY, '伙伴形态默认受限：未授权的写 / 执行 / 外发 / 注册一律拒绝', { sink });
    }
    const cap = input && input.__cap === true ? input : tag(input, TAINT.TRUSTED);
    if (cap.taint === TAINT.UNTRUSTED && !policy.allowUntrusted) {
      stats.denied += 1; stats.taintedBlocked += 1;
      return deny(DENY.TAINTED, '不可信值流向受限 sink', { sink, source: cap.source });
    }
    if (policy.requireOriginHash && !cap.originHash && !ctx.originHash) {
      stats.denied += 1;
      return deny(DENY.MISSING_ORIGIN, '注册 / 安装缺来源 hash', { sink });
    }
    if (policy.requireAsData && ctx.asData !== true) {
      stats.denied += 1;
      return deny(DENY.BAD_VALUE, '不可信内容进模型上下文必须显式标为数据', { sink });
    }
    stats.allowed += 1;
    return freeze({ ok: true, sink, taint: cap.taint, readOnly: ctx.readOnly === true });
  }

  /* 插件注册的唯一 admission。不管从 HTTP 入口、installAll 还是 ingestPlugin 进来，
     最终都会撞上这一层。descriptor 不能声明危险能力；不可信清单不能注册能力；
     默认受限态一律拒绝注册。 */
  function admitRegistration(manifest, ctx = {}) {
    const m = manifest && typeof manifest === 'object' && !Array.isArray(manifest) ? manifest : {};
    const cap = m.__cap === true ? m : tag(m, TAINT.TRUSTED, { originHash: m.originHash });
    stats.registrations += 1;
    if (ctx.readOnly === true) {
      stats.denied += 1;
      return deny(DENY.READ_ONLY, '伙伴形态 / 急停期间不注册新能力', { capability: SINKS.API_CALL_REGISTER });
    }
    /* manifest.origin 的来源校验归 pluginHost.artifactGate 管，这里**不重复收 hash**：
       市场安装 / 生成物已过 artifactGate，再收一次会把正常安装误判成缺凭证
       （11-10 真实回归：pluginMarket 三条安装测试全挂）。
       本层只在调用方显式声明 external、或值本身带不可信污点时要求来源凭证。 */
    const needsReceipt = m.external === true || cap.taint === TAINT.UNTRUSTED;
    if (needsReceipt && !cap.originHash && !ctx.originHash) {
      stats.denied += 1;
      return deny(DENY.MISSING_ORIGIN, '外部注册缺来源 hash', { capability: SINKS.API_CALL_REGISTER });
    }
    if (cap.taint === TAINT.UNTRUSTED) {
      stats.denied += 1; stats.taintedBlocked += 1;
      return deny(DENY.TAINTED, '不可信清单不能注册同进程能力', { source: cap.source });
    }
    const declared = Array.isArray(m.capabilities) ? m.capabilities.map(String) : [];
    const dangerous = declared.filter((c) => DANGEROUS_CAPABILITIES.includes(c));
    if (dangerous.length && m.fidelity === 'descriptor') {
      stats.denied += 1;
      return deny(DENY.DANGEROUS_DESCRIPTOR, 'descriptor 不能声明危险能力', { dangerous: freeze(dangerous) });
    }
    stats.allowed += 1;
    return freeze({
      ok: true, capability: SINKS.API_CALL_REGISTER,
      originHash: cap.originHash || ctx.originHash,
      dangerous: freeze(dangerous),
      fidelity: String(m.fidelity || ''),
    });
  }

  function getStats() { return freeze({ ...stats }); }
  return freeze({ tag, derive, parseUntrusted, guard, admitRegistration, getStats });
}

export default { createCapabilityFlow, tag, derive, parseUntrusted, TAINT, SINKS, READ_ONLY_SINKS, DENY, DANGEROUS_CAPABILITIES };
