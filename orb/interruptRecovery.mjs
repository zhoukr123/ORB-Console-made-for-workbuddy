/* interruptRecovery.mjs — 打断恢复：被打断的那一轮怎么收尾、下一轮怎么接
 * （2026-11-13，用户要求「看打断恢复怎么做，搜前沿方案」）
 *
 * ── 前沿依据（本轮检索，2026）────────────────────────────────────────────
 *  · 真正的失败点不是「没停嘴」，而是 **state repair**：几乎每个团队踩的坑都是
 *    「模型生成了 120 词、TTS 念到第 20 词被打断，历史里却存了完整 120 词」→
 *    下一轮模型以为用户全听到了，于是说「正如我刚才说的」，或者跳过用户根本没听到的步骤。
 *    修法是把 assistant 那条历史截断到**实际送达**处，并标 `interrupted`。
 *  · ContinuityBench（Gulati, CTB@ICML 2026）的「Context Paradox」：被打断后恢复，
 *    给**完整历史**反而比给**结构化摘要**更差（h1 30.6% > h2 27.8% > h0 25.6%）。
 *    原因：全历史把「误导框」和「脆的中间态」一起搬回来，agent 会去自圆其说或按过时计划走。
 *    → 恢复上下文用 h1：意图帧 + 已送达 + 待办，**不搬正文**。
 *  · 打断分型（IHBench 2026 / 生产实践共识）：backchannel（「嗯嗯」「继续」）不是打断；
 *    把它当打断会让 agent 在用户正鼓励它说的时候停下，比反应慢更破坏结构。
 *    correction / impatient / topic-switch / pushback / takeover 各自要有不同收尾。
 *  · 「Never replay an assistant audio fragment automatically unless you know whether it was heard」
 *    —— 不自动重说。要接就等他问，或在下一轮里自然地把没说完的补上。
 *  · 同一处反复被打断两次以上 = 不是打断问题，是太啰嗦。这时该减半，不是重说。
 *
 * ── 边界 ──────────────────────────────────────────────────────────────────
 * 纯逻辑：零模型、零 IO、零随机。**不存任何原文**，只存
 * 「意图标签 + 字符数 + 送达比例 + 分型」。正文本来就活在会话历史里，这里只管边界。
 */
const freeze = (v) => Object.freeze(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v) || 0));

const SEC = 1000;
const MIN = 60 * SEC;

/* 一轮回复多久还算「可能正在被听」。超过这个窗口就不再算打断，当作正常的下一条消息。 */
export const WINDOW_MS = 5 * MIN;
/* 被打断的记录保留多久（供「刚才说到哪」查）。 */
export const STALE_MS = 30 * MIN;
/* 短于这个字数才可能是 backchannel（「嗯嗯」「继续」都在这儿）。 */
const SHORT_MAX = 8;

export const KIND = freeze({
  backchannel: 'backchannel',   // 嗯嗯 / 继续 / 对 —— 不是打断，别停
  takeover: 'takeover',         // 停 / 等一下 / 别说了 —— 立刻让位
  impatient: 'impatient',       // 直接说结论 / 跳过 / 别啰嗦 —— 让位 + 减半
  correction: 'correction',     // 不对 / 我是说 / 应该是 —— 改的是内容，不是要停
  topicSwitch: 'topic-switch',  // 换个话题 / 先不说这个 —— 让位 + 记住旧任务
  pushback: 'pushback',         // 你搞错了 / 凭什么 —— 先接住，不辩解
  unclear: 'unclear',
});

/* 判定顺序即优先级：backchannel 先判（否则「嗯嗯」会被后面的词表抢走）。 */
const BACKCHANNEL = freeze([
  '嗯', '嗯嗯', '恩', '对对', '对', '是的', '是', '好', '好的', '好嘞', '行', '可以',
  '继续', '接着说', '然后呢', '你说', 'ok', 'okay', 'yeah', 'mm', 'hmm', '收到',
]);
const TAKEOVER = freeze([
  '别说了', '停一下', '停下', '先停', '等一下', '等等', '打断一下', '打住', '别念了',
  '闭嘴', '安静', 'stop', 'hold on', 'wait',
]);
const IMPATIENT = freeze([
  '说重点', '直接说', '直接给结论', '结论', '跳过', '别啰嗦', '太长了', '简短', '简short',
  '不要解释', '少说点', '快点',
]);
const CORRECTION = freeze([
  '不对', '不是', '我是说', '应该是', '错了', '改一下', '更正', '其实', '那个不是',
  'no,', 'actually',
]);
const TOPIC_SWITCH = freeze([
  '换个话题', '先不说这个', '不说这个了', '聊点别的', '另外', '顺便问', '换一个',
]);
const PUSHBACK = freeze([
  '你搞错', '你错了', '凭什么', '你没懂', '不是这个意思', '答非所问', '胡说', '瞎说',
]);

function hit(text, words) {
  for (const w of words) if (text.includes(w)) return w;
  return '';
}

/** 这句话算不算打断、算哪一类。确定性词表，可审计、可单测。 */
export function classify(text) {
  const raw = String(text == null ? '' : text);
  const t = raw.trim().toLowerCase();
  if (!t) return freeze({ kind: KIND.unclear, isInterruption: false, cue: '', why: 'empty' });

  /* backchannel：必须**短**且不含任何「让位」类信号。「嗯，但是我觉得不行」不是 backchannel。 */
  if (t.length <= SHORT_MAX) {
    const b = hit(t, BACKCHANNEL);
    if (b && !hit(t, TAKEOVER) && !hit(t, CORRECTION) && !hit(t, PUSHBACK)) {
      return freeze({ kind: KIND.backchannel, isInterruption: false, cue: b, why: 'backchannel' });
    }
  }

  const take = hit(t, TAKEOVER);
  if (take) return freeze({ kind: KIND.takeover, isInterruption: true, cue: take, why: 'takeover' });
  const imp = hit(t, IMPATIENT);
  if (imp) return freeze({ kind: KIND.impatient, isInterruption: true, cue: imp, why: 'impatient' });
  /* pushback 要排在 correction 之前：「你搞错了」是质疑结论，不是纠正某个字段。
     两个词表都含「错了 / 不对」，先到先得会把它判成内容纠正，收尾动作就错了。 */
  const pb = hit(t, PUSHBACK);
  if (pb) return freeze({ kind: KIND.pushback, isInterruption: true, cue: pb, why: 'pushback' });
  const cor = hit(t, CORRECTION);
  if (cor) return freeze({ kind: KIND.correction, isInterruption: true, cue: cor, why: 'correction' });
  const sw = hit(t, TOPIC_SWITCH);
  if (sw) return freeze({ kind: KIND.topicSwitch, isInterruption: true, cue: sw, why: 'topic-switch' });

  /* 没命中词表：只要有实质内容，就按「接管发言权」算 —— 用户已经在说别的事了。
     这一条很关键：大多数打断根本不会说「停」，而是直接开始问下一个问题。 */
  if (t.length > SHORT_MAX) {
    return freeze({ kind: KIND.takeover, isInterruption: true, cue: '', why: 'took-floor' });
  }
  return freeze({ kind: KIND.unclear, isInterruption: false, cue: '', why: 'too-short' });
}

/** 用户这句话是不是在要求「接着说 / 刚才说到哪」。 */
const RESUME_ASK = freeze([
  '接着说', '继续说', '刚才说到', '刚才说', '你刚说', '说到哪', '然后呢', '继续说完',
  '再讲', '后面呢', '剩下的', '没说完',
]);
export function asksToResume(text) {
  const t = String(text == null ? '' : text).trim();
  if (!t) return false;
  return RESUME_ASK.some((w) => t.includes(w));
}

/**
 * 追踪「正在说、被谁打断、说到哪」。
 * @param {{ now?:() => number, windowMs?: number, staleMs?: number }} opts
 */
export function createInterruptTracker(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const windowMs = Math.max(SEC, Number(o.windowMs) || WINDOW_MS);
  const staleMs = Math.max(windowMs, Number(o.staleMs) || STALE_MS);
  /* 桥自己不知道「播到第几个字」——只有面板知道。所以送达位置默认按「假定全部送达」起手，
     面板一上报就改成真实值。另加一道超时兜底：回复发出这么久之后再说的话，
     默认当作「上一轮已经播完了」，不再算打断（普通回复的 TTS 也就十几二十秒）。 */
  const autoDoneMs = Math.max(SEC, Number(o.autoDoneMs) || 30 * SEC);

  /* 当前这一轮（可能还在被听）。turn 只存结构化事实，不存正文。 */
  let live = null;
  /* 最近一次被打断的轮次：供 handoff / 「刚才说到哪」用。 */
  let last = null;
  let seq = 0;
  let interruptions = 0;
  let backchannels = 0;
  let windowed = 0;
  /* 连续被打断的次数：中间只要有一轮平静说完就清零。
     「同一轮被打断两次」在真实对话里很少见 —— 更常见的是连着两轮都被打断，
     那才是「太啰嗦」的证据。 */
  let streak = 0;

  function blank() {
    return {
      turnId: '', intent: '', at: 0,
      chars: 0,            // 这一轮总共要说多少字（估算，不存正文）
      delivered: 0,        // 实际送达（面板上报 / 系统语音 boundary）
      deliveredEstimated: false,
      assumeDelivered: false,  // true = 这个数字是桥假定的，面板首报可以覆盖
      playing: false,
      interrupts: 0,
      lastKind: '',
      endedAt: 0,
    };
  }

  /** 一轮回复开始播报。intent 是策略 id 之类的短标签，绝不是回复正文。 */
  function begin(input = {}) {
    const s = input && typeof input === 'object' ? input : {};
    const at = Number(s.at) || now();
    seq += 1;
    live = blank();
    live.turnId = String(s.turnId || ('ir-' + at + '-' + seq)).slice(0, 64);
    live.intent = String(s.intent || '').slice(0, 48);
    live.at = at;
    live.chars = Math.max(0, Math.round(Number(s.chars) || 0));
    /* 保守起手：假定全部送达。宁可少判一次打断，也不要凭空告诉模型「用户没听到」。 */
    live.assumeDelivered = s.assumeDelivered !== false;
    live.delivered = live.assumeDelivered ? live.chars : 0;
    live.deliveredEstimated = live.assumeDelivered;
    live.playing = true;
    return freeze({ ok: true, turnId: live.turnId, at, chars: live.chars });
  }

  /** 面板上报送达进度（首报覆盖假定值；之后单调不减；精确值不被估算覆盖）。 */
  function seen(input = {}) {
    const s = input && typeof input === 'object' ? input : {};
    if (!live) return freeze({ ok: false, code: 'no-live-turn' });
    const at = Number(s.at) || now();
    const d = Math.max(0, Math.round(Number(s.delivered) || 0));
    const estimated = s.estimated === true;
    /* 首报：这是面板第一次给真实位置，直接覆盖掉桥的假定值。 */
    if (live.assumeDelivered) {
      live.assumeDelivered = false;
      live.delivered = live.chars ? Math.min(d, live.chars) : d;
      live.deliveredEstimated = estimated;
    } else if (estimated && !live.deliveredEstimated && live.delivered > 0) {
      /* 精确值优先：已经拿到 boundary 的精确位置，就别被后面的估算覆盖。 */
      return freeze({ ok: true, ignored: 'estimated-after-exact', delivered: live.delivered });
    } else {
      live.delivered = Math.max(live.delivered, live.chars ? Math.min(d, live.chars) : d);
      if (!estimated) live.deliveredEstimated = false;
    }
    if (s.playing === false) live.playing = false;
    if (s.done === true) { live.playing = false; live.endedAt = at; }
    return freeze({ ok: true, delivered: live.delivered, ratio: ratioOf(live) });
  }

  function ratioOf(t) {
    if (!t) return 0;
    if (!t.chars) return t.delivered > 0 ? 1 : 0;
    return Number(clamp(t.delivered / t.chars, 0, 1).toFixed(3));
  }

  /**
   * 用户新一句到了：上一轮还在窗口内且没播完 → 这就是一次打断。
   * @returns {{ interruption:boolean, kind:string, turnId:string, ratio:number, verbose:boolean }}
   */
  function noteUserTurn(input = {}) {
    const s = input && typeof input === 'object' ? input : {};
    const at = Number(s.at) || now();
    const text = String(s.text == null ? '' : s.text);
    const c = classify(text);

    if (!c.isInterruption) {
      if (c.kind === KIND.backchannel) backchannels += 1;
      return freeze({ ok: true, interruption: false, kind: c.kind, why: c.why,
        turnId: live ? live.turnId : '', ratio: ratioOf(live), verbose: false });
    }

    /* 没有在播的轮次 / 窗口已过 / 已经完全送达 → 不算打断，当普通新消息。
       两道门：5 分钟窗口（这还是这一轮的事）与 30 秒自动完结（普通回复早该念完了）。
       另一道更硬的门来自面板：`speaking:false` = 声音已经停了，那就不是打断。 */
    const inWindow = !!live && at - live.at <= windowMs;
    const autoDone = !!live && at - live.at > autoDoneMs;
    const spoke = s.speaking === undefined ? null : s.speaking === true;
    if (spoke === false && inWindow) {
      windowed += 1;
      return freeze({ ok: true, interruption: false, kind: c.kind, why: 'not-speaking',
        turnId: live ? live.turnId : '', ratio: ratioOf(live), verbose: false });
    }
    const unfinished = !!live && !autoDone
      && (spoke === true || live.playing || (live.chars > 0 && live.delivered < live.chars));
    if (!inWindow || !unfinished) {
      if (inWindow && live && !unfinished) windowed += 1;
      return freeze({ ok: true, interruption: false, kind: c.kind, why: 'not-in-window',
        turnId: live ? live.turnId : '', ratio: ratioOf(live), verbose: false });
    }

    interruptions += 1;
    streak += 1;
    live.interrupts += 1;
    live.lastKind = c.kind;
    live.playing = false;
    live.endedAt = at;
    live.streak = streak;
    last = { ...live };
    /* 连着两轮都在说的时候被打断：不是打断问题，是太啰嗦。 */
    const verbose = streak >= 2;
    return freeze({
      ok: true, interruption: true, kind: c.kind, why: c.why, cue: c.cue,
      turnId: live.turnId, intent: live.intent,
      ratio: ratioOf(live), delivered: live.delivered, chars: live.chars,
      count: streak, turnInterrupts: live.interrupts, verbose,
    });
  }

  /** 这一轮正常说完（没被打断）：连续打断计数清零。 */
  function finish(input = {}) {
    const at = Number(input && input.at) || now();
    if (live) { live.playing = false; live.endedAt = at; }
    streak = 0;
    return freeze({ ok: true });
  }

  /**
   * 恢复计划。
   * 关键纪律：**不自动重放**。用户没问「接着说」就不重说 —— 只有两种例外：
   *   ① 用户明确要求接着听 → continue；
   *   ② 打断类型是 impatient（嫌啰嗦）→ 不接着说，减半重来（restart-short）。
   * 其余一律 keep（记住边界，但这一轮照用户的新话题走）。
   */
  function resumeHint(input = {}) {
    const s = input && typeof input === 'object' ? input : {};
    const asked = s.asked === true || asksToResume(s.text);
    const t = last;
    if (!t) return freeze({ action: 'none', why: 'no-interruption', autoReplay: false });
    if (now() - (t.endedAt || t.at) > staleMs) {
      return freeze({ action: 'none', why: 'stale', autoReplay: false });
    }
    if (asked) {
      return freeze({ action: 'continue', why: 'user-asked', autoReplay: false,
        from: t.delivered, chars: t.chars, ratio: ratioOf(t) });
    }
    if (t.lastKind === KIND.impatient) {
      return freeze({ action: 'restart-short', why: 'too-long', autoReplay: false,
        from: 0, chars: t.chars, ratio: ratioOf(t) });
    }
    return freeze({ action: 'keep', why: 'wait-for-ask', autoReplay: false,
      from: t.delivered, chars: t.chars, ratio: ratioOf(t) });
  }

  /**
   * h1 结构化摘要（ContinuityBench 的做法：给摘要，不搬全历史）。
   * 只出意图、边界、分型、该怎么做；**不含任何正文**。
   */
  function handoff() {
    const t = last;
    if (!t) return freeze({ ok: true, active: false, containsText: false });
    if (now() - (t.endedAt || t.at) > staleMs) {
      return freeze({ ok: true, active: false, why: 'stale', containsText: false });
    }
    const r = ratioOf(t);
    const pct = Math.round(r * 100);
    const st = Number(t.streak) || 1;
    const verbose = st >= 2;
    /* 只知道「被打断」、不知道说了多少（面板没上报 / 假定值）时，不许编一个百分比出来。 */
    const known = t.chars > 0 && t.delivered < t.chars;
    const lines = [
      '上一轮被打断了（' + kindLabel(t.lastKind) + '）。',
      known
        ? '他大概只听到 ' + t.delivered + ' / ' + t.chars + ' 字（约 ' + pct + '%），后面的没听到。'
          + (t.deliveredEstimated ? '（这个数字是估的，别当精确值引用）' : '')
        : '他说不清听到多少，按「可能没听完」处理。',
      '所以：不要假设他听到了后面，不要说「正如我刚才说的」「我前面已经讲过」这类话。',
      '**不要自动重说**。他要是问「刚才说到哪 / 接着说」，再从断点继续；他不问就跟着他的新话题走。',
      verbose ? '已经连着 ' + st + ' 轮在你说的时候被打断 —— 这不是打断，是太长：下次减半，先给结论。' : '',
    ].filter(Boolean);
    return freeze({
      ok: true, active: true, turnId: t.turnId, intent: t.intent,
      delivered: t.delivered, chars: t.chars, ratio: r, percent: pct,
      kind: t.lastKind, interrupts: st, streak: st, verbose,
      text: lines.join(' '), containsText: false, modelCalls: 0,
    });
  }

  function snapshot() {
    return freeze({
      ok: true, active: !!live, interrupts: interruptions, streak, backchannels, windowed,
      deliveredEstimated: !!(live && live.deliveredEstimated),
      live: live ? freeze({ turnId: live.turnId, intent: live.intent, chars: live.chars,
        delivered: live.delivered, ratio: ratioOf(live), playing: live.playing, interrupts: live.interrupts }) : null,
      containsText: false, storesText: false, modelCalls: 0,
    });
  }

  function clear(why) {
    const had = !!live || !!last;
    live = null; last = null;
    return freeze({ ok: true, cleared: had, why: String(why || 'manual') });
  }

  return freeze({ begin, seen, noteUserTurn, finish, resumeHint, handoff, snapshot, clear,
    classify, asksToResume, ratio: () => ratioOf(live) });
}

function kindLabel(k) {
  return {
    [KIND.takeover]: '直接接管发言',
    [KIND.impatient]: '嫌太长 / 要结论',
    [KIND.correction]: '纠正内容',
    [KIND.topicSwitch]: '换话题',
    [KIND.pushback]: '不认同',
    [KIND.backchannel]: '附和',
    [KIND.unclear]: '看不出',
  }[k] || '接管发言';
}

export default { classify, asksToResume, createInterruptTracker, KIND, WINDOW_MS, STALE_MS };
