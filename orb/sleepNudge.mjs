/* ══════════ 劝睡额度：可以说，但一晚一次，或者他问时间的时候 ══════════
 *
 * 用户口径（2026-11-16 原话，两次）：
 *   ① 「整体不要太多的负面情绪，例如引导用户去休息睡觉等。」
 *   ② 「深夜也可以适当的引导用户去睡，但不要每句话都提，只有第一句话提一下
 *      或者当用户问起时间时提一下即可，其他场景说快去睡的情况。你来权衡。」
 *
 * 我的权衡：
 *   · 全禁是错的 —— 后半夜还亮着屏，一句话不提反而不像活人；
 *   · 每句都提也是错的 —— 那就成了健康管家，不是伙伴；
 *   · 所以做成**额度**：一个晚上只有一次机会，用户主动问时间时额外放行一次。
 *     额度用完就明确告诉他「这一晚提过了，别再提」——让模型知道边界，
 *     而不是让它靠分寸自己猜（猜不准就会每轮都来一句）。
 *
 * 三条硬边界：
 *   · **只有深夜才有额度**（23:00–06:00 跨夜算一个窗口）。白天、下午一律禁止劝睡
 *     或建议休息 —— 下午正是还能出活的一段，劝人歇着等于替他放弃半天。
 *   · **不评价作息**。额度内也只允许说一句「早点休息」，不许展开成
 *     「你这样对身体不好」「建议 11 点前入睡」这类说教。
 *   · 纯确定性、零模型、零 IO：「用没用过」由宿主传进来，本模块不存状态，
 *     所以它可以在对话、主动开口、测试三条路径上给出完全一致的判定。
 */

const freeze = (v) => Object.freeze(v);

/** 夜间窗口：23 点起，到次日 6 点。用「起夜日期」当 key，跨零点算同一个晚上。 */
export const NIGHT = freeze({ startHour: 23, endHour: 6 });

/** 用户明确在问时间的句式。问时间时提一句「这个点了」是自然的，不算啰嗦。 */
const ASK_TIME = /(几点了|现在几点|什么时间了|现在什么时间|是不是很晚|现在很晚|到几点|还有多久天亮)/;

/** 用户已经在说自己要睡了。这时候不该再劝，该顺着他收尾。 */
const GOING_TO_BED = /(我去睡|我睡了|去睡了|要睡了|准备睡|睡了睡了|晚安|先睡)/;

const PERSONA_TONE = freeze({
  gentle: '语气轻，一句就够，别用祈使句。',
  genki: '别用劝的口气，用打岔的口气（「欸，几点了你知道吗」），说完就跳开。',
  comrade: '说清「明早还要一起干」这类具体理由，别空喊注意身体。',
  guide: '给事实（现在几点、离天亮还有多久），让他自己判断，不要替他决定。',
  tsundere: '先刺一句再收软（「笨蛋，几点了」），只这一句，别连着念。',
  off: '不要带情绪，也不要说教。',
});

function hourOf(at) {
  try { return new Date(Number(at) || Date.now()).getHours(); } catch { return 12; }
}

/** 是否在夜间窗口内。 */
export function isNight(at = Date.now()) {
  const h = hourOf(at);
  return h >= NIGHT.startHour || h < NIGHT.endHour;
}

/**
 * 当晚的窗口 key。23:30 与次日 01:00 必须得到同一个 key，否则跨零点会重置额度，
 * 变成「一晚提醒两次」。
 */
export function nightKey(at = Date.now()) {
  const d = new Date(Number(at) || Date.now());
  const h = d.getHours();
  /* 23 点算今天，0–5 点算昨天（因为那一夜是从昨天 23 点开始的）。 */
  if (h < NIGHT.endHour) d.setDate(d.getDate() - 1);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + day;
}

/** 时段的中文说法，只用于「他说的是时间」那种场景，不用于叙事。 */
export function clockText(at = Date.now()) {
  try {
    const d = new Date(Number(at) || Date.now());
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  } catch { return ''; }
}

/**
 * 现在能不能提睡觉。
 *
 * @param {object} o
 * @param {number} [o.at]        时刻
 * @param {string} [o.text]      用户这一轮说的话（判「问时间 / 已经在睡」）
 * @param {string} [o.personaId] 人格 id，决定用什么口气提
 * @param {boolean} [o.used]     宿主记的「这个晚上提过没有」
 * @returns {{ allow:boolean, reason:string, line:string, window:string, askedTime:boolean }}
 *          line 为空串表示不需要注入任何东西（白天且没有相关上下文时）。
 */
export function sleepGate(o = {}) {
  const opts = o && typeof o === 'object' ? o : {};
  const at = Number.isFinite(Number(opts.at)) ? Number(opts.at) : Date.now();
  const text = String(opts.text == null ? '' : opts.text);
  const pid = String(opts.personaId || 'gentle');
  const used = opts.used === true;
  const night = isNight(at);
  const askedTime = ASK_TIME.test(text);
  const goingToBed = GOING_TO_BED.test(text);
  const window = nightKey(at);
  const tone = PERSONA_TONE[pid] || PERSONA_TONE.gentle;

  /* 已经在说要睡了：不劝、不加码，顺着收尾。这条比额度优先 ——
     人家都要关了，再来一句「记得早睡」纯属废话。 */
  if (goingToBed) {
    return freeze({
      allow: false, reason: 'already-going', window, askedTime,
      line: '他已经在收尾要去睡了。不要劝、不要叮嘱、不要安排明天，最多一句很短的道晚安。',
    });
  }

  if (!night) {
    /* 白天与下午：明确禁止劝睡。下午那句是重点 —— 用户点名要求它积极一点。 */
    const h = hourOf(at);
    const afternoon = h >= 13 && h < 18;
    return freeze({
      allow: false, reason: afternoon ? 'afternoon' : 'daytime', window, askedTime,
      /* 措辞只给正向靶子：「别把它说成 X」这种否定式示例会把 X 一起送进上下文，
         模型很容易反手就照着 X 说。负面靶子一律不出现在提示词里。 */
      line: afternoon
        ? '现在是下午，一天里还能再推一段的时候。不要劝睡、不要建议休息、不要提作息；'
          + '语气往前、往亮的方向走，就当这一天的势头还在。'
        : '现在是白天。不要劝睡、不要建议休息、不要评价作息。',
    });
  }

  /* 问时间：额外放行一次，不消耗也不受已用额度限制（用户自己把话递过来了）。 */
  if (askedTime) {
    return freeze({
      allow: true, reason: 'asked-time', window, askedTime,
      line: '他在问时间。如实说出现在几点（' + clockText(at) + '），'
        + '可以顺带一句「这个点了」；只这一句，不展开、不劝、不列作息建议。' + tone,
    });
  }

  if (used) {
    return freeze({
      allow: false, reason: 'quota-used', window, askedTime,
      line: '现在确实很晚了，但这一晚已经提过休息了。这次**不要再提**睡觉、'
        + '不要再暗示他该歇了，也不要评价他的作息；说别的事，正常说。',
    });
  }

  return freeze({
    allow: true, reason: 'first-of-night', window, askedTime,
    line: '现在很晚了（' + clockText(at) + '）。这一晚可以提**一次**早点休息：'
      + '只说一句，说完就转到别的事；不要说教、不要反复催、不要给作息建议。' + tone,
  });
}

/**
 * 宿主侧的额度账：按窗口记「提过没有」。
 * 独立成对象是为了让桥不必自己写 Map + 窗口判断（那段最容易写错跨零点）。
 * 纯内存，进程退出即清空 —— 额度这种东西不值得落盘。
 */
export function createSleepLedger(opts = {}) {
  const maxSessions = Math.max(8, Number(opts.maxSessions) || 64);
  const used = new Map();   // sessionId -> windowKey
  function has(sessionId, at) {
    const key = nightKey(at);
    return used.get(String(sessionId || 'default')) === key;
  }
  function mark(sessionId, at) {
    const sid = String(sessionId || 'default');
    if (used.size >= maxSessions && !used.has(sid)) {
      /* 上限保护：Map 保插入序，丢最老的会话，避免长跑进程无限涨。 */
      const eldest = used.keys().next();
      if (!eldest.done) used.delete(eldest.value);
    }
    used.set(sid, nightKey(at));
  }
  function snapshot() {
    return freeze({ sessions: used.size });
  }
  return freeze({ has, mark, snapshot });
}

export default { NIGHT, isNight, nightKey, clockText, sleepGate, createSleepLedger };
