/* ══════════ 开场问候的多样性：别再每进一次伙伴态都是一句「在呢」 ══════════
 *
 * 背景（2026-11-16 用户反馈）：每次进伙伴形态，第一句永远是「在呢」。
 * 根因不是模型偷懒 —— 这条路根本不经过模型：面板 greet() 发 session.greet，
 * 桥里 M5 expressionMap 给一个**写死的** bubble '在呢'。写死的东西当然不会变。
 *
 * 设计边界（这几条比"多样"更重要）：
 *   1. **仍然是白名单**：候选项内建在这里，bridge 只能从中挑，不能自己编一句塞进来。
 *      这条是 expressionMap 的立身之本，不能为了多样化破掉。
 *   2. **不断言感知**：不知道用户在哪、在做什么、是不是刚回来。
 *      「你回来啦」只有在 user.return 事件真的发生时才算事实 —— 问候里不许借用。
 *   3. **不推销能力**：开场不是介绍自己会什么。能力类邀请由具体话题卡负责。
 *   4. **确定性可复现**：同一时间槽 + 同一会话种子 → 同一句。
 *      随机数会让日志无法复现，也会让"为什么这次说了这句"没法回答。
 *
 * 时段切分沿用 senseTime 的直觉，但**不 import 它** —— 这里是问候语选词，
 * 不是"深夜判定"，两件事的边界不该耦合在一起。
 */

/** 时段 id。刻意只做 7 段，够区分语气，不至于碎到每段只剩一句。 */
export const SLOT = Object.freeze({
  NIGHT: 'night',           // 00-05 后半夜
  DAWN: 'dawn',             // 05-08 天快亮
  MORNING: 'morning',       // 08-11 上午
  NOON: 'noon',             // 11-14 中午
  AFTERNOON: 'afternoon',   // 14-18 下午
  EVENING: 'evening',       // 18-23 傍晚
  LATE: 'late',             // 23-24 深夜
});

/* 每个时段多条，且**句法不重复**：短句 / 半句 / 反应 / 回指 / 轻推混着放。
   如果一整组都是「XX好」，那和一句「在呢」没有本质区别，只是换了个字。 */
const POOL = Object.freeze({
  /* 后半夜（0-5）：2026-11-16 改。原来这组里有「后半夜了，你还没停」「还没睡？」
     这类每句都带评价的句子，用户明确说不要每句都提睡。现在只留**一句**提休息，
     其余是中性观察或正向的在场感 —— 深夜不必等于低气压。 */
  night: Object.freeze([
    '这个点还醒着。',
    '我也没睡。',
    '还有精神啊。',
    '灯还亮着。',
    '在。',
    '嗯，我在。',
    '要是快收尾了，弄完就歇。',
    '我陪你到收工。',
  ]),
  dawn: Object.freeze([
    '天快亮了。',
    '这么早。',
    '醒得挺早啊。',
    '窗外该泛白了吧。',
    '早。',
    '在呢。',
  ]),
  morning: Object.freeze([
    '早。',
    '早啊…',
    '起了？',
    '上午好。',
    '在呢，今天想先动哪件？',
    '我在这儿。',
    '早啊，脑子清醒了没。',
  ]),
  noon: Object.freeze([
    '到饭点了。',
    '中午了，先吃还是先忙？',
    '在。',
    '上午那段跑完了，缓一下。',
    '下午还长，吃点东西再上。',
  ]),
  /* 下午（14-18）：2026-11-16 用户口径「下午被定义为最没劲的时候，这时候应当
     表现得更积极一些」。整组重写 —— 原来六句里四句在替用户预设低气压
     （最没劲 / 困了吧 / 最难熬 / 慢慢来），那不是共情，是替人先躺下。 */
  afternoon: Object.freeze([
    '下午这段，能干点实的。',
    '还有半天，够推一件。',
    '在呢，手上那件事到哪了？',
    '这个点脑子通常还行，别浪费。',
    '下午好。',
    '我在这儿，接着来？',
  ]),
  evening: Object.freeze([
    '天黑了。',
    '天黑得越来越早了…',
    '晚上好。',
    '在，今天怎么样？',
    '忙完了？',
    '这个点总算能松一下。',
    '我在。',
  ]),
  late: Object.freeze([
    '还不睡？',
    '这个点了。',
    '还有什么没弄完？',
    '夜深了，我陪你到收工。',
    '在呢。',
  ]),
});

/** 时段外兜底：时钟读不到 / 异常时用它，绝不让问候变成空。 */
export const FALLBACK = Object.freeze(['在。', '我在。', '嗯，在。']);

/** 全部候选（去重后）。expressionMap 用它做白名单校验，单一真源。 */
export const SESSION_GREETINGS = Object.freeze(
  [...new Set(Object.values(POOL).flat().concat(FALLBACK))],
);

/** 小时 → 时段。接受 >24 的写法（23,24,25 都算深夜），跟既有 lifeTopics 的时段区间一致。 */
export function slotOf(at = Date.now()) {
  let h = 0;
  try {
    const d = at instanceof Date ? at : new Date(Number(at) || Date.now());
    h = d.getHours();
  } catch { h = 0; }
  if (h >= 23) return SLOT.LATE;
  if (h >= 18) return SLOT.EVENING;
  if (h >= 14) return SLOT.AFTERNOON;
  if (h >= 11) return SLOT.NOON;
  if (h >= 8) return SLOT.MORNING;
  if (h >= 5) return SLOT.DAWN;
  return SLOT.NIGHT;
}

/* FNV-1a：不需要密码学强度，只要「同样的输入永远同样的输出」。 */
function hash32(s) {
  let h = 2166136261;
  const str = String(s == null ? '' : s);
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * 挑一句开场问候。
 *
 * @param {object} o
 * @param {number} [o.at]     时刻（毫秒）。决定时段与时间槽。
 * @param {string} [o.seed]   会话种子（通常 sessionId），让不同会话错开。
 * @param {string} [o.last]   上一句，用来避免连着两次一样。
 * @returns {{ text: string, slot: string, index: number, candidates: number }}
 */
export function pickGreeting(o = {}) {
  const opts = o && typeof o === 'object' ? o : {};
  const at = Number.isFinite(Number(opts.at)) ? Number(opts.at) : Date.now();
  const slot = slotOf(at);
  const pool = POOL[slot] && POOL[slot].length ? POOL[slot] : FALLBACK;
  const seed = String(opts.seed == null ? '' : opts.seed).slice(0, 80);
  const last = String(opts.last == null ? '' : opts.last).trim();
  /* 10 分钟时间槽参与哈希：短时间内重复进形态不会乱跳（日志可复现），
     跨过 10 分钟自然换一句。真正防连撞的是下面的 last 避让。 */
  const bucket = Math.floor(at / (10 * 60 * 1000));
  const base = hash32(slot + '|' + seed + '|' + bucket);
  let index = base % pool.length;
  /* 只避让一次：池子够大，挪一格就够；挪完还是同一句说明池子只有一句，那就认了。 */
  if (pool.length > 1 && pool[index] === last) index = (index + 1) % pool.length;
  return Object.freeze({
    text: pool[index],
    slot,
    index,
    candidates: pool.length,
  });
}

/** 治理/测试用：只读快照。 */
export function snapshot() {
  return Object.freeze({
    slots: Object.keys(POOL),
    perSlot: Object.fromEntries(Object.entries(POOL).map(([k, v]) => [k, v.length])),
    total: SESSION_GREETINGS.length,
  });
}

export default { SLOT, SESSION_GREETINGS, FALLBACK, slotOf, pickGreeting, snapshot };
