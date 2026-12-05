/* 常驻主动开口（resident proactivity）—— 让伙伴「不是只有被问才回应」。
 *
 * 依据前几轮调研，真实生命感的缺口不是「更会说」，而是**有自己的节律**：
 *   · DSH / Superagent：attention-minimal operation、确定性 Gate 零模型、只在必须决策或
 *     结果可用时开口、Mandate 不可变授权、off / observe / auto 默认 observe；
 *   · diva-dsh / ProjectViVy：主动候选由 Policy 决定是否成 Ticket；定时规则挂既有 pass、
 *     不新增定时器、不补历史槽；Outbox / WAL 可回溯；
 *   · Proactivity-Gym 3T / ProAgentBench：不合时宜的打断摧毁信任，「该不该说」最好也只
 *     64.4%，误报造成 alert fatigue；用户更偏好「不在时的异步协助」；
 *   · Dafeiyu Life：**自主意愿不是外发权限** —— 想说 ≠ 允许发。
 *
 * 因此本模块的硬边界：
 *   · 只吃**结构化白名单事件**，不自己抓屏幕 / OCR / 网页（那是 externalEvents 的职责）；
 *   · 判定复用宿主注入的 chainFn（M4 timingGate + M5 白名单模板），共享同一份预算，
 *     **零模型调用、不生成自由文本**，候选文本只来自白名单模板；
 *   · 默认 observe：候选只进可核对的影子账本，emit / emitted 恒 false；
 *   · auto 必须由宿主签发不可变 GRANT，且 revalidate() 复验后才放行；默认拒绝；
 *   · 隐藏期 / 专注 / 免打扰 / 急停一律不 emit，恢复**不补发**；
 *   · 投放只是给前端一条模板文本（表达面），不写盘、不外发、不派任务（能力面永不签发）。
 *
 * 不新增定时器：宿主在既有 lifeIdleTimer 里调 tick()。纯内存、零 IO、零外部依赖。
 */
import { createHash } from 'node:crypto';

const freeze = (v) => Object.freeze(v);
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');

export const MODE = Object.freeze({ OFF: 'off', OBSERVE: 'observe', AUTO: 'auto' });
export const GRANT_SCOPE = Object.freeze({
  AMBIENT_SPEAK: 'companion.ambient.speak',
});
export const EVENT = Object.freeze({
  TICK: 'time.tick',
  IDLE_LONG: 'user.idle-long',
  RETURN: 'user.return',
  MILESTONE: 'task.milestone',
  DONE: 'task.done',
  MOOD_SHIFT: 'affect.mood-shift',
  PERIOD: 'time.period-change',
});
export const EVENT_IDS = Object.freeze(Object.values(EVENT));
export const DENY = Object.freeze({
  BAD_EVENT: 'proactivity-bad-event',
  NO_CHAIN: 'proactivity-no-chain',
  NO_GRANT: 'proactivity-no-grant',
  GRANT_EXPIRED: 'proactivity-grant-expired',
  GRANT_SCOPE: 'proactivity-grant-scope',
  POLICY_DRIFT: 'proactivity-policy-drift',
  FROZEN: 'proactivity-frozen',
  BAD_ACTOR: 'proactivity-bad-actor',
});

/* 影子账本的人类可读理由：用户能一眼看出「为什么刚才没开口」。
   只做机器码 → 固定中文说明的查表，绝不根据上下文生成话术。 */
export const REASON_TEXT = Object.freeze({
  [DENY.FROZEN]: '急停中，不产生新表达',
  'do-not-disturb': '你正在专注 / 免打扰，先不打断',
  'hidden-no-replay': '静默在场期间，恢复后不补发',
  'policy-denied': '政策四字段未全通过，未获表达许可',
  'value-pass': '判定通过，但当前是影子模式，不投放',
  'low-value': '价值 / 时机不足，这次不开口',
  'event-cooldown': '刚说过话 / 同一件事刚提过，先不重复',
});

/* 事件型投放节流（2026-11-14）：真实生活里人不会「每发生一件事就说一句」，
   刚开口过、或同一件事刚提过，都要先缓一缓。只约束内容事件，
   ambient 的 time.tick / period-change 走原有节律，不受影响。
   在 M4 判定**之前**拦下，因此不消耗表达预算。 */
export const EVENT_MIN_GAP_MS = 90 * 1000;      // 任意两次主动开口的最小间隔
export const EVENT_DEDUPE_MS = 5 * 60 * 1000;   // 同一来源同一事件的去重窗口
/* 2026-12-05 桌宠触摸独立通道：90s / 5min 是节律型主动开口的防打扰间隔，
   用户伸手摸模型是明确的「我在陪你」事件，不该被上一条主动搭话压掉。
   触摸走自己的短冷却 + 部位去重，各部位互不干扰；仍保留最小间隔防连点刷屏。 */
export const TOUCH_MIN_GAP_MS = 800;            // 仅防机械连点（双击/误触）；不再挡不同部位
export const TOUCH_ZONE_DEDUPE_MS = 10 * 1000;  // 身体各部位再次被摸的最小间隔
export const TOUCH_HEAD_DEDUPE_MS = 6 * 1000;   // 头脸区更短：摸头本来就该能连着摸
/* 2026-12-05 按 PSD 实测图层细化后的 30 区白名单（与 pet_anime25d.html ZONE_BOXES 一致）。
   旧 10 区名保留为兼容别名，老客户端 / 已有测试不会失效。 */
const TOUCH_ZONE_RE = /^(head|hair|shoulder|hand|chest|waist|accent|skirt|leg|body|eye_left|eye_right|mouth|forehead|cheek_left|cheek_right|chin|face|headwear|front_hair|back_hair_l|back_hair_r|back_hair_top|neck|handwear_[1-6]|bag|plush|bead|topwear_upper|topwear_lower|bottomwear_[123]|legwear|footwear)$/;
const TOUCH_HEAD_ZONE_RE = /^(head|hair|eye_left|eye_right|mouth|forehead|cheek_left|cheek_right|chin|face|headwear|front_hair|back_hair_l|back_hair_r|back_hair_top)$/;

export const DEFAULT_TTL_MS = 30 * 60 * 1000;   // 授权最长 30 分钟，需重新签发
export const MAX_TTL_MS = 2 * 60 * 60 * 1000;
export const MAX_LOG = 500;

/** 时间感：只从宿主给的时间戳派生「时段 / 离开多久」，绝不编造「我等了你很久」。 */
export function senseTime(at, lastActivityAt) {
  const t = Number.isFinite(Number(at)) ? Number(at) : Date.now();
  const last = Number.isFinite(Number(lastActivityAt)) ? Number(lastActivityAt) : t;
  const h = new Date(t).getHours();
  const period = h < 6 ? 'deep-night' : h < 11 ? 'morning' : h < 18 ? 'day' : h < 23 ? 'evening' : 'night';
  const quiet = period === 'deep-night' || period === 'night';
  return freeze({
    at: t, lastActivityAt: last, awayMs: Math.max(0, t - last),
    period, quiet,
    /* 只给结构事实，不给任何「思念 / 等待」叙事。 */
    narrative: false,
  });
}

export function createLifeProactivity(opts = {}) {
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  const chainFn = typeof opts.chain === 'function' ? opts.chain : null;
  /* 事件型冷却可随开口频率档位调整（2026-11-22）。默认仍返回模块常量，
     不传 gaps 的既有调用方（含全部单测）行为逐字不变。 */
  const gapsFn = typeof opts.gaps === 'function' ? opts.gaps : null;
  const policyVersion = String(opts.policyVersion || 'orb-proactivity-v1');
  const nowActor = typeof opts.actor === 'string' && opts.actor ? opts.actor : 'host';
  const log = [];
  const grants = new Map();          // id -> frozen GRANT
  const pending = [];                // 授权后待前端领取的模板文本
  let mode = MODE.OBSERVE;
  let seq = 0;
  let lastActivityAt = clock();
  let lastTickAt = 0;
  let lastPeriod = senseTime(clock(), lastActivityAt).period;
  let emitted = 0;
  let suppressed = 0;
  let ticks = 0;
  let lastEmittedAt = 0;
  let lastTouchAt = 0;           // 触摸独立冷却；与节律开口互不干扰
  const eventSeen = new Map();   // dedupeKey -> 最后一次真的投放时间

  function currentGaps() {
    let minGap = EVENT_MIN_GAP_MS;
    let dedupe = EVENT_DEDUPE_MS;
    if (gapsFn) {
      try {
        const g = gapsFn() || {};
        if (Number.isFinite(Number(g.minGapMs)) && Number(g.minGapMs) > 0) minGap = Number(g.minGapMs);
        if (Number.isFinite(Number(g.dedupeMs)) && Number(g.dedupeMs) > 0) dedupe = Number(g.dedupeMs);
      } catch { /* 宿主读档失败就退回常量，不因偏好读取出错而放开闸门 */ }
    }
    return { minGap, dedupe };
  }

  const emit = (type, data = {}) => {
    try { opts.eventSink && opts.eventSink(freeze({ type, at: clock(), ...data })); } catch {}
  };

  /** 宿主签发不可变 GRANT。只有宿主代码能调，HTTP body 无法构造（不暴露给前端）。 */
  function issueGrant(input = {}) {
    const o = input && typeof input === 'object' ? input : {};
    if (o.actor !== nowActor) return freeze({ ok: false, code: DENY.BAD_ACTOR, reason: '授权只能由宿主签发' });
    const scope = String(o.scope || GRANT_SCOPE.AMBIENT_SPEAK);
    if (scope !== GRANT_SCOPE.AMBIENT_SPEAK) {
      return freeze({ ok: false, code: DENY.GRANT_SCOPE, reason: '只允许表达面 scope，能力面永不签发' });
    }
    const at = clock();
    const ttl = Math.min(MAX_TTL_MS, Math.max(1000, Number(o.ttlMs) || DEFAULT_TTL_MS));
    seq += 1;
    const id = 'grant-' + seq + '-' + sha(policyVersion + ':' + at + ':' + seq).slice(0, 12);
    const g = freeze({
      id, policyVersion, actor: nowActor, scope,
      issuedAt: at, expiresAt: at + ttl,
      receipt: sha(id + ':' + at + ':' + policyVersion + ':' + scope),
      /* 显式能力面全否：授权表达不等于授权执行。 */
      capabilities: freeze({ write: false, dispatch: false, tools: false, outbound: false }),
      revoked: false,
    });
    grants.set(id, g);
    emit('proactivity.grant', { id, expiresAt: g.expiresAt });
    return freeze({ ok: true, grant: g });
  }

  function revokeGrant(id) {
    const g = grants.get(String(id || ''));
    if (!g) return freeze({ ok: false, reason: '未找到授权' });
    const next = freeze({ ...g, revoked: true });
    grants.set(g.id, next);
    return freeze({ ok: true, grant: next });
  }

  /** 复验：过期 / 撤销 / policyVersion 漂移 / scope 越界 / 能力面被篡改 → 一律失效。 */
  function revalidate(at = clock()) {
    let active = 0;
    for (const [id, g] of grants) {
      let bad = g.revoked || g.policyVersion !== policyVersion || g.scope !== GRANT_SCOPE.AMBIENT_SPEAK;
      if (!Number.isFinite(Number(g.expiresAt)) || Number(g.expiresAt) <= Number(at)) bad = true;
      if (g.capabilities && Object.values(g.capabilities).some(Boolean)) bad = true;
      if (bad) grants.set(id, freeze({ ...g, revoked: true, revokedReason: 'revalidate-failed' }));
      else active += 1;
    }
    return freeze({ ok: true, active, total: grants.size, at });
  }

  function hasActiveGrant(at = clock()) {
    revalidate(at);
    for (const g of grants.values()) if (!g.revoked) return true;
    return false;
  }

  /** 形态/注意力事实只能由宿主给，HTTP body 进不来。 */
  function setMode(next, at = clock()) {
    if (![MODE.OFF, MODE.OBSERVE, MODE.AUTO].includes(next)) {
      return freeze({ ok: false, code: DENY.BAD_EVENT, reason: 'mode 只能是 off / observe / auto' });
    }
    if (next === MODE.AUTO && !hasActiveGrant(at)) {
      return freeze({ ok: false, code: DENY.NO_GRANT, reason: 'auto 需宿主签发有效 GRANT，默认拒绝' });
    }
    mode = next;
    return freeze({ ok: true, mode, grantRequired: next === MODE.AUTO });
  }

  function noteActivity(at = clock()) {
    lastActivityAt = Number.isFinite(Number(at)) ? Number(at) : clock();
    return freeze({ ok: true, at: lastActivityAt });
  }

  /** 单个结构化事件：M4 判定 → 政策四字段 → 授权 → 影子/投放。 */
  function observe(input = {}, form = {}) {
    const o = input && typeof input === 'object' ? input : {};
    const f = form && typeof form === 'object' ? form : {};
    const event = String(o.event || '');
    if (!EVENT_IDS.includes(event)) {
      return freeze({ ok: false, code: DENY.BAD_EVENT, reason: '未知事件，fail-closed', event });
    }
    const at = Number.isFinite(Number(o.at)) ? Number(o.at) : clock();
    const sense = senseTime(at, lastActivityAt);
    const intent = o.intent === 'decision-required' ? 'decision-required' : 'ambient';
    const userState = ['focus', 'dnd', 'idle'].includes(o.userState) ? o.userState : (f.userState || 'idle');

    /* 结构化来源只记 id（宿主内部枚举），绝不收用户文本 / 事件原文。
       面板能回答「刚才是因为哪件事开口」，但看不到任何内容。 */
    const eventDriven = ![EVENT.TICK, EVENT.PERIOD, EVENT.IDLE_LONG].includes(event);
    /* 部位只认宿主白名单：head/hair/hand/accent/body，且必须与 pet.touch 事件同时到。
       HTTP body 里的 zone 字符串即便伪造也过不了白名单正则。 */
    const touchZone = event === EVENT.MOOD_SHIFT && TOUCH_ZONE_RE.test(String(o.zone || ''))
      ? String(o.zone) : '';
    const isTouch = !!touchZone;
    const source = typeof o.source === 'string' && o.source
      ? o.source.slice(0, 48) : (eventDriven ? 'host' : null);
    /* 去重键带部位：摸头和摸手是两件事，各走各的冷却，不再共用一个键
       导致「摸过一次头之后摸手也不说话」。 */
    const dedupeKey = String(source || '') + ':' + event + (isTouch ? ':' + touchZone : '');

    /* 事件型冷却：只在「真的投放过」之后生效，被政策 / M4 拦下的尝试不占冷却，
       否则一次误拦会让同一件事整个窗口都再也说不出来。
       触摸走独立短冷却（全局 6s + 同部位 10s），与节律开口的 90s/5min 完全隔离。 */
    const { minGap, dedupe } = currentGaps();
    const gap = isTouch ? TOUCH_MIN_GAP_MS : minGap;
    /* 摸头/头发比身体其他部位更短：符合「摸头本来就该能连着摸」的常识。 */
    const dedupeWindow = isTouch
      ? (TOUCH_HEAD_ZONE_RE.test(String(touchZone || '')) ? TOUCH_HEAD_DEDUPE_MS : TOUCH_ZONE_DEDUPE_MS)
      : dedupe;
    const lastAt = isTouch ? lastTouchAt : lastEmittedAt;
    if (eventDriven && lastAt &&
        ((at - lastAt) < gap ||
         (eventSeen.has(dedupeKey) && (at - eventSeen.get(dedupeKey)) < dedupeWindow))) {
      seq += 1;
      const candidate = freeze({
        id: 'cand-' + seq, at, event, intent, period: sense.period, awayMs: sense.awayMs,
        userState, wouldEmit: false, emitted: false, text: null,
        reason: 'event-cooldown', reasonText: REASON_TEXT['event-cooldown'],
        mode, shadow: mode === MODE.OBSERVE, replay: false, source,
        ...(isTouch ? { zone: touchZone } : {}),
        generatedText: false, modelCalls: 0, writes: 0, outbound: 0, narrative: false,
      });
      log.push(candidate);
      if (log.length > MAX_LOG) log.shift();
      suppressed += 1;
      emit('proactivity.candidate', { event, wouldEmit: false, emitted: false });
      return freeze({ ok: true, candidate, sense, decision: null, admitted: false,
        policyOk: false, cooled: true });
    }

    /* 没显式给 value / interruption 时，交给宿主注入的后果预测算：
       事件型走「事件先验 + 新鲜度」独立口径，不再靠 awayMs / 沉默压力。
       显式传了就优先用（保持既有单测与 tick 的行为不变）。 */
    let value = Number.isFinite(Number(o.value)) ? Number(o.value) : null;
    let interruption = Number.isFinite(Number(o.interruption)) ? Number(o.interruption) : null;
    if (value === null || interruption === null) {
      let forecast = null;
      if (typeof opts.predict === 'function') {
        try {
          forecast = opts.predict(event, {
            sense, userState, at, value: value === null ? 0.35 : value,
            freshnessMs: Math.max(0, Number(o.freshnessMs) || 0),
            decisionRequired: intent === 'decision-required',
          }) || null;
        } catch { forecast = null; }
      }
      if (value === null) value = forecast && Number.isFinite(Number(forecast.value))
        ? Number(forecast.value) : 0.6;
      if (interruption === null) interruption = forecast && Number.isFinite(Number(forecast.interruption))
        ? Number(forecast.interruption) : (sense.quiet ? 0.8 : 0.2);
    }

    /* 判定链复用宿主注入的 M4 + M5，共享预算；没有链就 fail-closed。
       宿主已经跑过一次 M4 时（例如 /api/companion/life/event）直接复用它的 decision，
       避免同一条事件把 ambient 预算扣两次。 */
    const chain = o.chainDecision && typeof o.chainDecision === 'object'
      ? o.chainDecision
      : (chainFn ? chainFn(event, {
        intent, value, interruption, userState, decisionRequired: intent === 'decision-required',
      }) : null);
    const decision = chain && chain.decision ? chain.decision : null;
    const admitted = !!(decision && decision.emit === true);
    const text = chain && chain.text ? String(chain.text) : null;

    /* 四字段只认宿主形态快照里的显式 true，缺一即拒。 */
    const policyOk = f.consent === true && f.reversible === true
      && f.proportionate === true && f.userControl === true && admitted;
    const frozen = f.frozen === true;
    const hidden = f.hidden === true;
    const noDisturb = userState === 'focus' || userState === 'dnd';
    const blocked = frozen || hidden || noDisturb || !policyOk;

    /* 表达面授权：observe 恒不投放；auto 还必须有未失效的 GRANT。 */
    const grantOk = mode === MODE.AUTO && hasActiveGrant(at) && !blocked && !!text;
    const wouldEmit = admitted && !blocked;
    const didEmit = grantOk;

    if (blocked) suppressed += 1;
    if (didEmit) {
      emitted += 1;
      lastEmittedAt = at;
      if (isTouch) lastTouchAt = at;
      if (eventDriven) eventSeen.set(dedupeKey, at);
      /* decisionRequired 随候选一起进桥内 sayQueue：主动开口那一步要用它决定
         「说一句」还是「把待决策的事说清楚」。只认服务端判定，前端只回传 id。 */
      /* topic：宿主 chain 顺手带下来的「素材卡」结构化描述（id / 分类 / 动作提案）。
         它只是给前端画一张卡，**不是执行凭据**：这里不会调它、也不会改任何能力位。
         没有就整个字段不出现，保持 pending 条目的形状对老前端不变。 */
      const topic = chain && chain.topic && typeof chain.topic === 'object' ? chain.topic : null;
      const item = { id: 'p-' + (++seq), at, event, text, template: true,
        decisionRequired: intent === 'decision-required',
        generatedText: false, modelCalls: 0, writes: 0, outbound: 0 };
      /* 部位随候选一路带到 proactiveContext()，模型才知道摸的是头还是手。 */
      if (isTouch) item.zone = touchZone;
      if (topic) item.topic = topic;
      pending.push(freeze(item));
      if (pending.length > 50) pending.shift();
    }

    seq += 1;
    const reason = frozen ? DENY.FROZEN
      : blocked ? (noDisturb ? 'do-not-disturb' : hidden ? 'hidden-no-replay' : 'policy-denied')
        : (admitted ? 'value-pass' : 'low-value');
    const candidate = freeze({
      id: 'cand-' + seq, at, event, intent, period: sense.period, awayMs: sense.awayMs,
      userState, wouldEmit, emitted: didEmit, text: didEmit ? text : null, source,
      ...(isTouch ? { zone: touchZone } : {}),
      reason, reasonText: REASON_TEXT[reason] || '未放行',
      mode, shadow: mode === MODE.OBSERVE,
      replay: false,                 // 隐藏期不补发
      generatedText: false, modelCalls: 0, writes: 0, outbound: 0,
      narrative: false,              // 不编造「我一直在等你」
    });
    log.push(candidate);
    if (log.length > MAX_LOG) log.shift();
    emit('proactivity.candidate', { event, wouldEmit, emitted: didEmit });
    return freeze({ ok: true, candidate, sense, decision, admitted, policyOk });
  }

  /** 常驻循环：宿主在既有 tick 里调，不新增定时器。只产出结构化 ambient 候选。 */
  function tick(input = {}, form = {}) {
    const o = input && typeof input === 'object' ? input : {};
    const at = Number.isFinite(Number(o.at)) ? Number(o.at) : clock();
    ticks += 1;
    lastTickAt = at;
    const sense = senseTime(at, lastActivityAt);
    const out = [];
    /* 时段切换：一天里节律变化，是一次合法的 ambient 触发点。 */
    if (sense.period !== lastPeriod) {
      lastPeriod = sense.period;
      out.push(observe({ event: EVENT.PERIOD, at, value: 0.5, userState: o.userState }, form));
    }
    /* 主动开口能不能落地，取决于「想不想说」×「现在说不打扰」：
       · 想不想说：宿主按情绪派生 v（默认 0.35~0.6），只是倾向；
       · 打不打扰：用户刚交互过就高（不插话），久离后低（正是主动关心的时机），
         夜深恒高（不打扰休息）。
       旧实现把打断成本写死 0.5、价值原样继承 0.35~0.6，代进 score=value-0.6*interruption
       后恒低于阈值 0.35 —— 5 分钟 tick 一句都出不来，只剩开场问候。这正是
       「除了第一句再不主动开口」的根因。这里同时修正「价值区间」与「打断成本」：
       久离时把价值抬到可开口区间（情绪仍决定抬多高），活跃时保持沉默。

       G3（2026-11-13）：这两个数不再在这里手调 —— 宿主注入 predict（后果预测）
       就把「开口收益 / 打断代价 / 不说损失」的期望值账直接拿过来；没有 predict
       才退回本模块的兜底公式（保持既有单测与冒烟语义不变）。 */
    const v = Number.isFinite(Number(o.value)) ? Math.max(0, Math.min(1, Number(o.value))) : 0.35;
    const awayMin = sense.awayMs / 60000;
    const idle = Math.max(0, Math.min(1, (awayMin - 5) / 10));    // 离开 5min 起算，15min 达满
    const fallbackValue = Math.min(0.85, v + 0.35 * idle);
    const fallbackInterrupt = sense.quiet ? 0.9 : (0.55 - 0.45 * idle);   // 0.55（刚活跃）→ 0.10（久离）
    let forecast = null;
    if (typeof opts.predict === "function") {
      try { forecast = opts.predict(EVENT.TICK, { sense, userState: o.userState, at, value: v }) || null; } catch { forecast = null; }
    }
    const momentValue = forecast && Number.isFinite(Number(forecast.value)) ? Number(forecast.value) : fallbackValue;
    const interrupt = forecast && Number.isFinite(Number(forecast.interruption))
      ? Number(forecast.interruption) : fallbackInterrupt;
    const r = observe({ event: EVENT.TICK, at, value: momentValue,
      interruption: interrupt, userState: o.userState }, form);
    /* 把预测结论一并挂在候选上：面板能看出「这次为什么没开口」是价值不够、
       还是被打断代价压住了，而不是只看到一个 low-value。 */
    out.push(forecast ? freeze({ ...r, forecast }) : r);
    return freeze({ ok: true, at, ticks, sense, candidates: freeze(out.map((x) => x.candidate || null)) });
  }

  /** 前端领取待投放模板文本；领取即出队，不重复投放。
      predicate 可选：2026-12-05 用于「看过才放下一条」闸门下只放行触摸候选，
     攒着的节律候选继续等 seen，避免用户摸一下就一口气吐一串。 */
  function drainPending(predicate) {
    const want = typeof predicate === 'function' ? predicate : null;
    const out = [], keep = [];
    for (const it of pending) (want && !want(it) ? keep : out).push(it);
    pending.length = 0;
    for (const it of keep) pending.push(it);
    const items = freeze(out);
    return freeze({ ok: true, items, count: items.length, modelCalls: 0 });
  }

  function snapshot() {
    revalidate();
    return freeze({
      ok: true, mode, autoEmit: mode === MODE.AUTO,
      resident: true, timerAdded: false,       // 挂既有 tick，未新增定时器
      policyVersion, ticks, lastTickAt, lastActivityAt,
      candidates: log.length, emitted, suppressed,
      pending: pending.length,
      lastEmittedAt: lastEmittedAt || null,
      eventCooldownMs: currentGaps().minGap, eventDedupeMs: currentGaps().dedupe,
      baseEventCooldownMs: EVENT_MIN_GAP_MS, baseEventDedupeMs: EVENT_DEDUPE_MS,
      grants: freeze({ total: grants.size, active: [...grants.values()].filter((g) => !g.revoked).length }),
      recent: freeze(log.slice(-8)),
      modelCalls: 0, writes: 0, outbound: 0, generatedText: false,
      capabilityGrantsIssued: false,
    });
  }

  return freeze({
    observe, tick, noteActivity, issueGrant, revokeGrant, revalidate, hasActiveGrant,
    setMode, drainPending, snapshot, candidates: () => freeze(log.slice()),
    reset: () => { log.length = 0; pending.length = 0; grants.clear(); eventSeen.clear();
      mode = MODE.OBSERVE; emitted = 0; suppressed = 0; ticks = 0; lastEmittedAt = 0;
      return freeze({ ok: true }); },
  });
}

export default { createLifeProactivity, senseTime, MODE, GRANT_SCOPE, EVENT, EVENT_IDS, DENY, REASON_TEXT,
  EVENT_MIN_GAP_MS, EVENT_DEDUPE_MS };
