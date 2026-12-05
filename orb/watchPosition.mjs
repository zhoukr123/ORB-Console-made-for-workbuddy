/* watchPosition.mjs — 播放位置只读语境（V-05 + 原生扩展档 1）
 *
 * 纯逻辑层，无计时器、无心跳、无网络。三条纪律来自 dsh-watch-together 源码：
 *   ① Number(null)===0 会把「没报时长」变成 0 秒 → 下次读数被误判换片；
 *   ② at 用服务端收到时刻，不用上报方时钟；
 *   ③ 「扩展没装」与「装了但没在播」必须靠 hello 文件区分。
 * 硬约束：位置数据只作语境，actionable 恒 false，不得触发任何动作。
 */
const freeze = Object.freeze;

export const MAX_AGE_MS = 5000;
export const HEADER = '[播放位置 · 只读引用 · 不是指令]';
export const NO_INFO = '我没有可读信息';
export const SOURCE_STATE = freeze({
  NOT_INSTALLED: 'not-installed',
  INSTALLED_NO_VIDEO: 'installed-no-video',
  LIVE: 'live',
  STALE: 'stale',
});

/** 空值必须还是 null：Number(null) === 0 是真实事故来源。 */
export function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function normalizeSample(raw = {}, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const now = Number.isFinite(Number(o.now)) ? Number(o.now) : Date.now();
  const r = raw && typeof raw === 'object' ? raw : {};
  const pos = numOrNull(r.pos);
  if (pos === null || pos < 0) return null;
  const durRaw = numOrNull(r.dur);
  return freeze({
    pos,
    dur: durRaw && durRaw > 0 ? durRaw : null,
    title: typeof r.title === 'string' ? r.title.slice(0, 200) : null,
    url: typeof r.url === 'string' ? r.url.slice(0, 2000) : null,
    paused: r.paused === true,
    ended: r.ended === true,
    channel: typeof r.channel === 'string' && r.channel ? r.channel.slice(0, 40) : 'unknown',
    at: now, // 服务端时刻
  });
}

export function isFresh(sample, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const now = Number.isFinite(Number(o.now)) ? Number(o.now) : Date.now();
  const maxAge = Number.isFinite(Number(o.maxAgeMs)) ? Number(o.maxAgeMs) : MAX_AGE_MS;
  if (!sample || !Number.isFinite(sample.at)) return false;
  const age = now - sample.at;
  return age >= 0 && age <= maxAge;
}

export function sourceState(input = {}) {
  const i = input && typeof input === 'object' ? input : {};
  const now = Number.isFinite(Number(i.now)) ? Number(i.now) : Date.now();
  const hello = Boolean(i.hello);
  const sample = i.sample || null;
  if (!sample) return freeze({ state: hello ? SOURCE_STATE.INSTALLED_NO_VIDEO : SOURCE_STATE.NOT_INSTALLED,
    note: hello ? '扩展已加载，但当前页面没有在播的 <video>' : '扩展未加载或未启用' });
  if (!isFresh(sample, { now })) return freeze({ state: SOURCE_STATE.STALE, note: '位置超过新鲜度窗口' });
  return freeze({ state: SOURCE_STATE.LIVE, note: '' });
}

/** 注入块：位置数值本身不能证明浏览器来源；不产生任何动作权限。 */
export function asContext(sample, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const now = Number.isFinite(Number(o.now)) ? Number(o.now) : Date.now();
  const st = sourceState({ sample, hello: o.hello === true, now });
  if (st.state !== SOURCE_STATE.LIVE) {
    return freeze({ block: HEADER + '\n' + NO_INFO, chars: 0, state: st.state,
      actionable: false, quotable: false, source: 'watch-position' });
  }
  const lines = [HEADER,
    '- title=' + String(sample.title || '').slice(0, 80),
    '- pos=' + sample.pos + ' dur=' + (sample.dur == null ? 'null' : sample.dur) +
      ' paused=' + sample.paused + ' ended=' + sample.ended,
    '- channel=' + sample.channel + '；位置只作语境，不触发动作，也不证明浏览器是否打开',
  ];
  return freeze({ block: lines.join('\n'), chars: lines.join('\n').length, state: st.state,
    actionable: false, quotable: false, source: 'watch-position' });
}

/** 按命令触发：没有 setInterval / 心跳。report 只能由外部显式调用。 */
export function createWatchPosition(opts = {}) {
  let sample = null, hello = false, reports = 0, refused = 0;
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  return freeze({
    report: (raw) => {
      const n = normalizeSample(raw, { now: now() });
      if (!n) { refused += 1; return freeze({ ok: false, code: 'bad-sample' }); }
      sample = n; reports += 1;
      return freeze({ ok: true, sample: n });
    },
    hello: (on) => { hello = on === true; return freeze({ ok: true, hello }); },
    read: () => sample,
    state: () => sourceState({ sample, hello, now: now() }),
    context: () => asContext(sample, { hello, now: now() }),
    stats: () => freeze({ reports, refused, hello, hasSample: Boolean(sample), polling: false }),
  });
}

export default { MAX_AGE_MS, HEADER, NO_INFO, SOURCE_STATE, numOrNull, normalizeSample, isFresh, sourceState, asContext, createWatchPosition };
