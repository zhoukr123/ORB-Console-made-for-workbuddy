/* 数字生命编排层：把 M2 / M3 / M4 / M5 / M6 与情感域串成一条链。
 *
 * 分层不变：M1 companionMode 仍是形态与只读的真相源，本模块只负责"生命状态"。
 * 每条写路径都过 capabilityFlow 的 sink 闸门，并读外部注入的 readOnly() ——
 * 不在自己内部另存一份只读布尔，避免两份状态漂移成安全假象。
 *
 * 诚实原则：初始化的三条种子是**内置默认值**，不是用户记忆；情感域当前为内存域，
 * 不落盘、不进主体记忆、不进明文日志。状态总览只报真实计数，不做假开关。
 */
import { createTemporalStore, KIND } from './temporalStore.mjs';
import { createCapabilityFlow, SINKS, TAINT, parseUntrusted } from './capabilityFlow.mjs';
import { createTimingGate, createBudget, INTENT } from './timingGate.mjs';
import { createExpressionMap } from './expressionMap.mjs';
import { createRecallIndex } from './recallIndex.mjs';
import { createAffectVault } from './affectVault.mjs';
import { checkWriteback } from './memoryWriteGate.mjs';

export const MODULES = Object.freeze({
  M1: 'companionMode.mjs', M2: 'temporalStore.mjs', M3: 'capabilityFlow.mjs',
  M4: 'timingGate.mjs', M5: 'expressionMap.mjs', M6: 'recallIndex.mjs',
  AFFECT: 'affectVault.mjs',
});

export const DENY = Object.freeze({ READ_ONLY: 'life-read-only', BAD_INPUT: 'life-bad-input' });
const freeze = (v) => Object.freeze(v);

export function createDigitalLife(opts = {}) {
  const readOnly = typeof opts.readOnly === 'function' ? opts.readOnly : () => false;
  const store = createTemporalStore();
  const flow = createCapabilityFlow();
  const budget = createBudget({ max: Number.isFinite(Number(opts.emitMax)) ? Number(opts.emitMax) : 3 });
  const timing = createTimingGate({ budget });
  /* 2026-12-05 桌宠触摸独立预算：用户亲手摸模型是「我在陪你」的直接信号，
     不该和节律型主动搭话抢 10 分钟 3 次额度（实测连摸 4 次就被 budget-exhausted 全拒）。
     单独一个 10 分钟 60 次的预算 + 更短窗口，节流交给 lifeProactivity 的部位冷却去做。 */
  const touchBudget = createBudget({ max: 60, windowMs: 10 * 60 * 1000 });
  const touchTiming = createTimingGate({ budget: touchBudget });
  const expression = createExpressionMap();
  const recall = createRecallIndex();
  const vault = createAffectVault({ dir: typeof opts.affectDir === 'string' ? opts.affectDir : null });
  let seeded = false;

  const writeAllowed = (sink, input, untrusted = false) => flow.guard(
    sink, flow.tag(input, untrusted ? TAINT.UNTRUSTED : TAINT.TRUSTED), { readOnly: readOnly() },
  );

  /* 内置默认种子：三条，全部标 builtin，来源可审计。不是用户数据。 */
  function seed() {
    if (seeded) return freeze({ ok: true, already: true });
    store.append({
      entity: 'soul.main', kind: KIND.SOUL,
      payload: { builtin: true, personaBinding: 'follow-user-selection', note: '人格由个性页选择，服务端按 id 查表注入' },
      provenance: { source: 'builtin:orb' },
    });
    store.append({
      entity: 'principle.readonly', kind: KIND.PRINCIPLE,
      payload: { builtin: true, rule: '伙伴形态默认受限 · 逐项授权 · 无完全权限' },
      provenance: { source: 'builtin:orb' },
    });
    store.append({
      entity: 'fact.console', kind: KIND.FACT,
      payload: { builtin: true, relation: 'assistant-companion', sameProcess: true },
      provenance: { source: 'builtin:orb' },
    });
    seeded = true;
    return freeze({ ok: true, records: store.stats().records });
  }

  /* 主动表达链：M4 纯逻辑判定 → 放行才交给 M5 白名单映射。零模型调用。 */
  function chain(event, ctx = {}) {
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    /* 触摸走独立 M4 判定 + 独立预算：只认 host 透传的 pet.touch 标记，
       HTTP body 里的同名标记不会被采信（由 bridge 在 handler 里按事件白名单写入）。 */
    const isTouch = c.touch === true && String(event || '') === 'pet.touch';
    const gate = isTouch ? touchTiming : timing;
    const decision = gate.decide({
      /* event 当等待账的 key：同一件事被压下多少次、等了多久，由它记账。 */
      key: String(event || '') + (isTouch ? ':' + String(c.zone || 'body') : ''),
      intent: c.intent || INTENT.AMBIENT,
      value: c.value, interruption: c.interruption,
      userState: c.userState, decisionRequired: c.decisionRequired === true,
      /* 开口频率档位（2026-11-22）：由宿主从 affectGate 读当前档位后透传，
         digitalLife 本身不 import affectGate，仍是纯逻辑、零副作用。
         触摸不吃「安静档」的 threshold=0.55 / budgetMax=1，用宽松的固定值，
         节流仍由 lifeProactivity 的区域冷却 + 勿扰形态把关。 */
      threshold: isTouch ? 0.22 : c.threshold,
      budgetMax: isTouch ? 60 : c.budgetMax,
    });
    /* 开场问候的多样性（2026-11-16）：上游可以从内建候选里挑一句传下来，
       M5 会做白名单校验 —— 表里没有的字符串一律忽略，退回默认那句。
       校验放在 M5 而不是这里，是因为「什么能当台词」只有一处说了算。 */
    const expr = decision.emit ? expression.map(event, { allowed: true, bubble: c.bubble }) : null;
    return freeze({
      ok: true, event: String(event || ''),
      admitted: decision.emit, decision, expression: expr,
      cost: 0, modelCalls: 0,
      /* 透传升值信息：上层要能说清「为什么现在才说」，而不是只看到一个 score。 */
      aging: decision.aging === undefined ? 0 : decision.aging,
      waitMs: decision.waitMs === undefined ? 0 : decision.waitMs,
      agedOut: decision.agedOut === true,
      /* 只在放行后表达；素材失败降级文本，不触发任何下载。 */
      text: expr && expr.ok ? expr.bubble : null,
    });
  }

  function remember(input = {}) {
    const o = input && typeof input === 'object' ? input : {};
    const sink = o.kind === KIND.SOUL || o.kind === KIND.PRINCIPLE ? SINKS.PERSONA_WRITE : SINKS.MEMORY_APPEND;
    const g = writeAllowed(sink, o, !!(o.provenance && o.provenance.untrusted));
    if (!g.ok) return freeze({ ok: false, code: g.code, reason: g.reason });
    /* 写回判据闸门：权限过了不代表值得长期记。超量 / 一次性内容一律明确拒写并给理由，
       不是静默丢掉。放在 store.append 之前，拒绝时一个字节都不落盘。 */
    const w = checkWriteback(o, opts.writeLimits);
    if (!w.ok) {
      return freeze({ ok: false, code: w.code, reason: w.reason, writeback: freeze({
        lines: w.lines, bytes: w.bytes, items: w.items, limit: w.limit,
      }) });
    }
    return store.append(o);
  }

  /* 不可信输入（网页 / 屏幕 / OCR / ASR / 远程清单）只进召回索引当数据，
     不进主体记忆、不能改人格卡、不能注册能力。 */
  function ingestUntrusted(raw, source = 'remote') {
    /* 摄入会往召回索引写数据，属于状态变化：桥端点已挡一次，这里再挡一次做纵深防御。 */
    if (readOnly()) return freeze({ ok: false, code: DENY.READ_ONLY, reason: '伙伴形态未开放外部数据摄入授权' });
    const cap = parseUntrusted(raw, source);
    const g = flow.guard(SINKS.MODEL_PROMPT, cap, { asData: true, readOnly: readOnly() });
    if (!g.ok) return freeze({ ok: false, code: g.code, reason: g.reason });
    const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
    const r = recall.add({ text: String(text).slice(0, 2000), source, untrusted: true });
    return freeze({
      ok: true, taint: cap.taint, originHash: cap.originHash,
      indexed: r.ok, bodyMemoryWritten: false,
    });
  }

  const recallMemory = (query, o = {}) => recall.recall(query, o);

  /* 情感域：写 / 读 / 导出 / 抹除全部过闸门；明文不出现在任何返回值以外的地方。 */
  function affectPut(input = {}) {
    const g = writeAllowed(SINKS.MEMORY_APPEND, input, false);
    if (!g.ok) return freeze({ ok: false, code: g.code, reason: g.reason });
    return vault.put(input);
  }
  function affectRead(id, token) { return vault.get(id, token); }
  function affectExport(token) { return vault.exportVault(token); }
  function affectAuthorize(reason) { return vault.authorize(reason); }
  function affectErase() {
    if (readOnly()) return freeze({ ok: false, code: DENY.READ_ONLY, reason: '伙伴形态未开放抹除等写操作授权，请切回助理形态' });
    return vault.erase();
  }

  function snapshot() {
    const soul = store.project('soul.main');
    return freeze({
      ok: true,
      modules: MODULES,
      builtinSeeded: seeded,
      memory: freeze({ ...store.stats(), currentSoulSeq: soul ? soul.seq : null, currentSoulBuiltin: !!(soul && soul.payload.builtin) }),
      timing: timing.stats(),
      expression: expression.stats(),
      recall: recall.summary(),
      capability: flow.getStats(),
      affect: vault.summary(),
      /* 明确标注：情感域当前为内存域，未落盘；不做"已加密持久化"的假宣称。 */
      affectPersistence: 'in-memory-only',
    });
  }

  seed();
  return freeze({
    snapshot, chain, remember, ingestUntrusted, recallMemory,
    affectPut, affectRead, affectExport, affectAuthorize, affectErase,
    setHidden: (v) => timing.setHidden(v),
    /* 等待账的人工入口：用户说「别管这事」→ mute；已经聊过 → settle。 */
    mute: (key) => timing.mute(key),
    settle: (key) => timing.settle(key),
    waiting: () => timing.pending(),
    project: (entity) => store.project(entity),
    history: (entity) => store.history(entity),
    rollback: (entity, seq, reason) => store.rollback(entity, seq, reason),
  });
}

export default { createDigitalLife, MODULES, DENY };
