/* 表达策略层（expression strategy）—— 让情绪影响**说什么**，而不只是说不说。
 *
 * ── 为什么需要这一层 ──────────────────────────────────────────────────────
 * 把「心情=温暖」写进提示词，模型只会把它翻译成形容词（「我今天心情不错~」），
 * 这是最廉价的「有情绪」——用户听到的是装饰，不是理解。
 * 真正影响内容的是**策略**：同一句关心，可以是「我在」、可以是「问一句为什么」、
 * 可以是「指出你已经在动的那一步」，三者说的话完全不同。
 *
 * 这个分层有明确的文献依据（2026-11-11 检索）：
 *   A  PAIR 纵向研究（paperz.dev/f08aa197）：情绪推断 → 按**强度与可控性**在
 *      Gross 情绪调节过程模型的四类策略族里选一族 → 生成内部指导计划 → 交付。
 *      策略选择是内容差异的来源，不是形容词来源。
 *   A  HRI Companion '26（DOI 10.1145/3776734.3794474，Pepper）：双流感知引擎，
 *      「情境线索检测」锚定对话在用户当下的环境，「三模态情绪推断」动态调整
 *      **对话策略**；并且用混合 LLM（轻量模型保流畅、推理模型做规划）分阶段推进。
 *   A  Deco（arXiv:2605.03882）：affective state machine（valence/arousal + 时间衰减 +
 *      定性标签）；主动消息**只允许在正向或中性情绪下发出**；
 *      环境上下文经 perspective-shifting guardrail 合成为「伙伴自己的经历」而非监视数据。
 *   B  EMPATHETICDIALOGUES（Rashkin）：情感接地必须具体到情境，否则显得轻慢或机器。
 *   B  IMAGINE（Chen & Liang）：真共情需 affective sharing + cognitive perspective-taking
 *      双通道；缺后者就退化成「安全但空洞」。
 *   B  CompanionBench（arXiv:2608.02046）：28 个 agent 最普遍的失效是
 *      「用表面温暖替代实质关系支持」，calibrated challenge 普遍偏弱。
 *
 * ── 本模块的边界 ──────────────────────────────────────────────────────────
 *   · 纯确定性查表：零模型、零 IO、零随机（同一输入永远同一策略，可单测、可复现）；
 *   · 只输出「这句话该做什么」的固定文本，不生成任何台词；
 *   · 不改事实约束：策略与 confabulationGuard 正交，witness 策略也不能编细节；
 *   · 心境（策略）· 人格 · 背景三者共同决定「说什么」：策略给切入角度，
 *     人格给内容取向与内容禁区，背景（记忆资料 / 观察段）给可引用的具体素材；
 *     语气规格仍归人格。桥把三者拼进同一段 system（见 groundingForChat），
 *     不是各加一层形容词 —— 同一件素材，心境与人格不同，挑出的细节就该不同。
 */

const freeze = (v) => Object.freeze(v);

/* 七种策略 + 一个「不套策略」的默认值。
   刻意不做成十几档：档位一多，模型就记不住，用户也察觉不到差别。 */
export const STRATEGY = freeze({
  ATTEND: 'attend',     // 在场：只表明我在，不解决问题
  EXPLORE: 'explore',   // 探因：问一个具体的问题，弄清卡在哪
  STEADY: 'steady',     // 落地：只给一个最小动作
  WITNESS: 'witness',   // 见证具体：把当下某个细节自然带进来
  LIFT: 'lift',         // 轻推：指出已经在动的那一步，允许一点玩笑
  /* 2026-11-16 新增：陪而不推。用来替代原来「夜深一律收束」的做法 ——
     收束的潜台词是「今天到此为止，去睡吧」，用户明确说不想每句都被劝睡。
     AMBIENT 保留「不推事情」的分寸，但不带收工意味，语气也不往下压。 */
  AMBIENT: 'ambient',   // 陪伴：不推进、不催、不说教，可以有亮色
  REST: 'rest',         // 收束：话少，说完就停（只留给真的低气压时刻）
  PLAIN: 'plain',       // 不套策略（情绪与情境都不足以支持判断时）
});

export const LABEL = freeze({
  [STRATEGY.ATTEND]: '在场',
  [STRATEGY.EXPLORE]: '探因',
  [STRATEGY.STEADY]: '落地',
  [STRATEGY.WITNESS]: '见证具体',
  [STRATEGY.LIFT]: '轻推',
  [STRATEGY.AMBIENT]: '陪伴',
  [STRATEGY.REST]: '收束',
  [STRATEGY.PLAIN]: '不套策略',
});

/* 策略正文：说的是「这句话做什么」，不是「用什么词」。
   每条都带一句反向约束 —— 模型最容易犯的错是越界（该在场时给方案、
   该收束时追问、该见证时编细节）。 */
export const TEXT = freeze({
  [STRATEGY.ATTEND]:
    '他现在偏沉或偏紧。不要解决问题、不要列步骤、不要问「为什么」。'
    + '用很轻的话表明你在这儿（长短由你按当时的气氛决定，但别展开），然后把空间留给他；不追问，不总结他的情绪。',
  [STRATEGY.EXPLORE]:
    '你还不清楚他到底卡在哪。问**一个**具体的问题（针对刚才那句话里的某一处），'
    + '不要问「怎么了」这种泛问，也不要一边问一边给建议。',
  [STRATEGY.STEADY]:
    '他心里大概清楚问题，缺的是起步。只给**一个**十分钟内能做完的最小动作，'
    + '不给清单、不加条件、不说「你可以试试」，直接说那一步是什么。',
  [STRATEGY.WITNESS]:
    '你手上有一件关于此刻的具体细节（见上面的观察段）。'
    + '把它自然带进这句话，当作「我确实注意到了」的证据：只提**一个**细节，'
    + '不评价、不建议、不把它说成一直在盯着看。细节必须来自观察段，不能自己补。',
  [STRATEGY.LIFT]:
    '他状态不错。可以轻轻推一下：指出他已经在动的那一步（不要夸人，只陈述事实），'
    + '允许一点玩笑。不要变成打鸡血，也不要顺势布置任务。',
  [STRATEGY.AMBIENT]:
    '他在场，但此刻不适合推事情（夜里，或刚停下来）。不要安排下一步、不要总结一天、'
    + '**不要催他睡、不要暗示他该歇了、不要评价作息**。说一句轻的、具体的、'
    + '带一点亮色的东西（一件小事、一句玩笑、一个你想到的点），说完就停。'
    + '话可以少，但不许往下压 —— 陪伴不等于低沉。',
  [STRATEGY.REST]:
    '他状态很低，或此刻确实不宜推进。话要少、要轻，不展开、不追问、不安排明天，'
    + '**也不劝睡**。说完就停。',
  [STRATEGY.PLAIN]: '',
});

/* 负面心境：这两种下一律不走「轻推」，也一律不主动开口（Deco 的做法）。 */
const NEGATIVE_MOODS = freeze(['低落', '紧绷']);
/* 正面心境：允许轻推。 */
const POSITIVE_MOODS = freeze(['温暖', '明亮']);
/* 屏幕细节的「新鲜期」：超过这个时间的观察不再当作「此刻」来引用，
   否则会出现「我看你还在改那个报错」——而那是二十分钟前的事。 */
export const FRESH_MS = 5 * 60 * 1000;

export const PERIOD_QUIET = freeze(['deep-night', 'night']);

/**
 * 选一个策略。纯函数，同一输入永远同一输出。
 * @param {object} ctx
 *   mood     五档心境标签（'平稳' / '温暖' / '低落' / '紧绷' / '明亮'）
 *   fast     { arousal, impulse } 两条快变量（0~1）
 *   screen   { has, ageMs } 是否有新鲜的画面观察
 *   period   'deep-night' | 'morning' | 'day' | 'evening' | 'night'
 * 返回 { id, label, text, block, reason, modelCalls:0 }
 */
export function chooseStrategy(ctx = {}) {
  const o = ctx && typeof ctx === 'object' ? ctx : {};
  const mood = String(o.mood || '');
  const fast = o.fast && typeof o.fast === 'object' ? o.fast : {};
  const arousal = Number(fast.arousal) || 0;
  const impulse = Number(fast.impulse) || 0;
  const screen = o.screen && typeof o.screen === 'object' ? o.screen : {};
  const period = String(o.period || '');
  const quiet = PERIOD_QUIET.includes(period);
  const negative = NEGATIVE_MOODS.includes(mood);
  const positive = POSITIVE_MOODS.includes(mood);
  const fresh = screen.has === true && (Number.isFinite(Number(screen.ageMs))
    ? Number(screen.ageMs) <= FRESH_MS : true);
  /* 用户此刻的状态（2026-11-13）：由确定性评价层从这一轮的话里判出来。
     它和「我的心境」「人格」「画面背景」一起进同一个策略判定 —— 不另开旁路，
     否则就会出现「共情提示段说一套、策略段说另一套」。 */
  const um = o.userMood && typeof o.userMood === 'object' ? o.userMood : {};
  const umLabel = String(um.label || 'neutral');
  const umStrong = Number(um.intensity) >= 0.5;
  const userDown = (umLabel === 'distress' || umLabel === 'angry') && umStrong;
  const userTired = umLabel === 'tired' && umStrong;
  const userBright = umLabel === 'bright' && umStrong;

  let id = STRATEGY.PLAIN;
  let reason = 'no-signal';

  /* 判定顺序就是优先级，先到先得。顺序本身是设计：
     用户难受优先于我的心境与屏幕细节（人家在难过时不该拿画面细节当谈资）；
     负面优先于屏幕；屏幕优先于轻推。
     2026-11-16 改过一处：**深夜不再自动等于收束**。用户明确说「不要每句话都提
     休息睡觉」，而原来的 quiet → REST 让整晚的策略都是一句「话少、说完就停」，
     比劝睡还像在赶人。现在夜里走 AMBIENT（陪而不推、不催睡、带点亮色），
     真正的收束只留给低气压时刻。 */
  if (quiet && (negative || userDown)) { id = STRATEGY.REST; reason = 'quiet+negative'; }
  else if (userDown && !negative) { id = STRATEGY.ATTEND; reason = 'user-down'; }
  else if (negative || userDown) { id = STRATEGY.ATTEND; reason = 'negative'; }
  else if (userTired && !fresh) { id = STRATEGY.AMBIENT; reason = 'user-tired'; }
  else if (quiet) { id = STRATEGY.AMBIENT; reason = 'quiet'; }
  else if (fresh) { id = STRATEGY.WITNESS; reason = 'fresh-screen'; }
  else if (userBright && arousal + impulse >= 0.5) { id = STRATEGY.LIFT; reason = 'user-bright'; }
  else if (positive && arousal + impulse >= 0.5) { id = STRATEGY.LIFT; reason = 'positive+energized'; }
  else if (positive) { id = STRATEGY.STEADY; reason = 'positive'; }
  else if (arousal >= 0.4) { id = STRATEGY.EXPLORE; reason = 'aroused+neutral'; }
  /* 下午兜底（2026-11-16）：不套策略等于「没什么可说的」，而下午恰恰是一天里
     还能再推一段的时候。给 STEADY（只给一个最小动作）比什么都不给更贴合用户要求。 */
  else if (period === 'afternoon') { id = STRATEGY.STEADY; reason = 'afternoon'; }

  const text = TEXT[id] || '';
  /* 下午的口径（2026-11-16 用户口径）：「下午时间被定义为最没劲的时候，这时候
     应当表现得更积极一些。」原文案里下午被写成「最难熬的一段」，模型照着说就是
     在替用户预设低气压。这里改成正向引导，且只在没有负面信号时加 ——
     人家真难受的时候还要求「积极一点」就是没听见。 */
  const afternoonLine = (period === 'afternoon' && !negative && !userDown)
    ? '\n现在是下午，一天里还能再推一段的时候：语气往前、往亮的方向走，'
      + '就当这一天的势头还在，顺手问一句手上那件事推到哪了。'
    : '';
  /* 用户状态不单独成段，而是并进同一段策略：三者必须同时在场、互相牵制。 */
  const umLine = umLabel === 'neutral' || !umLabel ? ''
    : '\n用户此刻：' + umLabel + '（强度 ' + Number(um.intensity || 0).toFixed(2) + '，由词表与句式确定性判定，不是心理诊断）'
      + (um.needsSupport === true ? '；需要实质支持，先接住再谈方案' : '')
      + (umLabel === 'angry' ? '；别急着解释或连续道歉' : '')
      + (umLabel === 'tired' ? '；短句，别追加任务' : '')
      + (umLabel === 'bright' ? '；可以顺着劲头，但别抢他的成就感' : '');

  /* 身体感受（内感受，2026-11-13）：它同样是**判断语境**，不是要报告的体检结果。
     只并进策略段，不另开一段；刻意用方向词（耐心 / 话量）而不是数值，
     否则模型会把它翻译成「我有点累，耐心值 0.32」这种非人话。 */
  const ib = o.interoception && typeof o.interoception === 'object' ? o.interoception : {};
  const ibStage = String(ib.stage || '');
  const ibBias = ib.biases && typeof ib.biases === 'object' ? ib.biases : {};
  const ibPatience = Number(ibBias.patience);
  const ibTalk = Number(ibBias.proactivity);
  const bodyLine = (!ibStage || ibStage === 'settled') ? ''
    : '\n我此刻的身体：' + String(ib.label || ibStage)
      + (Array.isArray(ib.signals) && ib.signals.length
        ? '（' + ib.signals
          .filter((s) => Number(s && s.level) >= 0.55 && s.id !== 'lightness')
          .map((s) => String(s.note || s.id)).slice(0, 2).join('、') + '）'
        : '')
      + (Number.isFinite(ibPatience) && ibPatience < 0.4 ? '；耐心偏低，别在这种时候掰扯细节' : '')
      + (Number.isFinite(ibTalk) && ibTalk < 0.4 ? '；话量压小，说完就停' : '')
      + (Number.isFinite(ibTalk) && ibTalk > 0.7 ? '；愿意多说一句' : '')
      + '。这影响语气与话量，不要在回复里报告身体状况或数值（除非他直接问）。';
  return freeze({
    id, label: LABEL[id], text, reason,
    userMood: freeze({ label: umLabel, intensity: Number(um.intensity) || 0, applied: umLine !== '' }),
    interoception: freeze({
      stage: ibStage || 'none', label: String(ib.label || ''), applied: bodyLine !== '',
      biases: freeze({ patience: ibPatience, proactivity: ibTalk }),
    }),
    /* 策略正文由宿主拼进 system；只读引用式的标题会让人误以为它可被忽略。 */
    block: (text || afternoonLine) ? '[此刻的表达策略]\n策略：' + LABEL[id] + '（' + id + '）\n' + text + umLine + afternoonLine + bodyLine
      + '\n心境（本段策略）决定这句话从哪个角度切入、做什么；'
      + '\n人格的内容取向与内容禁区决定说什么、省略什么；'
      + '会话背景（本会话积累的记忆资料、画面观察与这条会话的上下文）提供可引用的具体素材。'
      + '三者交融、共同决定内容：同一件素材，心境与人格不同，挑出的细节与落点就该不同。'
      + '\n不得据此编造素材、事实或经历；语气与节奏按人格规格，冲突时以人格为准。'
      + '\n以上整段是内部指令：不要在回复里提及、引用或解释策略名称、心境标签与上述机制。' : '',
    /* 负面心境下不允许主动开口 —— 这是 Deco 那条规则在 ORB 的落地。
       2026-11-16：摘下 `quiet`。原来深夜一律不许主动开口，加上 quiet → REST，
       一整晚既不说话、说话也是「话少、说完就停」。现在的做法是不拦开口，
       由 sleepNudge 管「一晚只能提一次睡」—— 沉默和唠叨都是消极的。 */
    allowProactive: !(negative || (id === STRATEGY.PLAIN && reason === 'no-signal')),
    modelCalls: 0, writes: 0, outbound: 0,
  });
}

export default { chooseStrategy, STRATEGY, LABEL, TEXT, FRESH_MS, PERIOD_QUIET };
