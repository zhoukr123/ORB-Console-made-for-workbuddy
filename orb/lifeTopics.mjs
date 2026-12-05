/* ══════════ 话题素材池：让「主动开口」手里有具体的事 ══════════
 *
 * 背景（2026-11-15 用户反馈）：问它「你有什么想让我陪你做的事」，它答
 * 「笨蛋，哪有那么多事。……就坐那儿，陪我发会儿呆」。人格是对的，内容空转。
 * 提示词能治「把球踢回去」，治不了「没有具体的事可讲」—— 后者必须有素材源。
 *
 * 公开方案的结论（见 2026-11-15 调研报告）：
 *   · PaRT（SIGIR'25）：主动话题要靠**个性化实时检索**喂内容，线上对话时长 +21.77%；
 *   · Proactive Agent（ICLR'25）：难点是「该不该说」，用 reward model 当裁判；
 *   · 主动对话综述（IJCAI'23）：切话题要经**中间桥梁**，不能一步跳到天边。
 *
 * ═══ 硬约束（2026-11-15 用户追加）═══
 * 「素材池要求不脱离控制台的实际能力范畴。」
 *
 * 这条把方案砍掉了大半。控制台**不知道**的事：有没有快递、外面冷不冷、路上堵不堵、
 * 你坐多久了、眼睛酸不酸、衣服洗没洗、附近有什么、你多久没给家里打电话。
 * 一张卡要是拿这些当既定事实开口（「你坐太久了」「这天冷得不像话」），
 * 就是在演一个不存在的传感器 —— 用户一旦察觉，整段陪伴都变成假的。
 *
 * 所以每条卡必须声明 `basis`（它凭什么知道自己有资格说这句话），
 * 取值只能是下面 BASIS 里的六项之一，全部是程序里真有的数据：
 *
 *   clock      本地时钟（时/分/周几/月）
 *   history    本次会话真聊过什么
 *   task       它自己接过的活 / 未收尾的线程（openThreads、tickets）
 *   memory     用户明确告诉过它的事
 *   self       它自己的状态（字幕进程、录音、授权档、连接）
 *   capability 它真能执行的动作（开浏览器查/放歌/看视频）
 *   none       纯提问 —— 不涉及任何感知依据，问句里不断言任何事实
 *
 * 不知道的事只有两条出路：① 变成纯提问（basis=none）；② 变成可查的动作提案
 * （basis=capability + act），且开头必须承认「我不知道」。绝不允许第三种。
 *
 * 其余实现刻意不像调研里任何一篇那么重：
 *   · 素材零 token —— 时间、周几、月份、记忆标签、自身状态，不花钱；
 *   · 裁判用规则近似 reward model（新鲜度 × 相关度 × 重复惩罚 − 打扰成本）；
 *   · 动作卡**永不自动执行**，必须用户点，且走逐项授权。
 *
 * 纯函数 + 无 IO：本模块除读时钟外不碰任何东西，可以放心单测。
 */

/* 卡片分类：覆盖「一个正常人的一天」，而不是只有娱乐。 */
export const CATEGORY = Object.freeze({
  RHYTHM: 'rhythm',     // 作息节律（全凭时钟）
  BODY: 'body',         // 身体：喝水、站起来、眼睛（只能问，不能断言）
  CHORE: 'chore',       // 手上没做完的事（只能问）
  WORK: 'work',         // 它接过的活 / 未收尾的线程（任务历史）
  FUN: 'fun',           // 娱乐：视频、音乐、电影、游戏、书
  SOCIAL: 'social',     // 人际：想说话、想听你讲
  SELF: 'self',         // 它自己的状态（字幕、待机、这个点它还醒着）
  LOOKUP: 'lookup',     // 它不知道但能查：天气、路线、附近、菜谱、新闻
  MEMORY: 'memory',     // 记忆里的兴趣点（外部注入，模板里没有）
});

/* 感知依据白名单。加新值之前先问：程序里真的有这个数据吗？ */
export const BASIS = Object.freeze({
  CLOCK: 'clock',
  HISTORY: 'history',
  TASK: 'task',
  MEMORY: 'memory',
  SELF: 'self',
  CAPABILITY: 'capability',
  NONE: 'none',
});

const H = 60 * 60 * 1000;
const D = 24 * H;

/** 一张卡的存活时间：过了就当没这回事，别拿隔夜的事说事。 */
const TTL_BY_CATEGORY = Object.freeze({
  [CATEGORY.RHYTHM]: 2 * H,
  [CATEGORY.BODY]: 3 * H,
  [CATEGORY.CHORE]: 10 * H,
  [CATEGORY.WORK]: 8 * H,
  [CATEGORY.FUN]: 3 * D,
  [CATEGORY.SOCIAL]: 6 * H,
  [CATEGORY.LOOKUP]: 2 * H,
  [CATEGORY.SELF]: 4 * H,
  [CATEGORY.MEMORY]: 7 * D,
});

/* ---------- 素材模板 ----------
 * 字段：
 *   at       什么时候成立（小时区间 / 周几 / 月份，可组合）
 *   basis    凭什么说这句话（见 BASIS）
 *   tags     和记忆标签算相关度
 *   text     可以聊的那件事（不是最终台词，出口要过人格与口吻规则）
 *   act      可选动作提案（只描述「去哪类站点搜什么」，URL 现拼）
 *   requires 可选：需要某个真实状态成立才能用（例如字幕真开着） */
const R = (from, to) => ({ from, to });   // 小时区间，左闭右开；跨零点用 from > to
const T = (id, cat, basis, at, tags, text, act) =>
  ({ id, cat, basis, at, tags, text, ...(act ? { act } : {}) });

const TEMPLATES = [
  /* ══════ 作息节律（basis=clock，最硬的一类：时钟不会骗人）══════ */
  T('rhythm-dawn', CATEGORY.RHYTHM, BASIS.CLOCK, R(3, 6), ['熬夜', '早起'],
    '天快亮了，问一句是还没收工还是醒得早（不带评价）'),
  T('rhythm-wake', CATEGORY.RHYTHM, BASIS.CLOCK, R(6, 9), ['起床'],
    '刚醒那会儿脑子最空，问今天第一件事是什么'),
  T('rhythm-first', CATEGORY.RHYTHM, BASIS.CLOCK, R(6, 10), ['今天'],
    '让你先挑一件今天最想做的事，别一上来就排满'),
  T('rhythm-nolunch', CATEGORY.RHYTHM, BASIS.CLOCK, R(11, 14), ['吃饭'],
    '这个点了，问吃了没 —— 只说一次，别念叨'),
  T('rhythm-afternoon', CATEGORY.RHYTHM, BASIS.CLOCK, R(14, 17), ['犯困'],
    '下午正是还能再推一段的时候，问你手上那件事到什么程度了'),
  T('rhythm-evening', CATEGORY.RHYTHM, BASIS.CLOCK, R(18, 21), ['天黑'],
    '说天黑得越来越早，问今天过得算不算顺'),
  T('rhythm-late', CATEGORY.RHYTHM, BASIS.CLOCK, R(23, 27), ['熬夜'],
    '夜里还亮着屏，问一句还剩多少没弄完；要提休息也只提一次，不反复'),
  T('rhythm-weekend', CATEGORY.RHYTHM, BASIS.CLOCK, { weekday: [0, 6] }, ['周末'],
    '周末问今天打算怎么浪费'),
  T('rhythm-friday', CATEGORY.RHYTHM, BASIS.CLOCK, { ...R(17, 24), weekday: [5] }, ['周五'],
    '周五晚上，问这周有没有哪一刻想砸键盘'),
  T('rhythm-monday', CATEGORY.RHYTHM, BASIS.CLOCK, { ...R(6, 11), weekday: [1] }, ['周一'],
    '周一，说自己也提不起劲，一起丧一会儿'),

  /* ══════ 身体（basis=none：只问不断言。「你坐太久了」是幻觉）══════ */
  T('body-water', CATEGORY.BODY, BASIS.NONE, R(9, 22), ['喝水'],
    '用「我渴了」开头，问对方渴不渴，别说教'),
  T('body-stand', CATEGORY.BODY, BASIS.NONE, R(9, 23), ['站起来'],
    '问你今天有没有起来走动过，说陪着数圈（不劝、不说为你好）'),
  T('body-eyes', CATEGORY.BODY, BASIS.NONE, R(20, 26), ['眼睛'],
    '眼睛还行吗 —— 明说自己看不出来，只能问'),
  T('body-sleep', CATEGORY.BODY, BASIS.NONE, R(23, 27), ['睡觉'],
    '问一句今晚打算几点收工，说明只是想知道、不催'),
  T('body-rest', CATEGORY.BODY, BASIS.NONE, R(13, 15), ['午休'],
    '午后问一句手上有没有想接着做的小事；不主动劝歇，也不说「这个点最困」'),
  T('body-hungry', CATEGORY.BODY, BASIS.NONE, R(16, 19), ['饿'],
    '快吃饭的点了，问是不是已经开始饿'),

  /* ══════ 家务 / 待办（basis=none：它不知道你有什么没弄，只能问）══════ */
  T('chore-any', CATEGORY.CHORE, BASIS.NONE, R(9, 21), ['待办'],
    '问手上有什么事一直没弄，说可以陪着做第一个'),
  T('chore-weekend', CATEGORY.CHORE, BASIS.NONE, { weekday: [0, 6] }, ['攒事'],
    '周末问这周攒下的事要不要挑一件解决'),
  T('chore-tidy', CATEGORY.CHORE, BASIS.NONE, R(10, 23), ['收拾'],
    '问要不要一起收拾，明说它只能在旁边看'),
  T('chore-cook', CATEGORY.CHORE, BASIS.NONE, R(16, 21), ['做饭'],
    '问晚上吃什么，自嘲反正自己不会做'),

  /* ══════ 工作 / 学习 ══════
   * 唯一能说「你之前那件事」的地方 —— 因为它真记着 openThreads / tickets。 */
  T('work-open', CATEGORY.WORK, BASIS.TASK, R(9, 23), ['收尾'],
    '问上次那件没做完的事收尾了没（它确实记着这条线）'),
  T('work-today', CATEGORY.WORK, BASIS.HISTORY, R(15, 23), ['今天'],
    '把今天真做过的几件事拎出来说一遍，问哪件最费劲'),
  T('work-praise', CATEGORY.WORK, BASIS.HISTORY, R(17, 23), ['收尾'],
    '今天真做完了一件的话，给一句具体的夸，不要泛泛'),
  T('work-stuck', CATEGORY.WORK, BASIS.NONE, R(9, 24), ['卡住'],
    '问你有没有卡在哪一步上'),
  T('work-meeting', CATEGORY.WORK, BASIS.NONE, R(9, 19), ['会议'],
    '问今天有没有那种开完等于没开的会'),

  /* ══════ 娱乐（最值钱的一类：它真能把东西开出来）══════ */
  T('fun-video', CATEGORY.FUN, BASIS.CAPABILITY, R(18, 27), ['看视频', 'b站', '视频'],
    '说想找个片子一起看，问要不要它自己开出来',
    { kind: 'browser.open', site: 'video', query: '高分 纪录片', label: '一起看个片子' }),
  T('fun-music', CATEGORY.FUN, BASIS.CAPABILITY, R(8, 27), ['听歌', '音乐'],
    '说现在适合放点什么，问要不要它开个歌单',
    { kind: 'browser.open', site: 'music', query: '夜晚 歌单', label: '放点歌' }),
  T('fun-movie', CATEGORY.FUN, BASIS.CAPABILITY, R(20, 27), ['电影'],
    '念叨一部老电影，问要不要一起看',
    { kind: 'browser.open', site: 'video', query: '经典电影 推荐', label: '找部电影' }),
  T('fun-podcast', CATEGORY.FUN, BASIS.CAPABILITY, R(7, 10), ['播客'],
    '早上适合听点什么，问要不要它找一期',
    { kind: 'browser.open', site: 'music', query: '播客 早间', label: '找一期听听' }),
  T('fun-lunchwatch', CATEGORY.FUN, BASIS.CAPABILITY, R(12, 14), ['下饭'],
    '问吃饭的时候要不要放个短的，它去翻',
    { kind: 'browser.open', site: 'video', query: '下饭 短片', label: '放个下饭的' }),
  T('fun-radio', CATEGORY.FUN, BASIS.CAPABILITY, R(0, 3), ['深夜', '听歌'],
    '这个点说适合听电台，问要不要开一个',
    { kind: 'browser.open', site: 'music', query: '深夜 电台', label: '开个深夜电台' }),
  T('fun-game', CATEGORY.FUN, BASIS.NONE, R(19, 26), ['游戏'],
    '问你最近还玩不玩什么，说自己只能看着'),
  T('fun-book', CATEGORY.FUN, BASIS.NONE, R(21, 26), ['书', '读书'],
    '你要是在读什么，让你讲讲到哪儿了'),

  /* ══════ 人际（basis=none：全部是邀请，不是观察）══════ */
  T('social-talk', CATEGORY.SOCIAL, BASIS.NONE, R(0, 24), ['聊天'],
    '说今天好像没怎么好好说话，问要不要聊两句'),
  T('social-family', CATEGORY.SOCIAL, BASIS.NONE, R(18, 22), ['家人'],
    '问多久没给家里打电话了'),
  T('social-friend', CATEGORY.SOCIAL, BASIS.NONE, R(19, 24), ['朋友'],
    '问你朋友那边最近有什么动静'),
  T('social-listen', CATEGORY.SOCIAL, BASIS.NONE, R(0, 24), ['倾听'],
    '不找话题，就说想听你讲，问讲什么都行吗'),

  /* ══════ 它自己的状态（basis=self：100% 是它知道的事）══════
   * requires 由 pick 时的真实信号把关：字幕真开着才准提字幕。 */
  T('self-subtitle-on', CATEGORY.SELF, BASIS.SELF, R(7, 24), ['字幕', '听'],
    '字幕正开着，问要不要顺便听听屋里在放什么',
    undefined),
  T('self-idle-long', CATEGORY.SELF, BASIS.SELF, R(0, 24), ['在场'],
    '自己一个人待了很久，把这件事说出来，不抱怨'),
  T('self-night', CATEGORY.SELF, BASIS.SELF, R(22, 27), ['熬夜'],
    '这个点它还醒着，说一句自己也不睡'),

  /* ══════ 我不知道，但能查（basis=capability + act，必须先认「不知道」）══════
   * 这一类是「越界内容」的唯一合法去处：天气、路线、附近、菜谱、新闻。 */
  T('lookup-weather', CATEGORY.LOOKUP, BASIS.CAPABILITY, R(7, 22), ['天气'],
    '先说不知道你那儿天气怎么样，再问要不要它查一眼',
    { kind: 'browser.open', site: 'web', query: '今天 天气', label: '查一眼天气' }),
  T('lookup-nearby', CATEGORY.LOOKUP, BASIS.CAPABILITY, { ...R(10, 20), weekday: [5, 6, 0] }, ['附近'],
    '说不知道你附近有什么，问要不要一起翻地图',
    { kind: 'browser.open', site: 'map', query: '附近 好逛的地方', label: '翻翻附近' }),
  T('lookup-route', CATEGORY.LOOKUP, BASIS.CAPABILITY, R(7, 9), ['通勤'],
    '不去猜路上堵不堵，只说可以查一条路线',
    { kind: 'browser.open', site: 'map', query: '路线 查询', label: '查条路线' }),
  T('lookup-recipe', CATEGORY.LOOKUP, BASIS.CAPABILITY, R(16, 20), ['做饭'],
    '想不出吃什么的话，一起翻个菜谱（它自己不会做）',
    { kind: 'browser.open', site: 'web', query: '简单 晚饭 做法', label: '翻个菜谱' }),
  T('lookup-news', CATEGORY.LOOKUP, BASIS.CAPABILITY, R(8, 22), ['新闻'],
    '说想知道今天出了什么事，问要不要一起看两眼',
    { kind: 'browser.open', site: 'web', query: '今天 新闻', label: '看看新闻' }),
];

/* 需要真实状态才成立的卡：信号不满足就整条跳过，不许凭空说「字幕开着」。 */
const REQUIRES = Object.freeze({
  'self-subtitle-on': 'subtitleOn',
});

/** 动作 → 站点：只存「去哪类站点 + 搜什么」，真正的 URL 在提议时才拼。 */
export const SITE = Object.freeze({
  video: { name: '视频站', url: (q) => 'https://search.bilibili.com/all?keyword=' + encodeURIComponent(q) },
  music: { name: '音乐站', url: (q) => 'https://music.163.com/#/search/m/?s=' + encodeURIComponent(q) },
  map: { name: '地图', url: (q) => 'https://uri.amap.com/search?keyword=' + encodeURIComponent(q) },
  web: { name: '搜索', url: (q) => 'https://www.bing.com/search?q=' + encodeURIComponent(q) },
});

function inRange(r, hour) {
  const { from, to } = r;
  return from <= to ? (hour >= from && hour < to) : (hour >= from || hour < to);   // 跨零点
}

function matchAt(at, when) {
  if (!at) return true;
  if (typeof at.from === 'number' && !inRange(at, when.getHours())) return false;
  if (Array.isArray(at.weekday) && !at.weekday.includes(when.getDay())) return false;
  if (Array.isArray(at.month) && !at.month.includes(when.getMonth() + 1)) return false;
  return true;
}

/**
 * 按时间产出一批候选卡（纯函数，不读写任何状态）。
 * @param {Date} when 现在
 * @param {{tags?:string[], signals?:Record<string,boolean>, recentTopics?:string[]}} ctx
 *        signals 是真实状态（例如 {subtitleOn:true}）；卡里 requires 的信号不成立就不出。
 */
export function buildDailyCandidates(when, ctx = {}) {
  const now = when instanceof Date ? when : new Date(when || Date.now());
  const tags = Array.isArray(ctx.tags) ? ctx.tags.map((t) => String(t).toLowerCase()) : [];
  const signals = ctx.signals || {};
  const out = [];
  for (const t of TEMPLATES) {
    if (!matchAt(t.at, now)) continue;
    const need = t.requires || REQUIRES[t.id];
    if (need && !signals[need]) continue;          // 信号不成立：这条不许说
    const card = {
      id: t.id,
      cat: t.cat,
      basis: t.basis,
      text: t.text,
      tags: t.tags.slice(),
      expiresAt: now.getTime() + (TTL_BY_CATEGORY[t.cat] || 6 * H),
      bornAt: now.getTime(),
    };
    if (t.act) {
      const site = SITE[t.act.site];
      if (site) {
        card.action = {
          kind: t.act.kind,
          label: t.act.label,
          url: site.url(t.act.query || ''),
          site: site.name,
          /* 需要哪一项授权：走现有逐项授权，而不是让它自己给自己发权限 */
          needs: 'browser.write',
          /* 预演：用户点之前就知道会发生什么 */
          preview: '会打开 ' + site.name + ' 的一个新标签，不会动你已有的页面',
        };
      }
    }
    /* 记忆标签命中 → 相关度加分（PaRT 的「个性化」在这里，只是用标签而不是向量） */
    card.rel = tags.length
      ? Math.min(1, card.tags.filter((x) => tags.includes(String(x).toLowerCase())).length / 2)
      : 0;
    out.push(card);
  }
  return out;
}

const DEDUPE_MS = 7 * D;      // 同一个话题 7 天内说过就降权
const HARD_MUTE_MS = 3 * D;   // 说过两次、或用户明确拒绝过，3 天内不再提

/**
 * 话题池：负责「记着说过什么」，让裁判能算重复惩罚。
 * 关键约束：**无 IO、无定时器**，由调用方决定什么时候喂时间。
 */
export function createTopicPool(opts = {}) {
  const nowFn = typeof opts.now === 'function' ? opts.now : () => Date.now();
  /** id -> { lastAt, count, rejected } */
  const said = new Map();
  /** 外部注入的卡（记忆兴趣点等） */
  const extra = new Map();

  function put(card) {
    if (!card || !card.id) return null;
    extra.set(String(card.id), { ...card, ext: true });
    return card;
  }

  /** 裁判：分数越高越值得说。返回 0..1。 */
  function score(card, ctx = {}) {
    const now = nowFn();
    if (!card || (card.expiresAt && card.expiresAt < now)) return 0;
    const rec = said.get(String(card.id));
    if (rec) {
      if (rec.rejected && now - rec.lastAt < HARD_MUTE_MS) return 0;
      if (rec.count >= 2 && now - rec.lastAt < HARD_MUTE_MS) return 0;
      if (now - rec.lastAt < DEDUPE_MS) {
        /* 说过一次：砍半；越近期砍得越狠（线性衰减到 0.5） */
        const ageRatio = (now - rec.lastAt) / DEDUPE_MS;
        return Math.max(0, 0.5 * (0.4 + 0.6 * ageRatio));
      }
    }
    /* 基础分：动作卡略高（能真办事的那种更有价值），记忆命中再加分 */
    let s = card.action ? 0.62 : 0.5;
    /* 相关度两处都要算：buildDailyCandidates 写进 card.rel（供排序展示），
       score() 自己再按 ctx.tags 算一遍（供外部单卡打分时也准确）。 */
    const nowTags = Array.isArray(ctx.tags) ? ctx.tags.map((x) => String(x).toLowerCase()) : [];
    const ctxRel = nowTags.length && Array.isArray(card.tags)
      ? Math.min(1, card.tags.filter((x) => nowTags.includes(String(x).toLowerCase())).length / 2)
      : 0;
    s += Math.max(card.rel || 0, ctxRel) * 0.25;
    /* 刚出炉的卡比放了一天的卡更值得说 */
    const age = Math.max(0, now - (card.bornAt || now));
    const ttl = Math.max(1, (card.expiresAt || now) - (card.bornAt || now));
    s -= Math.min(0.25, (age / ttl) * 0.25);
    /* 打扰成本：用户刚说完话就被它抢话，最烦人 */
    const since = Number(ctx.msSinceUserSpoke);
    if (Number.isFinite(since)) {
      if (since < 60 * 1000) s -= 0.3;
      else if (since < 3 * 60 * 1000) s -= 0.15;
    }
    if (ctx.quiet) s -= 0.2;
    return Math.max(0, Math.min(1, s));
  }

  /** 取样：返回按分数排好的前 n 张（过滤掉过期的、太低的）。 */
  function pick(ctx = {}, n = 3, threshold = 0.3) {
    const when = new Date(nowFn());
    const all = buildDailyCandidates(when, ctx).concat([...extra.values()]);
    const scored = all
      .map((c) => ({ ...c, score: score(c, ctx) }))
      .filter((c) => c.score > threshold)
      .sort((a, b) => b.score - a.score);
    /* 同类只留一张：三条都在说「喝水」比不说还烦 */
    const seenCat = new Set();
    const out = [];
    for (const c of scored) {
      if (seenCat.has(c.cat)) continue;
      seenCat.add(c.cat);
      out.push(c);
      if (out.length >= n) break;
    }
    return out;
  }

  /** 记账：说了 / 被拒绝。拒绝要记下来，别拿同一张卡反复骚扰。 */
  function markSpoken(id, opts2 = {}) {
    const k = String(id || '');
    if (!k) return;
    const prev = said.get(k) || { lastAt: 0, count: 0, rejected: false };
    said.set(k, {
      lastAt: nowFn(),
      count: prev.count + 1,
      rejected: prev.rejected || !!opts2.rejected,
    });
  }

  function snapshot() {
    return {
      said: said.size,
      extra: extra.size,
      top: pick({}, 3).map((c) => ({ id: c.id, cat: c.cat, score: Math.round(c.score * 100) / 100 })),
    };
  }

  return { put, pick, score, markSpoken, snapshot };
}

/**
 * 时间驱动事件的内容替换：判定链一个字不改，只把「要说的那件事」换成素材池的卡。
 * 为什么放在这里而不是桥里：桥里的接线逻辑没法单测，放这儿能被 test/lifeTopics.test.mjs
 * 直接跑，也保证「动作只作提案、不许说成已经做了」这条纪律只有一份实现。
 *
 * @param base digitalLife.chain 的返回值（M4 + M5 的判定结果）
 * @param card 素材池选中的卡；为空则原样返回，退回占位文本而不是编内容
 */
export function topicChain(base, card) {
  if (!base || base.admitted !== true || !card) return base;
  /* 这里曾经把一句「你能做的（只是提案，用户点了才会执行…）：<label> —— <preview>」
     直接拼进 text（2026-11-15）。text 是喂给模型的**原始事实**，模型当然照着它说话，
     于是每一句主动开口都变成一次能力推销 —— 用户 2026-11-16 明确要求砍掉这个绑定。
     现在动作只以结构化字段（topicAction / topic.action）下行：
       · 票照签、一次性、逐项授权闸门一条不改；
       · 前端照旧能接住「好啊」并核票执行；
       · 唯一的变化是**模型不再被塞一句广告词**，要不要提这件事由它按语境决定。
     动作本身仍然是「提案，不是已完成」—— 这条纪律现在由执行端（票 + 闸门）守，
     而不是靠一句写在提示词里的话守，后者本来也守不住。 */
  const action = card.action
    ? {
      kind: card.action.kind, label: card.action.label, url: card.action.url,
      site: card.action.site, needs: card.action.needs, preview: card.action.preview,
    }
    : null;
  return Object.freeze({
    ...base,
    text: card.text,
    topicId: card.id,
    topicBasis: card.basis,
    topicAction: action,
    topic: Object.freeze({ id: card.id, cat: card.cat, basis: card.basis, action: action && Object.freeze(action) }),
  });
}

/** 模板里出现过的全部标签（去重）。桥用它去记忆文本里做一次零成本的相关度匹配。 */
export const ALL_TAGS = Object.freeze(
  [...new Set(TEMPLATES.flatMap((t) => t.tags))].sort((a, b) => b.length - a.length),
);

/**
 * 从一段自由文本里认出「素材池关心的标签」。
 * 用途：把记忆库里用户说过的话映射成卡的 tags，实现零模型的个性化加权。
 * 刻意只做子串命中 —— 这里多花一次模型调用去抽标签，比不说还亏。
 */
export function tagsFromText(text) {
  const blob = String(text || '').toLowerCase();
  if (!blob) return [];
  return ALL_TAGS.filter((t) => blob.includes(String(t).toLowerCase()));
}

/** 仅供测试与治理查证：模板只读快照。 */
export function listTemplates() {
  return TEMPLATES.map((t) => ({ id: t.id, cat: t.cat, basis: t.basis, text: t.text, act: t.act || null }));
}

export default { CATEGORY, BASIS, SITE, ALL_TAGS, tagsFromText, buildDailyCandidates,
  createTopicPool, listTemplates, topicChain };
