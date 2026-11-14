/* 伙伴形态可信内核（构建期内建，零外部依赖）。
 *
 * 安全模型（2026-11-12 起）：**默认受限 + 逐项授权**，不是「只读不可关闭」。
 *   · 伙伴态默认不授予任何写 / 执行 / 外发 / 注册能力，此时等价于只读；
 *   · 用户可在「伙伴形态 · 授权管理」按 token 下放具体能力（sink:xxx / op:xxx），
 *     授权只影响该 token 对应的动作，没有「完全权限」这一档；
 *   · 授权纯内存、不落盘，重启回到默认受限；急停（freeze）覆盖一切授权；
 *   · 本模块仍刻意不导出 setReadOnly / disableReadOnly / grantFullAccess 一类接口。
 *
 * 四态：assistant-active → companion-active ⇄ companion-hidden，freeze 为全局急停。
 * hide 不暂停后台合法任务，show 不补发隐藏期表达，thaw 回中性恢复态。
 *
 * 两层闸门：
 *   1) guardHttp —— 桥 handle() 的统一入口，按 HTTP 方法判副作用，fail-closed；
 *   2) admit / invoke —— 能力注册与工具调用，按 sink 白名单判副作用，写 sink 查授权。
 * 控制面（/api/companion/*）在 guardHttp 之前处理，每条写路径自行判 isReadOnly()，
 * 不为了「能切回来」给写路径开例外。
 */

/* 人格规格是服务端权威：伙伴形态的 system 提示词只能由服务端拼装。
   前端只传 persona 这个枚举 id，spec / system / prompt 之类自由文本一概不读。 */
import {
  DEFAULT_PERSONA, PERSONA_IDS, normalizePersonaId, buildChatSystemPrompt, personaSummary,
  withGrounding, withCapability,
} from './companionPersona.mjs';

export const MODE = Object.freeze({ ASSISTANT: 'assistant', COMPANION: 'companion' });

export const STATE = Object.freeze({
  ASSISTANT_ACTIVE: 'assistant-active',
  COMPANION_ACTIVE: 'companion-active',
  COMPANION_HIDDEN: 'companion-hidden',
  FREEZE: 'freeze',
});

export const DENY = Object.freeze({
  BAD_MODE: 'companion-bad-mode',
  BAD_REQUEST: 'companion-bad-request',
  FROZEN: 'companion-frozen',
  READ_ONLY: 'companion-read-only',
  UNAUTHORIZED: 'companion-unauthorized',
  CHAT_CLOSED: 'companion-chat-closed',
});

/* 只有这些方法确定不产生副作用。OPTIONS 预检在桥里已提前 return，
   这里仍登记一份，保证模块被单测/其他调用方直接用时语义一致。 */
export const READ_ONLY_METHODS = Object.freeze(['GET', 'HEAD', 'OPTIONS']);

/* 例外登记：少数 GET 端点会唤起外部程序 / 刷新缓存 / 触发后台任务，
   HTTP 语义上是「读」，实际有副作用。这些副作用不在授权目录内，伙伴态默认拒绝。
   新增这类端点时必须同步登记，否则就是默认受限态的破窗。 */
export const SIDE_EFFECT_GET_PATHS = Object.freeze([
  '/api/artifacts/view',
  '/api/wb-cli',             // ?refresh=1 会重新拉 CLI 状态
  '/api/search/to-doc',
  '/api/resolve-site',
]);

export const SINKS = Object.freeze({
  MEMORY_READ: 'memory.read',
  PAGE_READ: 'page.read',
  BROWSER_READ: 'browser.read',
  SEARCH_READ: 'search.read',
  EVENTS_LOG: 'events.log',
  MEMORY_APPEND: 'memory.append',
  PERSONA_WRITE: 'persona.write',
  FILE_WRITE: 'file.write',
  SHELL_EXEC: 'shell.exec',
  OUTBOX_SEND: 'outbox.send',
  API_CALL_REGISTER: 'api_call_register',
  PLUGIN_INSTALL: 'plugin.install',
  /* 2026-11-13：伙伴态电脑操纵。看 / 动分离，两者都不在 READ_ONLY_SINKS 内，
     必须逐项显式授权；默认受限态一律拒。 */
  DESKTOP_OBSERVE: 'desktop.observe',
  DESKTOP_CONTROL: 'desktop.control',
});

/* 伙伴态默认放行的 sink。写 / 执行 / 外发 / 注册都不在此列，需用户逐项授权。 */
export const READ_ONLY_SINKS = Object.freeze([
  SINKS.MEMORY_READ,
  SINKS.PAGE_READ,
  SINKS.BROWSER_READ,
  SINKS.SEARCH_READ,
  SINKS.EVENTS_LOG,
]);

/* 伙伴形态里唯一的 outbound 例外：纯文本对话通道。
   它只把白名单字段发往**本机已配置**的模型服务，不派 CLI 任务、不执行工具、不写盘、
   不把用户文本写进日志。系统提示词固定在服务端，请求体无法改出口地址或挂工具。 */
export const CHAT = Object.freeze({
  SYSTEM_PROMPT: '你是 ORB 控制台的「伙伴形态」：这次对话通道只产出文字，做陪伴与解释，不执行任何工具、不派发任务、不写文件、不代用户访问外部系统。若请求需要动手，如实说明「这次对话只产出文字」；真正执行需要用户下放具体能力（「伙伴形态 · 授权管理」）或切回助理形态。绝不声称已经完成任何写操作。',
  TEXT_MAX: 4000,
  CONTENT_MAX: 4000,
  HISTORY_MAX: 12,
  ROLES: Object.freeze(['user', 'assistant']),
});

const WRITE_SINKS = Object.freeze(Object.values(SINKS).filter((s) => !READ_ONLY_SINKS.includes(s)));

const ALLOWED_MODES = Object.freeze([MODE.ASSISTANT, MODE.COMPANION]);

function normMethod(v) {
  return typeof v === 'string' ? v.trim().toUpperCase() : '';
}
function normPath(v) {
  return typeof v === 'string' && v.length ? v.split('?')[0].replace(/\/+$/, '') || '/' : '';
}
function isSideEffectGet(path, query) {
  if (SIDE_EFFECT_GET_PATHS.includes(path)) return true;
  /* /api/wb-cli 只有带 refresh=1 才算刷新；但整条已登记，宁可少读一次也不冒险。 */
  void query;
  return false;
}
function frozenResult() {
  return { ok: false, code: DENY.FROZEN, reason: '急停期间不产生新副作用' };
}
function readonlyResult(extra) {
  /* 拒绝时给可操作的下一步，而不是「切回助理」一句挡回去：
     写 sink 有对应授权 token 的，直接告诉用户该授权哪一个。 */
  const need = extra && typeof extra.needGrant === 'string' ? extra.needGrant : '';
  return {
    ok: false,
    code: DENY.READ_ONLY,
    reason: need
      ? '伙伴形态默认受限：该行为需要授权 ' + need + '。可在「伙伴形态 · 授权管理」下放这一项，或切回助理形态'
      : '伙伴形态默认受限：未授权的写 / 执行 / 外发 / 注册一律拒绝。可在「伙伴形态 · 授权管理」下放具体能力，或切回助理形态',
    readOnly: true,
    ...extra,
  };
}

/* 对话载荷净化：只认 text / history / persona，其余字段**一概不读也不透传**。
   网页注入里夹带 baseUrl / apiKey / model / tools / server / args 都改不了出口地址，
   也挂不上工具；带 spec / system / prompt 也改不了人格 —— 人格文本只由服务端
   按白名单 id 查 companionPersona 内建表得到。history 脏条目直接丢弃，role 只认 user / assistant。 */
export function sanitizeChatPayload(raw, opts = {}) {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const text = typeof o.text === 'string' ? o.text.trim() : '';
  if (!text || text.length > CHAT.TEXT_MAX) {
    return Object.freeze({ ok: false, code: DENY.BAD_REQUEST, reason: '对话文本缺失或超长（最多 ' + CHAT.TEXT_MAX + ' 字）' });
  }
  /* history 类型不对就整单拒，不静默当空数组 —— 静默吞掉会让「载荷被改过」无从察觉。 */
  if (o.history !== undefined && !Array.isArray(o.history)) {
    return Object.freeze({ ok: false, code: DENY.BAD_REQUEST, reason: 'history 必须是数组' });
  }
  const src = o.history === undefined ? [] : o.history.slice(-CHAT.HISTORY_MAX);
  const history = [];
  for (const h of src) {
    if (!h || typeof h !== 'object' || Array.isArray(h)) continue;
    const role = h.role;
    const content = typeof h.content === 'string' ? h.content.trim() : '';
    if (!CHAT.ROLES.includes(role) || !content || content.length > CHAT.CONTENT_MAX) continue;
    history.push(Object.freeze({ role, content }));
  }
  /* 服务端不持久化人格：每轮请求带枚举 id，非法值回退默认并在回显里标记 rejected。
     这样伙伴态全程零写入，「只读」连桥自己的内存状态都不破例。 */
  const fallback = normalizePersonaId(opts.activePersona) || DEFAULT_PERSONA;
  const requested = normalizePersonaId(o.persona);
  const persona = requested || fallback;
  const personaRejected = o.persona !== undefined && requested === null;
  const built = buildChatSystemPrompt(persona, CHAT.SYSTEM_PROMPT);
  /* 接地段只能由宿主（桥）用服务端数据构造后经 opts 传入；请求体里的同名/自由文本字段
     一律计入 ignoredFields 且绝不参与拼装 —— 网页注入拿不到改 system 的通道。 */
  const gb = typeof opts.groundingBlock === 'string' && opts.groundingBlock.trim()
    ? opts.groundingBlock.trim().slice(0, GROUNDING_MAX) : '';
  /* 能力说明（当前只有绘图）同样只走宿主 opts：固定常量，请求体改不动。
     追加在 system 末尾 —— 它是能力清单，不抢对话规则的权重。 */
  const cap = typeof opts.capabilityBlock === 'string' && opts.capabilityBlock.trim()
    ? opts.capabilityBlock.trim().slice(0, CAPABILITY_MAX) : '';
  const system = withCapability(withGrounding(built.system, gb), cap);
  const ignoredFields = Object.freeze(Object.keys(o).filter((k) => k !== 'text' && k !== 'history' && k !== 'persona'));
  const messages = Object.freeze([
    Object.freeze({ role: 'system', content: system }),
    ...history,
    Object.freeze({ role: 'user', content: text }),
  ]);
  return Object.freeze({
    ok: true, text, history: Object.freeze(history), persona, personaRejected,
    system, messages, ignoredFields,
    groundingChars: gb.length,
  });
}

/* 服务端构造的注入段上限：即便宿主误传超长文本，也不会把提示词撑爆。
   2026-11-13 由 2400 提到 3000：认知层新增两段（G1 自传索引 260 / G2 用户模型 240），
   若不放宽，它们会把尾部的屏幕观察整段挤掉 —— 而屏幕观察是当下最具体的那份素材。
   注意 withGrounding 是**从尾部截断**，越靠前的段越不会被切。 */
export const GROUNDING_MAX = 3000;
/* 能力说明段上限（绘图指令说明约 900 字符，留一倍余量）。 */
export const CAPABILITY_MAX = 2000;

export function createCompanionMode({ now = () => Date.now(), eventSink = () => {} } = {}) {
  let mode = MODE.ASSISTANT;
  let state = STATE.ASSISTANT_ACTIVE;
  let preFreezeState = STATE.ASSISTANT_ACTIVE;
  let hiddenSince = null;
  const stats = { modeChanges: 0, denied: 0, admitted: 0, hide: 0, show: 0, freeze: 0, thaw: 0, chatOutbound: 0 };

  /* 用户授权集合：伴侣态下可显式开放的部分写行为。
     token 形如 sink:<sink>（能力/工具）/ op:<action>（/api/ops 动作）。
     默认空 → isReadOnly 为真（等价于旧只读）；一旦授权即视为「已授权形态」。
     授权不落盘：重启回到受限，避免把授权藏成隐蔽后门。 */
  const granted = new Set();
  function grant(perm) {
    if (typeof perm === "string" && perm) { granted.add(perm); emit("companion.grant", { perm, total: granted.size }); }
    return [...granted];
  }
  function revoke(perm) { granted.delete(perm); emit("companion.revoke", { perm, total: granted.size }); return [...granted]; }
  function has(perm) { return granted.has(perm); }
  function grantedList() { return [...granted]; }

  const emit = (type, data = {}) => {
    try { eventSink(Object.freeze({ type, at: now(), mode, state, readOnly: isReadOnly(), ...data })); } catch {}
  };

  const isCompanion = () => mode === MODE.COMPANION;
  /* 只读是派生值：默认伴侣态未授权任何写行为时为真（等价于旧只读）；
     一旦用户授权任一写行为（granted 非空）即翻 false；急停任何形态恒 true。 */
  const isReadOnly = () => state === STATE.FREEZE || (isCompanion() && granted.size === 0);

  function denied(result, meta) {
    stats.denied += 1;
    emit('companion.denied', { code: result.code, ...meta });
    return Object.freeze(result);
  }
  function allowed(meta) {
    stats.admitted += 1;
    return Object.freeze({ ok: true, readOnly: isReadOnly(), state, mode, ...meta });
  }

  function setMode(next) {
    if (!ALLOWED_MODES.includes(next)) {
      return denied({
        ok: false, code: DENY.BAD_MODE, reason: '非法形态值，保持原状态（fail-closed）',
        mode, state, readOnly: isReadOnly(),
      }, { attemptedMode: String(next) });
    }
    if (state === STATE.FREEZE) return denied(frozenResult(), { attemptedMode: next });
    const changed = next !== mode;
    mode = next;
    state = next === MODE.COMPANION ? STATE.COMPANION_ACTIVE : STATE.ASSISTANT_ACTIVE;
    hiddenSince = null;
    if (changed) stats.modeChanges += 1;
    emit('companion.mode', { changed, to: next });
    return Object.freeze({ ok: true, mode, state, readOnly: isReadOnly(), changed });
  }

  function hide() {
    if (!isCompanion() || state === STATE.FREEZE) {
      return Object.freeze({ ok: false, code: DENY.BAD_REQUEST, reason: '仅伙伴形态可进入静默在场', state });
    }
    state = STATE.COMPANION_HIDDEN;
    hiddenSince = now();
    stats.hide += 1;
    emit('companion.hide');
    return Object.freeze({ ok: true, state, readOnly: true, resumedBackgroundTasks: true });
  }

  function show() {
    if (!isCompanion() || state !== STATE.COMPANION_HIDDEN) {
      return Object.freeze({ ok: false, code: DENY.BAD_REQUEST, reason: '当前不在静默在场态', state });
    }
    const hiddenMs = hiddenSince == null ? 0 : now() - hiddenSince;
    state = STATE.COMPANION_ACTIVE;
    hiddenSince = null;
    stats.show += 1;
    emit('companion.show', { hiddenMs });
    /* 隐藏期的表达不补发：只回在场，不回情绪。 */
    return Object.freeze({ ok: true, state, readOnly: true, replay: false, hiddenMs });
  }

  function freeze() {
    if (state !== STATE.FREEZE) preFreezeState = state;
    state = STATE.FREEZE;
    stats.freeze += 1;
    emit('companion.freeze');
    return Object.freeze({ ok: true, state, readOnly: true });
  }

  function thaw() {
    state = STATE.ASSISTANT_ACTIVE;
    mode = MODE.ASSISTANT;
    hiddenSince = null;
    stats.thaw += 1;
    emit('companion.thaw', { restoredFrom: preFreezeState });
    /* 回中性恢复态，不复活冻结前的情绪 / 姿态。 */
    return Object.freeze({ ok: true, state, mode, readOnly: false, neutral: true });
  }

  /* 伙伴态开放的原生运行控制接口：这些是 ORB 自身的运行 / UI 开关（常驻服务热启动等），
     不触碰用户电脑或外部系统，因此不绑定「逐项授权」的只读约束；急停由下方统一拦。 */
  const COMPANION_OPEN_PATHS = Object.freeze(new Set([
    "/api/wb-daemon", // 热启动：常驻 codebuddy 服务开关，仅改 ORB 自身运行方式
  ]));

  /* ---------- 闸门 1：桥 HTTP 统一入口 ---------- */
  function guardHttp(request = {}) {
    const method = normMethod(request.method);
    const path = normPath(request.path);
    if (!method || !path) {
      return denied({ ok: false, code: DENY.BAD_REQUEST, reason: '请求缺少 method / path，拒绝（fail-closed）', readOnly: isReadOnly() }, { method, path });
    }
    if (state === STATE.FREEZE) return denied(frozenResult(), { method, path });
    if (!isCompanion()) return allowed({ method, path });
    const readMethod = READ_ONLY_METHODS.includes(method);
    if (readMethod && !isSideEffectGet(path, request.query)) return allowed({ method, path });
    /* 伴侣态：控制面 /api/companion/* 已在闸前处理；/api/ops 放行由处理器按动作细粒度授权
       （读动作直接放行，写动作需 op:<action> 授权）。其余非 GET / 副作用 GET 一律拒绝。 */
    if (path === '/api/ops') return allowed({ method, path });
    if (path.startsWith('/api/companion/')) return allowed({ method, path });
    /* 伙伴态原生运行开关：即使未授权任何能力也放行（急停已在上文拦掉）。 */
    if (COMPANION_OPEN_PATHS.has(path)) return allowed({ method, path });
    if (isSideEffectGet(path, request.query)) {
      return denied(readonlyResult({ method, path, mode, state }), { method, path });
    }
    return denied(readonlyResult({ method, path, mode, state }), { method, path });
  }

  /* ---------- 闸门 2a：能力注册 ---------- */
  function admit(request = {}) {
    const capability = typeof request.capability === 'string' ? request.capability : '';
    if (state === STATE.FREEZE) return denied(frozenResult(), { capability });
    if (!capability || !request.authId) {
      return denied({ ok: false, code: DENY.UNAUTHORIZED, reason: '能力或授权缺失', readOnly: isReadOnly() }, { capability });
    }
    /* 伴侣态写能力：需用户显式授权 sink:<capability>；读能力（READ_ONLY_SINKS）始终放行。 */
    if (isCompanion() && WRITE_SINKS.includes(capability) && !granted.has('sink:' + capability)) {
      return denied(readonlyResult({ capability, authId: null, mode, state, needGrant: 'sink:' + capability }), { capability });
    }
    return allowed({ capability, authId: request.authId });
  }

  /* ---------- 闸门 3：纯对话通道（唯一 outbound 例外） ----------
     opts 由宿主（桥）构造，只承载服务端拼好的 groundingBlock；绝不把 HTTP body 传进来。 */
  function guardChat(raw = {}, opts = {}) {
    if (state === STATE.FREEZE) return denied(frozenResult(), { channel: 'chat' });
    if (!isCompanion()) {
      return denied({ ok: false, code: DENY.CHAT_CLOSED, reason: '纯对话通道仅在伙伴形态开放', readOnly: isReadOnly() }, { channel: 'chat' });
    }
    const p = sanitizeChatPayload(raw, opts);
    if (!p.ok) return denied(p, { channel: 'chat' });
    stats.chatOutbound += 1;
    /* 审计只记「发生了一次外发 + 丢弃了几个字段 + 人格 id 是否被拒」，不记用户文本。 */
    emit('companion.chat', { ignoredFields: p.ignoredFields.length, personaRejected: p.personaRejected });
    return Object.freeze({
      /* 这里曾硬编码 true：用户已下放部分写能力后，聊天通道依然报「只读」，
         前端与审计拿到的不是内核真相。改为派生值。 */
      ok: true, readOnly: isReadOnly(), mode, state, text: p.text, messages: p.messages,
      persona: p.persona, personaRejected: p.personaRejected,
      groundingChars: p.groundingChars,
    });
  }

  /* ---------- 闸门 2b：工具调用 ---------- */
  function invoke(request = {}) {
    const sink = typeof request.sink === 'string' ? request.sink : '';
    if (state === STATE.FREEZE) return denied(frozenResult(), { sink });
    if (!READ_ONLY_SINKS.includes(sink) && !WRITE_SINKS.includes(sink)) {
      return denied({ ok: false, code: DENY.BAD_REQUEST, reason: '未知 sink，拒绝（fail-closed）', readOnly: isReadOnly() }, { sink });
    }
    if (!request.authId) {
      return denied({ ok: false, code: DENY.UNAUTHORIZED, reason: '授权缺失 / 已撤销', authId: null, readOnly: isReadOnly() }, { sink });
    }
    /* 伴侣态写 sink：需用户显式授权 sink:<sink>；读 sink（READ_ONLY_SINKS）始终放行。 */
    if (isCompanion() && !READ_ONLY_SINKS.includes(sink) && !granted.has('sink:' + sink)) {
      return denied(readonlyResult({ sink, authId: null, mode, state, needGrant: 'sink:' + sink }), { sink });
    }
    return allowed({ sink, authId: request.authId });
  }

  function getStats() { return Object.freeze({ ...stats }); }
  function getMode() { return mode; }
  function getState() { return state; }

  function snapshot() {
    return Object.freeze({
      ok: true,
      mode,
      state,
      readOnly: isReadOnly(),
      readOnlyLocked: isCompanion() && granted.size === 0,
      granted: grantedList(),
      readOnlySinks: [...READ_ONLY_SINKS],
      readOnlyMethods: [...READ_ONLY_METHODS],
      /* 服务端不保存「当前人格」，每轮 chat 回显实际使用的那个；这里给出可用枚举和默认值。 */
      persona: personaSummary(DEFAULT_PERSONA),
      personaIds: [...PERSONA_IDS],
      stats: getStats(),
    });
  }

  /* 暴露授权接口：用户可在伴侣控制面显式开放部分写行为（sink:xxx / op:xxx）。 */
  return Object.freeze({
    getMode, getState, isReadOnly, isCompanion, setMode,
    hide, show, freeze, thaw,
    grant, revoke, has, grantedList,
    guardHttp, guardChat, admit, invoke,
    getStats, snapshot,
  });
}

export default { createCompanionMode, sanitizeChatPayload, MODE, STATE, DENY, CHAT, SINKS, READ_ONLY_SINKS, READ_ONLY_METHODS, SIDE_EFFECT_GET_PATHS };
