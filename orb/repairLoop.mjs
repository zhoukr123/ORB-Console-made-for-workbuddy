/* repairLoop.mjs — 冲突与修复（2026-11-13 必须补的一项）
 *
 * 依据（本轮查到的实证，不是凭感觉）：
 *  · 道歉在**工具性失败**（事没办成 / 答错）上有效，能立刻减缓信任下滑；
 *  · 道歉在**象征性失败**（没被理解 / 越界 / 态度冒犯）上会**反噬** —— 降低被感知的
 *    真诚与公正；这时该做的是承认对方处境合理 + 说明边界 + 校准期待，不是反复道歉；
 *  · **沉默是最差解**：用户会把它读成「不在乎」，哪怕不完美的回应也比不回应好；
 *  · 感知公正是信任与继续使用的最强预测因子 —— 修复必须带**可核验回执**
 *    （哪里错了 / 已经改了什么 / 下一步怎么走），而不只是语气软下来；
 *  · 信任恢复要靠**连续干净轮次**，不靠一句道歉；期间权限与主动性都要降档。
 *
 * 纪律：确定性状态机、零模型、零 IO。它决定「该不该道歉、该说什么结构」，
 * 具体台词交给表达层，不在这里生成。
 */
const freeze = (v) => Object.freeze(v);

export const INCIDENT = freeze({
  INSTRUMENTAL: 'instrumental',  // 事没办成 / 答错 / 给错方案
  SYMBOLIC: 'symbolic',          // 没被理解 / 越界 / 态度 / 价值冒犯
  REVOCATION: 'revocation',      // 用户撤回了授权或收窄了边界
  SILENCE: 'silence',            // 该回应却没有回应（最差）
});

export const ACTION = freeze({
  APOLOGIZE: 'apologize-and-fix',      // 工具性失败：短道歉 + 修复回执
  RECALIBRATE: 'acknowledge-and-recalibrate', // 象征性失败：承认处境 + 说明边界 + 校准期待
  CONFIRM_BOUNDARY: 'confirm-boundary', // 撤回授权：确认边界，不解释成冒犯
  REOPEN: 'reopen-and-answer',          // 沉默之后：先补上回应
});

/* 严重度：只影响「降档多久」与「要不要主动提修复」，不影响是否回应（永远要回应）。 */
export const SEVERITY = freeze({ LOW: 1, MID: 2, HIGH: 3 });
const CLEAN_TURNS_BY_SEVERITY = freeze({ 1: 1, 2: 2, 3: 3 });

const str = (v, n = 80) => String(v == null ? '' : v).trim().slice(0, n);

/** 分类：调用方给结构事实，不给原文。 */
export function classify(input = {}) {
  const o = input && typeof input === 'object' ? input : {};
  const kind = str(o.kind, 24);
  const severity = [1, 2, 3].includes(Number(o.severity)) ? Number(o.severity) : SEVERITY.MID;
  if (kind === 'revoked') return freeze({ ok: true, incident: INCIDENT.REVOCATION, severity, apology: false });
  if (kind === 'silent') return freeze({ ok: true, incident: INCIDENT.SILENCE, severity, apology: false });
  if (kind === 'misunderstood' || kind === 'boundary' || kind === 'tone') {
    return freeze({ ok: true, incident: INCIDENT.SYMBOLIC, severity, apology: false });
  }
  if (kind === 'task-failed' || kind === 'wrong-answer' || kind === 'bad-plan') {
    return freeze({ ok: true, incident: INCIDENT.INSTRUMENTAL, severity, apology: true });
  }
  /* 认不出来按工具性处理：至少先承认没做好，别装作没事。 */
  return freeze({ ok: true, incident: INCIDENT.INSTRUMENTAL, severity, apology: true });
}

/**
 * 修复计划：给表达层的结构与禁区。
 * receipt 是**可核验**的四要素，缺哪项就写「还没确认」，不许编。
 */
export function plan(input = {}) {
  const c = classify(input);
  const o = input && typeof input === 'object' ? input : {};
  const receipt = freeze({
    whatFailed: str(o.whatFailed, 120) || '还没确认是哪一步出的问题',
    changed: str(o.changed, 120) || '这一轮还没改任何东西',
    nextStep: str(o.nextStep, 120) || '下一步先复现一次再动手',
    verify: str(o.verify, 120) || '还没验证',
    fabricated: false,
  });
  let action = ACTION.APOLOGIZE, tone = 'soft', allowDisagree = true;
  if (c.incident === INCIDENT.SYMBOLIC) { action = ACTION.RECALIBRATE; tone = 'steady'; }
  else if (c.incident === INCIDENT.REVOCATION) { action = ACTION.CONFIRM_BOUNDARY; tone = 'calm'; }
  else if (c.incident === INCIDENT.SILENCE) { action = ACTION.REOPEN; tone = 'warm'; }
  return freeze({
    ok: true,
    incident: c.incident,
    severity: c.severity,
    action,
    tone,
    /* 关键实证：象征性失败里道歉会反噬，所以这里明确禁止「反复道歉」。 */
    apology: c.incident === INCIDENT.INSTRUMENTAL,
    repeatedApology: false,
    mustRespond: true,
    allowDisagree,
    receipt,
    avoid: freeze(c.incident === INCIDENT.SYMBOLIC
      ? ['连续道歉', '替对方下结论', '过度自证动机']
      : ['沉默', '只道歉不说明改了什么', '把责任推给环境']),
    cleanTurnsNeeded: CLEAN_TURNS_BY_SEVERITY[c.severity] || 2,
    modelCalls: 0,
  });
}

/** 修复状态机：开一次事件 → 连续干净轮次攒够 → 才恢复信任与主动性档位。 */
export function createRepairLoop(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const now = typeof o.now === 'function' ? o.now : Date.now;
  const history = [];
  let open = null;          // 当前未修复事件
  const stats = { opened: 0, resolved: 0, silentIncidents: 0, downgrades: 0 };

  function begin(input = {}) {
    const p = plan(input);
    /* 同时只跟一件：新的冲突覆盖旧的，但旧的记为 unresolved，不假装修好了。 */
    if (open && !open.resolved) { open.resolved = false; open.supersededAt = now(); }
    open = {
      id: 'rep-' + (history.length + 1),
      at: now(), incident: p.incident, severity: p.severity,
      action: p.action, receipt: p.receipt, clean: 0,
      needed: p.cleanTurnsNeeded, resolved: false,
    };
    history.push(open);
    stats.opened += 1;
    stats.downgrades += 1;
    if (p.incident === INCIDENT.SILENCE) stats.silentIncidents += 1;
    return freeze({ ok: true, plan: p, state: view(), downgraded: true });
  }

  /** 一次干净轮次：回应到位、没有新冲突。攒够 needed 才关单。 */
  function cleanTurn() {
    if (!open || open.resolved) return freeze({ ok: true, open: false, state: view() });
    open.clean += 1;
    if (open.clean >= open.needed) {
      open.resolved = true;
      open.resolvedAt = now();
      stats.resolved += 1;
      return freeze({ ok: true, open: false, restored: true, state: view() });
    }
    return freeze({ ok: true, open: true, remaining: open.needed - open.clean, state: view() });
  }

  /** 又出事了：重置干净计数，不叠加新事件。 */
  function setback(note = '') {
    if (!open || open.resolved) return freeze({ ok: true, open: false, state: view() });
    open.clean = 0;
    open.setbackAt = now();
    if (note) open.setbackNote = str(note, 60);   // 只存标记，不存原话
    return freeze({ ok: true, open: true, remaining: open.needed, state: view() });
  }

  function view() {
    const active = !!(open && !open.resolved);
    return freeze({
      open: active,
      incident: active ? open.incident : '',
      action: active ? open.action : '',
      clean: open ? open.clean : 0,
      needed: open ? open.needed : 0,
      /* 修复期内：主动性降档、信任增益打折 —— 这不是惩罚，是「先证明再要权限」。 */
      proactivityScale: active ? 0.5 : 1,
      trustGainScale: active ? 0.4 : 1,
      mustNotBeSilent: active,
      history: history.slice(-10).map((h) => freeze({
        id: h.id, at: h.at, incident: h.incident, severity: h.severity,
        resolved: !!h.resolved, clean: h.clean,
      })),
      modelCalls: 0,
    });
  }

  return freeze({
    begin, cleanTurn, setback, plan, classify, view,
    stats: () => freeze({ ...stats, open: !!(open && !open.resolved), total: history.length }),
    reset: () => { open = null; history.length = 0; return freeze({ ok: true }); },
  });
}

export default { INCIDENT, ACTION, SEVERITY, classify, plan, createRepairLoop };
