/* 模拟情绪状态层（simulated affect state）——「会变的心，不是一堆记忆」。
 *
 * 借 fish_heart（Vivy33/astrbot_plugin_fish_heart）的**机制**，不借它的结论：
 *   · 九维状态 + 两条快变量 + 五档心境，由结构化事件驱动、随时间回归基线；
 *   · 影响日志默认关闭，状态只作表达风格的确定性输入，不做「读取私聊原话」；
 *   · 明确标注：**这是模拟状态量，不是真实感受，不代表有意识**。
 *
 * 与 authenticity boundary 的一致性（最重要的一条，2026-11-11 复核）：
 *   自信的编造是机制清晰、会一次性摧毁信任的重要失效模式（ANI 单人预印本
 *   Zenodo 19342189，B/C 级，不是行业定论）；更强的 A 级证据是 Nature 2026
 *   `10.1038/s41586-026-10410-0`（warm 微调令事实错误 +10~30pp / 附和谬误 +40%）
 *   与 CompanionBench `arXiv:2608.02046`（表面温暖替代实质关系支持）。
 *   所以这里所有输出都带 simulated:true / isFeeling:false / notConscious:true，
 *   本层只输出档位标签、不写对话文本；**第一人称情绪叙事属于表达层，有可核对的
 *   共同经历作为基础时允许自然说出**（用户 2026-11-12 明确设定，2026-11-13 复核）。
 *   禁的只是「没有经历基础却凭空冒充共同经历 / 离线经历」和宣称自己有真实意识；
 *   允许说「我想你了」不等于宣称真实感受或意识，这两件事不要混为一谈。
 *
 * 硬边界：
 *   · 只吃结构化白名单事件；聊天原文由 affectAppraisal 在服务端扫成事件后即弃，
 *     不进入本层、不进账本、不存 PII；情感域密文不读；
 *   · append-only 账本 + sha256 链，可回溯、可校验，不导出删除 / 改写接口；
 *   · 零模型调用、零写盘、零外发、零 IO；纯内存。
 *   · isFeeling / firstPersonClaim 只是**这个状态对象**的自述，不是对表达层的约束；
 *     表达层在有可核对共同经历时允许第一人称情绪叙事，见 chatGrounding / CHAT_RULES。
 */
import { createHash } from 'node:crypto';

const freeze = (v) => Object.freeze(v);
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, Number(v) || 0));

/* 九维：全部是 [-1,1] 或 [0,1] 的模拟量，不是心理测量值。 */
export const DIMS = Object.freeze([
  'closeness', 'trust', 'energy', 'calm', 'curiosity',
  'warmth', 'playfulness', 'guard', 'steadiness',
]);

/* 两条快变量：比九维衰减更快，只影响「开口冲动」这类即时量，不构成意愿。 */
export const FAST = Object.freeze(['arousal', 'impulse']);

export const MOOD = Object.freeze({
  CALM: '平稳', WARM: '温暖', LOW: '低落', TENSE: '紧绷', BRIGHT: '明亮',
});
export const MOOD_IDS = Object.freeze(Object.keys(MOOD));
export const MOOD_VALUES = Object.freeze(Object.values(MOOD));

/* 用户手调的生效方式（2026-11-14 用户口径，覆盖 11-13 的"带时效覆写"）：
 *
 *   「用户的主动调整只是调整状态。如果用户觉得当前状态非常愤怒时，可以将其调至
 *     其他状态。但之后仍然遵循随着对话和背景自己调整的原则。」
 *
 * 这句话否掉的是**覆写显示**：把档位标签按 30 分钟硬贴在上面，九维在背后无人问津。
 * 那种做法有两个毛病 —— 用户看到的不是真的（明明还很紧绷，标签写着平稳）；
 * 到期那一刻会突然弹回一个他从没见过的档位，像被换了个人。
 *
 * 现在改成真实位移：每个档位对应一组九维锚点（MOOD_ANCHOR），手调就是把当前状态
 * 朝锚点插值。于是「调整」是当着发生的变化，而后续任何一个事件都会立刻在**新的**
 * 状态上继续演化 —— 用户不需要理解什么叫"到期"，因为根本没有一个到期。
 *
 * 为什么用 seq 而不是时间判「一轮」：用户说的是"经过一轮心境调整后"，一轮就是一个
 * 新事件进来。拿时间当判据会让"设完之后一句话不说"变成永久生效，正好是要避免的。
 * 时间只用来兜一个很短的标注窗口（USER_SET_GRACE_MS），纯粹为了面板措辞好看。 */
const USER_SET_GRACE_MS = 10 * 60 * 1000;

/* 五档锚点。挑值的方式是反推 label() 的打分函数：让目标档位在它自己的公式上
   明显压过其余四档。测试里对五个锚点各断言一次"锚点必定判成它自己"，
   改数值必须同时过那一关 —— 否则用户点「平稳」会得到「紧绷」，比覆写还不如。 */
export const MOOD_ANCHOR = Object.freeze({
  [MOOD.CALM]: Object.freeze({
    closeness: 0.35, trust: 0.55, energy: 0.55, calm: 0.85, curiosity: 0.45,
    warmth: 0.50, playfulness: 0.30, guard: 0.10, steadiness: 0.85,
    arousal: 0.15, impulse: 0.10,
  }),
  [MOOD.WARM]: Object.freeze({
    closeness: 0.80, trust: 0.75, energy: 0.60, calm: 0.65, curiosity: 0.55,
    warmth: 0.90, playfulness: 0.50, guard: 0.10, steadiness: 0.60,
    arousal: 0.30, impulse: 0.25,
  }),
  [MOOD.LOW]: Object.freeze({
    closeness: 0.30, trust: 0.40, energy: 0.20, calm: 0.40, curiosity: 0.25,
    warmth: 0.25, playfulness: 0.15, guard: 0.55, steadiness: 0.35,
    arousal: 0.15, impulse: 0.05,
  }),
  [MOOD.TENSE]: Object.freeze({
    closeness: 0.30, trust: 0.35, energy: 0.60, calm: 0.15, curiosity: 0.40,
    warmth: 0.30, playfulness: 0.20, guard: 0.85, steadiness: 0.30,
    arousal: 0.75, impulse: 0.60,
  }),
  [MOOD.BRIGHT]: Object.freeze({
    closeness: 0.55, trust: 0.60, energy: 0.90, calm: 0.60, curiosity: 0.80,
    warmth: 0.70, playfulness: 0.85, guard: 0.15, steadiness: 0.55,
    arousal: 0.65, impulse: 0.50,
  }),
});

/* 事件 → 九维增量的确定表。数值是模拟参数，不是心理学结论；新增事件必须在此登记，
   未知事件 fail-closed 返回 bad-event，不接受请求体自带的任意 delta（防注入改状态）。 */
const EFFECT = Object.freeze({
  'user.return':      { closeness: 0.06, warmth: 0.05, energy: 0.04, arousal: 0.10 },
  'user.praise':      { closeness: 0.08, trust: 0.06, warmth: 0.08, playfulness: 0.05, arousal: 0.12 },
  'task.done':        { energy: 0.05, steadiness: 0.06, calm: 0.03 },
  'task.fail':        { guard: 0.05, calm: -0.06, energy: -0.04 },
  'task.milestone':   { energy: 0.06, curiosity: 0.05, steadiness: 0.04 },
  'user.idle-long':   { energy: -0.05, arousal: -0.08, calm: 0.05 },
  'time.deep-night':  { energy: -0.04, calm: 0.04, impulse: -0.06 },
  'user.interruption':{ guard: 0.06, calm: -0.05, trust: -0.03 },
  'user.revocation':  { trust: 0.04, guard: -0.05, steadiness: 0.03 },
  /* 用户主动下放授权 = 关系里的正向信号；与 revocation 成对，供评价层派发。 */
  'user.grant':       { trust: 0.05, warmth: 0.04, closeness: 0.04, guard: -0.03 },
  'session.greet':    { warmth: 0.05, closeness: 0.04, arousal: 0.08 },
  /* 用户心情镜像（2026-11-13 用户口径）：由确定性评价层从「这一轮说的话」判出来，
     只落成事件 id，**不存原话、不带任意 delta**。
       user.distress  用户难受 / 焦虑 / 委屈：我会跟着沉一点、更想靠近，
                      同时把「开口冲动」往下压 —— 对方难受时不抢话。
       user.tired     用户累 / 熬夜 / 撑不住：镜像降能量，并降低自己说话的冲动。
     2026-11-14 修正：distress 原来是加 warmth 的，实测证明这条路是错的 ——
     连续难受会把人 warmth 一路顶高，于是五档永远判成「温暖」，用户明明在崩，
     看到的心境却是暖的。真正该涨的是 closeness（想靠近），warmth 是"态度温和明亮"，
     难受的时候反而该收。同理补一条 energy 下降，让"跟着沉"落到能量分量上。 */
  'user.distress':    { closeness: 0.06, calm: -0.05, energy: -0.03, arousal: 0.06, impulse: -0.05, guard: -0.02 },
  'user.tired':       { energy: -0.05, calm: 0.03, arousal: -0.05, impulse: -0.06 },
  /* 用户此刻心情不错：不抢功，但氛围会亮一点。 */
  'user.bright':      { warmth: 0.04, playfulness: 0.05, energy: 0.03, arousal: 0.05 },
  /* 自己的精力见底：由 fatigue.mjs 用 energy + 连续在场时长 + 时段算出来，只在档位跃迁时派发一次。
     幅度故意小 —— 疲劳是慢变量，不该把心境一把拽走。 */
  'self.fatigue':     { energy: -0.03, steadiness: -0.02, calm: 0.02, impulse: -0.04 },
  /* 桌宠实时交互（2026-11-27）：分部位触摸 → 白名单事件 → 同一张确定性 EFFECT 表。
     只登记事件 id，增量为模拟参数而非心理学结论；前端只能报"摸了哪里"，
     不能带任意 delta（fail-closed）。幅度刻意小：单次触摸不该把心境一把拽走，
     真正的变化来自重复交互的累积，与对话、背景事件共用一条演化链。
       pet.head   摸头：亲近 + 温暖微升，警惕下降（信任动作）
       pet.hand   碰手：亲近 + 好奇，轻微唤醒
       pet.body   碰身体：警觉微升，亲近小涨（比摸头更私密）
       pet.poke   戳/点：惊讶式唤醒 + 好奇，稳定度微降
       pet.drag   拖拽：被带动，稳定度下降、唤醒上升，警惕小涨
       pet.neglect 久未互动后重新出现：想靠近，能量略回 */
  'pet.head':         { closeness: 0.05, warmth: 0.04, trust: 0.03, guard: -0.03, arousal: 0.03 },
  'pet.hand':         { closeness: 0.03, curiosity: 0.03, warmth: 0.02, arousal: 0.03 },
  'pet.body':         { closeness: 0.02, guard: 0.02, arousal: 0.03, warmth: 0.01 },
  'pet.poke':         { arousal: 0.05, curiosity: 0.04, steadiness: -0.02, impulse: 0.03 },
  'pet.drag':         { steadiness: -0.03, arousal: 0.04, guard: 0.02, calm: -0.02 },
  'pet.neglect':      { closeness: 0.04, energy: 0.02, arousal: 0.04 },
  /* 屏幕观察带来的两条。只收**结构量**，不收画面内容判断 —— 画面内容进情绪会把
     「看到你在改报错所以心疼」说成感受，正好踩中「用表面温度替代实质支持」那条失效模式。
     （文字内容另走 affectAppraisal 的白名单事件，不在此列。）
       screen.change  画面真的换了（突变 / 运动位移）：注意到新东西，好奇与警觉微升。
       screen.still   同一画面持续很久（静止兜底连续命中）：对方大概在专注或卡住，
                      此时该做的是把开口冲动压低，而不是更想说话。 */
  'screen.change':    { curiosity: 0.04, arousal: 0.03, impulse: 0.02 },
  'screen.still':     { calm: 0.03, impulse: -0.04, arousal: -0.03 },
  /* 用户手调（2026-11-14）：不是"事件带增量"，而是把九维按锚点位移（见 MOOD_ANCHOR）。
     表里留空对象有两层原因：
       ① 位移方向由 label 唯一确定、由 setMood 直接施加，不需要也不接受请求体带 delta；
       ② verify 用 JSON.stringify(EFFECT[event]) 重算摘要，登记空对象就能让它和其余事件
          走完全相同的公式 —— 手调进了账本，链仍然是完整的一条，不会出现"状态变了但
          账本上没有这一笔"。 */
  'affect.user-mood': Object.freeze({}),
  /* 切换人格（2026-11-16）：基线换了，九维朝新基线位移一段。
     与手调同理留空对象 —— 位移量由 setPersona 唯一确定，不接受请求体带 delta，
     但账本上必须有这一笔，否则会出现「状态变了、账本上没有」。 */
  'affect.persona': Object.freeze({}),
});

export const EVENT_IDS = Object.freeze(Object.keys(EFFECT));
export const DENY = Object.freeze({ BAD_EVENT: 'affect-bad-event' });

/* 基线：长时间无事件时向此回归。
 * 2026-11-16：这只是**没有画像时**的中性兜底。真实使用时由 opts.profileFor 传入
 * 人格画像（personaAffect.profileOf），BASE 与五档锚点都换成那个人格自己的一套 ——
 * 用户口径是「每个人格的心境基准点应当都不同，五档特殊状态的值也应当不同」。
 * 这里刻意不 import personaAffect：那一层要读本模块的 DIMS / MOOD / MOOD_ANCHOR，
 * 反向 import 会成环。用依赖注入，方向单一。 */
export const NEUTRAL_BASE = Object.freeze({
  closeness: 0.35, trust: 0.5, energy: 0.55, calm: 0.6, curiosity: 0.5,
  warmth: 0.5, playfulness: 0.4, guard: 0.2, steadiness: 0.6,
  arousal: 0.2, impulse: 0.15,
});

/* 换人格时当前状态朝新基线位移的比例。不设成 1 是因为那样等于「换了个人」，
 * 用户看到的是标签突然跳变；0.35 是「明显变了，但还是刚才那个它」。 */
const PERSONA_BLEND = 0.45;

/* 半衰期：九维慢、快变量快。用纯算术，不引定时器。 */
const HALF_LIFE_MS = Object.freeze({ slow: 4 * 3600 * 1000, fast: 15 * 60 * 1000 });

/* 五档打分公式（2026-11-16 抽成纯函数）：label() 与外部校验共用同一份，
   否则「锚点能不能判成它自己」这件事就会有两套算法，改一处必然漂。
   x 只需要包含 DIMS + FAST 里被用到的字段。 */
export function scoreOf(x) {
  const g = x && typeof x === 'object' ? x : {};
  const n = (v) => Number(v) || 0;
  return {
    [MOOD.CALM]: n(g.calm) * 0.6 + n(g.steadiness) * 0.4 - n(g.guard) * 0.3,
    [MOOD.WARM]: n(g.warmth) * 0.5 + n(g.closeness) * 0.4 + n(g.trust) * 0.1,
    [MOOD.LOW]: (1 - n(g.energy)) * 0.6 + n(g.guard) * 0.3 + (1 - n(g.warmth)) * 0.1,
    [MOOD.TENSE]: n(g.guard) * 0.5 + (1 - n(g.calm)) * 0.4 + n(g.arousal) * 0.1,
    [MOOD.BRIGHT]: n(g.energy) * 0.4 + n(g.playfulness) * 0.3 + n(g.curiosity) * 0.2 + n(g.arousal) * 0.1,
  };
}

export function createAffectState(opts = {}) {
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  /* 人格画像注入（2026-11-16）：给了就按人格取值，没给就用中性兜底。
     画像形状：{ baseline: {九维+快变量}, anchors: { 五档 → 同形状} }。 */
  const profileFor = typeof opts.profileFor === 'function' ? opts.profileFor : null;
  let personaId = String(opts.personaId || '');
  let base = { ...NEUTRAL_BASE };
  let anchors = MOOD_ANCHOR;
  function loadProfile(pid) {
    if (!profileFor) return false;
    try {
      const p = profileFor(pid);
      /* 画像必须自报家门并且和请求的 id 一致：外部的 profileFor 很容易写成
         「查不到就返回默认人格」，那种回退会让 setPersona('乱写') 静默成功。 */
      if (!p || !p.baseline) return false;
      if (String(p.id || '') !== String(pid)) return false;
      const b = {};
      for (const d of DIMS) b[d] = clamp(p.baseline[d], -1, 1);
      for (const f of FAST) b[f] = clamp(p.baseline[f], 0, 1);
      base = b;
      const next = {};
      for (const m of MOOD_VALUES) {
        const src = p.anchors && p.anchors[m];
        if (!src) { next[m] = MOOD_ANCHOR[m]; continue; }
        const a = {};
        for (const d of DIMS) a[d] = clamp(src[d], -1, 1);
        for (const f of FAST) a[f] = clamp(src[f], 0, 1);
        next[m] = Object.freeze(a);
      }
      anchors = Object.freeze(next);
      return true;
    } catch { return false; }
  }
  if (personaId) loadProfile(personaId);
  let v = { ...base };
  let at = clock();
  let seq = 0;
  let last = sha('affect-genesis');
  /* 链起点：从会话快照恢复时，journal 只带尾部，verify 的起点必须随之改成
     恢复时记下的 chainBase，否则会把「合法恢复」误判成 chain-break。 */
  let chainBase = last;
  const journal = [];
  /* 用户手调的**历史事实**，不是覆写。记下来只为了两件事：
     ① 面板能说「你刚把它调成 X」而不是假装那是自动算的；
     ② 表达层知道"这个档位是用户拉的"，不会把它当自己的情绪成长去叙事。
     它对 label() 的**值**没有一票否决权 —— 值由九维决定，而九维从下一轮起照常演化。 */
  let lastUserSet = null;

  const emit = (type, data = {}) => {
    try { opts.eventSink && opts.eventSink(freeze({ type, at: clock(), ...data })); } catch {}
  };

  /** 记一笔进 append-only 账本。apply 与 setMood / clearMood 共用，公式只此一处。 */
  function pushEntry(event, now) {
    seq += 1;
    const digest = sha([last, seq, now, event, JSON.stringify(EFFECT[event])].join(':'));
    const entry = freeze({ seq, at: now, event, prev: last, digest,
      simulated: true, storedText: false, modelCalls: 0 });
    journal.push(entry);
    last = digest;
    return entry;
  }

  /**
   * 用户把心境调到某一档。**这是调整状态本身，不是盖一个标签。**
   * @param {string} rawLabel 五档之一
   * @param {{strength?:number, at?:number}} opts strength 0~1，默认 1（用户要的是"换过去"）
   *
   * 做法：把九维朝该档位的锚点插值。于是：
   *   · 用户立刻看到真的变了（不是显示层骗人）；
   *   · 下一轮对话照常在**新的**状态上继续加减，不需要"到期"这种概念；
   *   · 用户若觉得当前太紧绷，调到平稳就真的是平稳，之后该被带歪还是会被带歪。
   */
  function setMood(rawLabel, opts = {}) {
    const labelValue = String(rawLabel || '');
    if (!MOOD_VALUES.includes(labelValue)) {
      return freeze({ ok: false, code: 'affect-bad-mood', allowed: MOOD_VALUES.slice() });
    }
    const now = Number.isFinite(Number(opts && opts.at)) ? Number(opts.at) : clock();
    const strength = Number.isFinite(Number(opts && opts.strength))
      ? clamp(Number(opts.strength), 0.05, 1)
      : 1;
    decay(now);
    const anchor = anchors[labelValue];
    for (const d of DIMS) v[d] = clamp(v[d] + (anchor[d] - v[d]) * strength, -1, 1);
    for (const f of FAST) v[f] = clamp(v[f] + (anchor[f] - v[f]) * strength, 0, 1);
    const entry = pushEntry('affect.user-mood', now);
    lastUserSet = freeze({ label: labelValue, setAt: now, strength, seqAtSet: entry.seq });
    emit('affect.user-mood', { label: labelValue, strength, seq: entry.seq });
    return freeze({ ok: true, label: labelValue, setAt: now, strength,
      seqAtSet: entry.seq, mood: label(), simulated: true });
  }

  /** 把状态拉回基线。同样是一次真实位移（不是"取消某个覆写"），同样进账本。 */
  function clearMood(opts = {}) {
    const now = Number.isFinite(Number(opts && opts.at)) ? Number(opts.at) : clock();
    decay(now);
    for (const d of DIMS) v[d] = base[d];
    for (const f of FAST) v[f] = base[f];
    const entry = pushEntry('affect.user-mood', now);
    lastUserSet = freeze({ label: null, setAt: now, strength: 1, seqAtSet: entry.seq });
    emit('affect.user-mood', { label: null, seq: entry.seq });
    return freeze({ ok: true, label: null, cleared: true, seqAtSet: entry.seq,
      mood: label(), simulated: true });
  }

  /**
   * 换人格（2026-11-16 用户口径：每个人格的心境基准点与五档值都不同）。
   *
   * 做三件事，顺序不能反：
   *   ① 先把当前状态按**旧**基线衰减到此刻（否则这段时间的演化会丢）；
   *   ② 换基线 / 换五档锚点；
   *   ③ 把九维朝新基线插值 PERSONA_BLEND 一段 —— 这是真实位移，不是换显示标签。
   *
   * 为什么不直接重置到新基线：那等于换人格就清空情绪，用户刚说过的重话、
   * 刚夸过的两句全白费。0.35 的效果是「明显变了，但还是刚才那个它」。
   * 不传 personaId 或画像取不到时保持原状并如实返回 applied:false。
   */
  function setPersona(rawPid, opts2 = {}) {
    const pid = String(rawPid || '');
    const now = Number.isFinite(Number(opts2 && opts2.at)) ? Number(opts2.at) : clock();
    decay(now);
    if (!pid || pid === personaId) {
      return freeze({ ok: true, applied: false, reason: 'same-or-empty', personaId,
        mood: label(), simulated: true });
    }
    const loaded = loadProfile(pid);
    if (!loaded) {
      return freeze({ ok: false, code: 'affect-no-profile', personaId,
        reason: '没有这个人格的画像，状态保持不变' });
    }
    /* 关掉人格（纯工具）时直接回到中性基线：那是「不再扮演」，不是在两个人格之间挪。
       其余人格用 PERSONA_BLEND，参数理由见常量注释。 */
    const strength = Number.isFinite(Number(opts2 && opts2.strength))
      ? clamp(Number(opts2.strength), 0.05, 1)
      : (pid === 'off' ? 1 : PERSONA_BLEND);
    for (const d of DIMS) v[d] = clamp(v[d] + (base[d] - v[d]) * strength, -1, 1);
    for (const f of FAST) v[f] = clamp(v[f] + (base[f] - v[f]) * strength, 0, 1);
    personaId = pid;
    const entry = pushEntry('affect.persona', now);
    emit('affect.persona', { personaId: pid, strength, seq: entry.seq });
    return freeze({ ok: true, applied: true, personaId: pid, strength,
      seqAtSet: entry.seq, mood: label(), simulated: true });
  }

  /** 时间回归：按经过时间向基线指数衰减。只是模拟量回中性，不产生任何叙事。 */  function decay(now = clock()) {
    const dt = Math.max(0, Number(now) - at);
    at = Number(now);
    if (!dt) return;
    for (const d of DIMS) {
      const k = Math.pow(0.5, dt / HALF_LIFE_MS.slow);
      v[d] = clamp(base[d] + (v[d] - base[d]) * k, -1, 1);
    }
    for (const f of FAST) {
      const k = Math.pow(0.5, dt / HALF_LIFE_MS.fast);
      v[f] = clamp(base[f] + (v[f] - base[f]) * k, 0, 1);
    }
  }

  /** 五档心境：纯确定性打分，零模型调用。只给档位，不给「我难过」这类话术。
   *  注意：这里**没有**任何覆写分支。用户手调改的是九维本身，所以这个函数
   *  对所有人都只有一套口径 —— 档位永远等于"当前状态在五档里的 argmax"。
   *  userSet 只是标注「这一档是你刚拉的」，不影响值，也不影响下一秒会不会被带走。 */
  function label() {
    const s = scoreOf(v);
    let best = MOOD.CALM, bestV = -Infinity;
    for (const k of Object.keys(s)) if (s[k] > bestV) { bestV = s[k]; best = k; }
    /* 「一轮」= 一个新事件进来。手调自己是 seqAtSet 那一笔，之后 seq 一旦变大，
       就说明自动演化已经接管 —— 所以这里不引时间，用户说的就是这个意思。
       label 为 null 表示"拉回基线"，那不是设定某一档，不该标成 userSet。 */
    const held = !!lastUserSet && !!lastUserSet.label && seq === lastUserSet.seqAtSet
      && (clock() - lastUserSet.setAt) < USER_SET_GRACE_MS;
    return freeze({
      label: best, scores: freeze(s), deterministic: true, modelCalls: 0,
      userSet: held,
      userSetLabel: lastUserSet ? lastUserSet.label : null,
      /* 设过、但已经被后续事件带走 —— 面板据此说「已由对话接管」。 */
      settled: !!lastUserSet && seq > lastUserSet.seqAtSet,
    });
  }

  /** 结构化事件驱动。请求体自带的 delta / system / grant 一概不读，只查白名单表。 */
  function apply(input = {}) {
    const o = input && typeof input === 'object' ? input : {};
    const event = String(o.event || '');
    const eff = EFFECT[event];
    if (!eff) return freeze({ ok: false, code: DENY.BAD_EVENT, reason: '未知事件，状态不变' });
    const now = Number.isFinite(Number(o.at)) ? Number(o.at) : clock();
    decay(now);
    for (const k of Object.keys(eff)) {
      if (DIMS.includes(k)) v[k] = clamp(v[k] + eff[k], -1, 1);
      else if (FAST.includes(k)) v[k] = clamp(v[k] + eff[k], 0, 1);
    }
    const entry = pushEntry(event, now);
    emit('affect.shift', { event, seq });
    return freeze({ ok: true, entry, state: current(), mood: label() });
  }

  function current() {
    return freeze({ ...v, simulated: true, isFeeling: false, notConscious: true,
      narrative: false, modelCalls: 0 });
  }

  /** 给 chatGrounding 的模拟状态标签。绝不冒充真实感受。 */
  function forGrounding() {
    const l = label();
    return freeze({ simulated: true, label: l.label,
      /* userSet 只表示「这一档是用户刚拉的」，不是「锁住了」。
         之后照常被对话带走，所以表达层可以说"你把我调成了明亮"，
         但不能说"因为我设定成明亮所以我现在很开心"。 */
      userSet: l.userSet === true,
      userSetLabel: l.userSetLabel || null,
      settled: l.settled === true,
      isFeeling: false, notConscious: true,
      firstPersonClaim: false, modelCalls: 0 });
  }

  function verify() {
    let prev = chainBase;
    for (const e of journal) {
      if (e.prev !== prev) return freeze({ ok: false, at: e.seq, reason: 'chain-break' });
      if (sha([e.prev, e.seq, e.at, e.event,
        JSON.stringify(EFFECT[e.event])].join(':')) !== e.digest) {
        return freeze({ ok: false, at: e.seq, reason: 'digest-mismatch' });
      }
      prev = e.digest;
    }
    return freeze({ ok: true, entries: journal.length, appendOnly: true });
  }

  function snapshot() {
    decay();
    return freeze({
      ok: true,
      dims: freeze(DIMS.reduce((a, d) => { a[d] = Number(v[d].toFixed(4)); return a; }, {})),
      fast: freeze(FAST.reduce((a, f) => { a[f] = Number(v[f].toFixed(4)); return a; }, {})),
      mood: label(),
      /* 用户控制面：最后一次手调是哪一档、有没有已经被对话接管、以及可选五档。
         这里刻意没有 expiresAt —— 没有"到期"这回事，接管由事件决定。 */
      userMood: lastUserSet
        ? freeze({ label: lastUserSet.label, setAt: lastUserSet.setAt,
          strength: lastUserSet.strength,
          settled: seq > lastUserSet.seqAtSet,
          eventsSince: Math.max(0, seq - lastUserSet.seqAtSet) })
        : null,
      moodChoices: MOOD_VALUES,
      /* 人格化基线（2026-11-16）：面板要能说清「这个人格的基准点在哪」，
         否则用户只会看到五个标签，看不出差别是算出来的。 */
      personaId: personaId || null,
      baseline: freeze(DIMS.reduce((a, d) => { a[d] = Number(base[d].toFixed(4)); return a; }, {})),
      journal: verify(),
      simulated: true, isFeeling: false, notConscious: true,
      claimsRealEmotion: false, claimsConsciousness: false,
      storedText: false, storedPII: false,
      modelCalls: 0, writes: 0, outbound: 0,
    });
  }

  /* 会话内持久化（2026-11-13 用户口径）：情绪只活在一条会话里 —— 会话存在即情绪存在，
     关闭控制台后再打开同一条会话，情绪不是从零开始。
     导出只带九维/快变量数值 + 事件链尾部（事件 id + 时间戳 + 摘要），**不带任何原文**。 */
  const SNAP_JOURNAL_MAX = 40;
  function exportState() {
    decay();
    return freeze({
      v: 1,
      at,
      seq,
      dims: DIMS.reduce((a, d) => { a[d] = Number(v[d].toFixed(6)); return a; }, {}),
      fast: FAST.reduce((a, f) => { a[f] = Number(v[f].toFixed(6)); return a; }, {}),
      chainBase,
      /* 人格也要跟着会话走：换条会话不该带着上一条会话的人格基线回来。 */
      personaId: personaId || '',
      journal: journal.slice(-SNAP_JOURNAL_MAX),
      /* 只存"你上次手动调过哪一档"这个事实，不存任何锁定意图。
         恢复后照样由事件决定去留，所以重开控制台不会把旧设定当成新枷锁。 */
      lastUserSet: lastUserSet
        ? { label: lastUserSet.label, setAt: lastUserSet.setAt,
          strength: lastUserSet.strength, seqAtSet: lastUserSet.seqAtSet }
        : null,
      storedText: false,
    });
  }

  /** 恢复：先按经过时间衰减回放到「现在」，再装入。
   *  恢复后的第一次 snapshot() 会自然把这段离开造成的回落算进去，不需要额外补账。 */
  function importState(s) {
    const o = s && typeof s === 'object' ? s : null;
    if (!o || o.v !== 1) return freeze({ ok: false, code: 'affect-bad-snapshot' });
    const now = clock();
    /* 先换画像再装数值：顺序反了会用上一份基线兜底缺失维度，恢复出来的值是错的。 */
    const pid = String(o.personaId || '');
    if (pid && pid !== personaId && profileFor) { personaId = pid; loadProfile(pid); }
    for (const d of DIMS) {
      const raw = o.dims && o.dims[d];
      v[d] = Number.isFinite(Number(raw)) ? clamp(Number(raw), -1, 1) : base[d];
    }
    for (const f of FAST) {
      const raw = o.fast && o.fast[f];
      v[f] = Number.isFinite(Number(raw)) ? clamp(Number(raw), 0, 1) : base[f];
    }
    at = Number.isFinite(Number(o.at)) ? Number(o.at) : now;
    seq = Math.max(0, Number(o.seq) || 0);
    const tail = Array.isArray(o.journal) ? o.journal.slice(-SNAP_JOURNAL_MAX) : [];
    journal.length = 0;
    for (const e of tail) {
      if (!e || typeof e !== 'object') continue;
      journal.push(freeze({
        seq: Number(e.seq) || 0, at: Number(e.at) || 0,
        event: String(e.event || ''), prev: String(e.prev || ''),
        digest: String(e.digest || ''),
        simulated: true, storedText: false, modelCalls: 0,
      }));
    }
    chainBase = String(o.chainBase || sha('affect-genesis'));
    last = journal.length ? journal[journal.length - 1].digest : chainBase;
    /* 旧快照里的 moodOverride 是"带时效覆写"，语义已经不存在了。
       读进来只当作"用户上次调过某一档"的历史，绝不恢复成锁定。 */
    const prevSet = o.lastUserSet || o.moodOverride;
    lastUserSet = prevSet && typeof prevSet === 'object' && MOOD_VALUES.includes(String(prevSet.label))
      ? freeze({ label: String(prevSet.label),
        setAt: Number(prevSet.setAt) || Number(prevSet.at) || 0,
        strength: Number.isFinite(Number(prevSet.strength)) ? clamp(Number(prevSet.strength), 0.05, 1) : 1,
        seqAtSet: Number(prevSet.seqAtSet) || 0 })
      : null;
    const idleMs = Math.max(0, now - at);
    decay(now);
    return freeze({ ok: true, restored: journal.length > 0, idleMs, at: now,
      simulated: true, storedText: false });
  }

  return freeze({
    apply, current, label, forGrounding, verify, snapshot, setMood, clearMood, setPersona,
    exportState, importState,
    /* 锚点也暴露出去：面板想画"这一档大概长什么样"不必自己抄一份。
       2026-11-16 起返回的是**当前人格**的一套，不是全局那一份。 */
    anchors: () => anchors,
    persona: () => personaId,
    journal: () => freeze(journal.slice()),
    reset: () => { v = { ...base }; at = clock(); seq = 0; last = sha('affect-genesis');
      chainBase = last; journal.length = 0; lastUserSet = null; return freeze({ ok: true }); },
  });
}

export default { createAffectState, DIMS, FAST, MOOD, MOOD_IDS, MOOD_VALUES,
  MOOD_ANCHOR, EVENT_IDS, DENY };
