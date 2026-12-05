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
  freeze({ id: 'deep-night', from: 0, to: 5, label: '后半夜', note: '这个点还醒着' }),
  freeze({ id: 'early', from: 5, to: 8, label: '清早', note: '刚开始一天' }),
  freeze({ id: 'morning', from: 8, to: 11, label: '上午', note: '已经进入状态' }),
  freeze({ id: 'noon', from: 11, to: 13, label: '中午', note: '可能在吃饭、短歇' }),
  freeze({ id: 'afternoon', from: 13, to: 17, label: '下午', note: '一天里还能再推一段的时候' }),
  freeze({ id: 'evening', from: 17, to: 20, label: '傍晚', note: '在收尾' }),
  freeze({ id: 'night', from: 20, to: 23, label: '晚上', note: '松下来了' }),
  freeze({ id: 'late-night', from: 23, to: 24, label: '深夜', note: '该收尾了' }),
]);

export function dayPart(at = Date.now()) {
  const h = new Date(Number(at) || Date.now()).getHours();
  return DAYPARTS.find((p) => h >= p.from && h < p.to) || DAYPARTS[4];
}

/* 绝对时钟（2026-11-16，用户实测修复）：只给「后半夜 / 深夜」这种标签，
   模型会自己换算出「凌晨四点」——用户系统托盘明明是 00:35。
   这里给出**唯一可引用的钟点真源**，并明令不许自行换算或编造更精确的时间。
   与 logBus/session/artifactView 同口径：固定 UTC+8，不依赖宿主 TZ。 */
const SHANGHAI_OFFSET_MS = 8 * 3600 * 1000;
const WEEKDAY = freeze(['日', '一', '二', '三', '四', '五', '六']);

/* 24 小时制的 hh:mm → 中文口语钟点（2026-11-18 用户实测修复）。
   用户本地 13:00 发消息，模型把 "13:31" 自行译成「下午三点半」——错 2 小时。
   根因是 system 只给了数字钟点，12/24 换算交给模型，它按「13→三点」猜。
   这里直接给出可照抄的口语说法（下午一点三十一分），模型不许再换算。 */
const CN_NUM = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
function cnHour24(h) {
  if (h <= 10) return CN_NUM[h];
  if (h === 11) return '十一';
  if (h === 12) return '十二';
  if (h < 20) return '十' + CN_NUM[h - 10];       // 13 → 十三
  if (h === 20) return '二十';
  return '二十' + CN_NUM[h - 20];                  // 21 → 二十一
}
function spokenClock(h, m) {
  const h12 = h % 12 === 0 ? 12 : h % 12;         // 13 → 1，0 → 12
  const mer = h < 6 ? '凌晨' : h < 12 ? '上午' : h < 13 ? '中午' : h < 18 ? '下午' : '晚上';
  const hourWord = h12 === 10 ? '十' : h12 === 11 ? '十一' : h12 === 12 ? '十二' : CN_NUM[h12];
  const minuteWord = m === 0 ? '整' : m < 10 ? CN_NUM[m] + '分' : m === 10 ? '十分'
    : m < 20 ? '十' + CN_NUM[m - 10] + '分'
      : m % 10 === 0 ? CN_NUM[Math.floor(m / 10)] + '十分'
        : CN_NUM[Math.floor(m / 10)] + '十' + CN_NUM[m % 10] + '分';
  return mer + hourWord + '点' + minuteWord;
}

export function clock(at = Date.now()) {
  const ms = Number(at) || Date.now();
  const d = new Date(ms + SHANGHAI_OFFSET_MS);
  const p = (n) => String(n).padStart(2, '0');
  const hh = d.getUTCHours();
  const mm = d.getUTCMinutes();
  const part = dayPart(ms);
  return freeze({
    ok: true,
    date: d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()),
    weekday: '周' + WEEKDAY[d.getUTCDay()],
    hhmm: p(hh) + ':' + p(mm),
    hour: hh,
    minute: mm,
    /* 可照抄的口语钟点：模型要报时间时只能用这一句，不许自己把 24h 数字换算成中文。 */
    spoken: spokenClock(hh, mm),
    /* 带日期的完整说法，模型直接引用这句，不再自己推算时段对应的钟点。 */
    text: d.getUTCFullYear() + ' 年 ' + (d.getUTCMonth() + 1) + ' 月 ' + d.getUTCDate()
      + ' 日（周' + WEEKDAY[d.getUTCDay()] + '）' + p(hh) + ':' + p(mm)
      + '（' + spokenClock(hh, mm) + '）'
      + '，' + part.label + '（本地时间 UTC+8）',
  });
}

/* 时段标签 → 人话时，只允许引用本函数给出的钟点；不许「后半夜≈凌晨四点」这种推算。 */
export const CLOCK_RULE = freeze(
  '钟点与日期以这里的绝对时间为准：括号里的中文（如「下午一点三十一分」）就是可直接照抄的口语说法，'
  + '数字 13:31 和它是同一时刻。只许原样引用，不要自行换算、估算或说得更精确'
  + '——已实测两类错误：把 00:35 说成「凌晨四点」、把 13:31 说成「下午三点半」。'
  + '用户没问时间就别主动报时。',
);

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
  const clk = clock(now);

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
      clock: clk,
      note: '[本地时钟] ' + clk.text + '。' + CLOCK_RULE
        + '\n这是这条会话里的第一次对话（或没有更早的记录）。不要说「好久不见」，也不要去猜他之前在哪。',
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
    clock: clk,
    note: '[本地时钟] ' + clk.text + '。' + CLOCK_RULE
      + '\n' + bits.join('；')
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

export default { describe, dayPart, gapBand, humanize, clock, CLOCK_RULE, DAYPARTS, GAPS };
