/* temporalGap.mjs — 时间感：不只是「现在几点」，而是「隔了多久、这次和上次比是什么样」
 * （2026-11-13，用户要求补齐；对标前沿做法）
 *
 * ── 前沿依据 ──────────────────────────────────────────────────────────────
 *  · Mind the Gap / GapChat（TA-RAG）：长期对话最假的地方就是没有时间感 ——
 *    隔三天回来，模型还接着上一秒的语境答。它们的解法是显式给「gap」+
 *    事件进度标签（进度标签比日程明细更有效，因为它是「预消化」的判断）。
 *  · Socius：时间感知拆成三件 —— 八段「一天中的位置」（每段带行为含义）、
 *    会话间隔感知（**还记住上一次的间隔**，用来判断「最近来得勤了 / 隔了很久」）、
 *    时区。并且强调：间隔本身有意义，但别演成「我等了你很久」。
 *  · Temporal Blindness（ACL 2026）：不给显式时间戳，模型就默认「一切都刚刚发生」；
 *    给了之后还要分层（静态事实 / 慢变 / 实时），否则会反复去重新核实没变的东西。
 *
 * ── 本模块的边界 ──────────────────────────────────────────────────────────
 * 纯函数：只吃时间戳，只吐事实与一句话判断。零 IO、零模型、零随机。
 * 输出里的 note 是**给判断用的事实**，不是台词；并且明写三条禁令：
 * 不演等待、不把间隔当情感筹码、不凭间隔推断对方生活发生了什么。
 */
const freeze = (v) => Object.freeze(v);

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/* 八段「一天中的位置」，每段带一句行为含义（Socius 的八段口径，按中文语境改写）。
   含义只描述「多数人此刻的状态」，不是对**这个用户**的断言。 */
export const DAYPARTS = freeze([
  freeze({ id: 'deep-night', from: 0, to: 5, label: '后半夜', note: '这个点还醒着，多半不是常态' }),
  freeze({ id: 'early', from: 5, to: 8, label: '清早', note: '刚开始一天' }),
  freeze({ id: 'morning', from: 8, to: 11, label: '上午', note: '已经进入状态' }),
  freeze({ id: 'noon', from: 11, to: 13, label: '中午', note: '可能在吃饭、短歇' }),
  freeze({ id: 'afternoon', from: 13, to: 17, label: '下午', note: '一天里最满的一段' }),
  freeze({ id: 'evening', from: 17, to: 20, label: '傍晚', note: '在收尾' }),
  freeze({ id: 'night', from: 20, to: 23, label: '晚上', note: '松下来了' }),
  freeze({ id: 'late-night', from: 23, to: 24, label: '深夜', note: '该睡了' }),
]);

export function dayPart(at = Date.now()) {
  const h = new Date(Number(at) || Date.now()).getHours();
  return DAYPARTS.find((p) => h >= p.from && h < p.to) || DAYPARTS[4];
}

/* 间隔分档。上限用 Infinity 收口，避免「查不到档」的分支。 */
export const GAPS = freeze([
  freeze({ id: 'same-turn', max: 2 * MIN, label: '刚说过' }),
  freeze({ id: 'short', max: 30 * MIN, label: '半小时内' }),
  freeze({ id: 'hour', max: 3 * HOUR, label: '几小时内' }),
  freeze({ id: 'half-day', max: 12 * HOUR, label: '半天' }),
  freeze({ id: 'day', max: 2 * DAY, label: '一两天' }),
  freeze({ id: 'days', max: 7 * DAY, label: '几天' }),
  freeze({ id: 'week', max: 30 * DAY, label: '几周' }),
  freeze({ id: 'month', max: Infinity, label: '一个月以上' }),
]);

export function gapBand(ms) {
  const v = Math.max(0, Number(ms) || 0);
  return GAPS.find((g) => v <= g.max) || GAPS[GAPS.length - 1];
}

/** 人话时长：3 天 4 小时 / 47 分钟 / 刚一会儿。不四舍五入到「好几天」那种糊话。 */
export function humanize(ms) {
  const v = Math.max(0, Number(ms) || 0);
  if (v < MIN) return '几十秒';
  if (v < HOUR) return Math.round(v / MIN) + ' 分钟';
  const d = Math.floor(v / DAY);
  const h = Math.round((v - d * DAY) / HOUR);
  if (d > 0) return d + ' 天' + (h > 0 ? ' ' + h + ' 小时' : '');
  return Math.max(1, Math.round(v / HOUR)) + ' 小时';
}

/**
 * @param {object} input
 * @param {number} input.now        现在
 * @param {number} input.lastChatAt 上一次对话（0 / 空 = 没有记录）
 * @param {number} input.prevChatAt 上上次对话（用于「这次比上次更勤还是更疏」）
 */
export function describe(input = {}) {
  const o = input && typeof input === 'object' ? input : {};
  const now = Number(o.now) || Date.now();
  const last = Number(o.lastChatAt) || 0;
  const prev = Number(o.prevChatAt) || 0;
  const part = dayPart(now);

  if (!last) {
    return freeze({
      ok: true,
      firstTalk: true,
      gapMs: null,
      gapText: '',
      band: freeze({ id: 'first', label: '第一次' }),
      prevGapMs: null,
      cadence: 'unknown',
      dayPart: part,
      note: '这是这条会话里的第一次对话（或没有更早的记录）。不要说「好久不见」，也不要去猜他之前在哪。',
      modelCalls: 0, storesText: false,
    });
  }

  const gapMs = Math.max(0, now - last);
  const band = gapBand(gapMs);
  const prevGapMs = (prev && last > prev) ? last - prev : null;

  /* 节奏：只看两次间隔的比值，且要求差异够大才下判断（避免把 3 分钟 vs 5 分钟说成「更勤了」）。
     比值判定是确定性的，不依赖模型，也不需要历史统计。 */
  let cadence = 'unknown';
  if (prevGapMs && prevGapMs >= 10 * MIN) {
    const ratio = gapMs / prevGapMs;
    if (ratio >= 1.8) cadence = 'longer';       // 这次隔得更久
    else if (ratio <= 0.55) cadence = 'shorter'; // 这次来得更勤
    else cadence = 'usual';
  }

  const bits = ['距上次对话 ' + humanize(gapMs) + '（' + band.label + '）'];
  if (prevGapMs) bits.push('上次之前隔了 ' + humanize(prevGapMs));
  bits.push('现在是' + part.label + '，' + part.note);

  return freeze({
    ok: true,
    firstTalk: false,
    gapMs,
    gapText: humanize(gapMs),
    band: freeze({ id: band.id, label: band.label }),
    prevGapMs,
    cadence,
    dayPart: part,
    note: bits.join('；')
      + '。这是事实，不是情绪筹码：不要演「我等了你很久」，不要拿间隔评判他，'
      + '也不要凭间隔推断他这段时间经历了什么。'
      + (cadence === 'longer' ? '间隔比上次更久，可以先接上语境、别急着追问。'
        : cadence === 'shorter' ? '这次回来得比上次勤，正常接话就行。' : ''),
    /* 分层：哪些信息值得重新核实、哪些别反复确认（Temporal Blindness 的教训）。 */
    staleHint: freeze({
      refresh: gapMs >= 6 * HOUR,     // 超过 6 小时：时间性事实（今天做了什么）可能变了
      keep: gapMs < 6 * HOUR,         // 6 小时内：偏好与设定类信息不必重问
    }),
    modelCalls: 0, storesText: false, deterministic: true,
  });
}

export default { describe, dayPart, gapBand, humanize, DAYPARTS, GAPS };
