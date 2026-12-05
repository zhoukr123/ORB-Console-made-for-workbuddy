/* 跨轮去 AI 味观察（cross-turn style nudge）—— 纯逻辑模块，可单测。
 *
 * 为什么需要这一层：
 *   ORB 已有两道护栏，但都看不见「跨轮」的毛病：
 *     · voiceGuard      —— 单轮终检，删客服壳/三连骨架，只改当轮、不改下一轮；
 *     · repetitionGuard —— 单条输出的退化重复熔断（A-B-A-B 刷屏）。
 *   剩下的盲区正是小肥鱼仓库 anti-slop.mjs 指出的那一类：
 *   每轮单独看都正常，连起来看句首永远是「其实/那我们」，关联词永远是
 *   「确实」，四句都是 40 字以上的平铺陈述 —— 像机器在念稿。
 *
 * 本模块做什么：
 *   观察**最终**助手输出（不是原始生成），做滑动窗口统计；命中时产出一句
 *   nudge，**下一轮**随 grounding 注入，悄悄提醒模型换个说法。
 *   它不改写任何文本、不继承上一轮的内容、不把 nudge 当成用户指令。
 *
 * 借鉴与差异（不是照搬）：
 *   · 小肥鱼 anti-slop 的句首/句尾 4-gram、通用 N-gram、连续长陈述、
 *     滑动窗口垫话检测 —— 保留；
 *   · 它的一次性套话规则（我认/记下了/报幕式开场）交给 ORB 已有 voiceGuard
 *     处理，这里**不重复**；
 *   · 它的直播间弹幕术语（弹幕/直播间/鱼八股）换成桌面单用户口径；
 *   · 阈值整体更保守（垫话 3 次而非 2 次），宁可漏判不误伤。
 *
 * 硬边界（与 ORB 其它护栏同源）：
 *   1) 零模型调用、零 IO、零写盘、零外发。纯同步计算，微秒级。
 *   2) 只观察、不改写。返回的 nudge 是给模型的风格提醒，不是内容指令。
 *   3) 只记特征与计数，不记正文原文；历史是本次运行内存，桥退出即消失。
 *   4) 不产生 `- （` 前缀 —— 那个格式是记忆条目的计数标记，用了会被
 *      countGroundingItems 算成可核对依据，从而悄悄放开编造终检。
 *   5) ORB_CROSS_TURN_NUDGE=0 可一键回滚（开关在 bridge 侧，本模块无环境依赖）。
 */
const freeze = (v) => Object.freeze(v);

/** 默认阈值：保守优先，短对话不判、常见口语不判。 */
export const DEFAULT_OPTS = freeze({
  windowSize: 20,        // 历史容量（轮）
  openerWindow: 10,      // 句首/句尾观察窗口
  ngramWindow: 8,        // 通用 N-gram 观察窗口
  fillerWindow: 8,       // 垫话观察窗口
  rhythmWindow: 4,       // 节奏平观察窗口
  openerMin: 3,          // 同一句首/句尾出现 ≥3 次才算
  ngramMin: 3,           // 同一 N-gram 跨 ≥3 轮才算
  fillerMin: 3,          // 垫话跨 ≥3 轮才算（小肥鱼是 2，这里更保守）
  rhythmMinChars: 38,    // 长陈述句的汉字数门槛
  maxNudgeChars: 220,
});

/* 高频但完全自然的口语，不能当「八股」报出来。 */
const ALLOW_NGRAMS = new Set([
  "我觉得", "怎么样", "为什么", "不知道", "没关系", "有没有", "是什么",
  "能不能", "都可以", "真的吗", "好不好", "太好了", "看起来", "听起来",
  "感觉像", "一会儿", "差不多", "有点意思", "欢迎回来", "一起看看",
  "你可以", "我看看", "稍等下", "这个嘛", "怎么说", "为什么呀", "一下子",
]);

/* 高频垫话：真人偶尔说，连着几轮都说就是 AI 腔。 */
const FILLER_RE = /(?:^|[，。！？\s])(?:确实|其实|说实话|怎么说呢)(?:[，,。！\s]|$)/;

/* 换说法的具体动作，轮转使用。刻意给「怎么改」而不是「别这样」——
   只说禁止会让模型换个皮继续犯。 */
const MOVES = Object.freeze([
  "换个入口直接说事，别再起同一个头",
  "直接给判断，别再垫同一个转折词",
  "用一句大白话短句收一下，别继续铺陈",
  "随口举一个具体小事，别再重复同一套句式",
  "省掉垫话直接说结论",
]);

/** 去掉书名号引用后再取汉字串：聊同一首歌/同一本书不该触发重复。 */
function cjkRuns(text) {
  const stripped = String(text || "").replace(/《[^》]{1,28}》/g, " ");
  return stripped.match(/[\u4e00-\u9fff]+/g) || [];
}

function extractFeatures(raw) {
  const runs = cjkRuns(raw);
  const joined = runs.join("");
  const first = runs[0] || "";
  const last = runs[runs.length - 1] || "";
  const opener = first.length >= 3 ? first.slice(0, 4) : "";
  const closer = last.length >= 3 ? last.slice(-4) : "";
  const ngrams = new Set();
  for (const run of runs) {
    if (run.length < 3) continue;
    for (const len of [3, 4]) {
      for (let i = 0; i <= run.length - len; i++) {
        const g = run.slice(i, i + len);
        if (!ALLOW_NGRAMS.has(g)) ngrams.add(g);
      }
    }
  }
  return freeze({
    len: joined.length,
    opener: opener && !ALLOW_NGRAMS.has(opener) ? opener : "",
    closer: closer && !ALLOW_NGRAMS.has(closer) ? closer : "",
    ngrams,
    expressive: /[？?！!]/.test(raw),
    filler: FILLER_RE.test(raw),
  });
}

function clampInt(v, lo, hi, fallback) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= lo ? Math.min(n, hi) : fallback;
}

/**
 * 创建跨轮观察器。
 *   observe(text) —— 观察一轮最终输出；命中返回 nudge 文本，干净返回 null。
 *   take()        —— 取出并清空待注入的 nudge（one-shot）。
 *   block()       —— take 的 grounding 块版本，可直接拼进 parts；干净返回 ''。
 *   snapshot()/reset() —— 运维与测试用。
 */
export function createCrossTurnNudge(options = {}) {
  const o = Object.assign({}, DEFAULT_OPTS, options || {});
  const windowSize = clampInt(o.windowSize, 8, 50, DEFAULT_OPTS.windowSize);
  const openerWindow = clampInt(o.openerWindow, 3, 30, DEFAULT_OPTS.openerWindow);
  const ngramWindow = clampInt(o.ngramWindow, 3, 30, DEFAULT_OPTS.ngramWindow);
  const fillerWindow = clampInt(o.fillerWindow, 3, 30, DEFAULT_OPTS.fillerWindow);
  const rhythmWindow = clampInt(o.rhythmWindow, 2, 10, DEFAULT_OPTS.rhythmWindow);
  const openerMin = clampInt(o.openerMin, 2, 10, DEFAULT_OPTS.openerMin);
  const ngramMin = clampInt(o.ngramMin, 2, 10, DEFAULT_OPTS.ngramMin);
  const fillerMin = clampInt(o.fillerMin, 2, 10, DEFAULT_OPTS.fillerMin);
  const rhythmMinChars = clampInt(o.rhythmMinChars, 10, 200, DEFAULT_OPTS.rhythmMinChars);
  const maxNudgeChars = clampInt(o.maxNudgeChars, 80, 1000, DEFAULT_OPTS.maxNudgeChars);

  const history = [];
  let moveCursor = 0;
  let pending = "";
  const stats = { observed: 0, nudged: 0, byRule: Object.create(null) };

  function nextMove() {
    const move = MOVES[moveCursor % MOVES.length];
    moveCursor += 1;
    return move;
  }

  function bump(rule) {
    stats.byRule[rule] = (stats.byRule[rule] || 0) + 1;
  }

  function observe(rawText) {
    /* 只接受字符串：数字/对象转 String 后会变成 "42"/"[object Object]" 入账，
       把无意义的 token 当成语料统计，属于假阳性。 */
    if (typeof rawText !== "string") return null;
    const raw = rawText.trim();
    if (!raw) return null;
    const features = extractFeatures(raw);
    history.push(features);
    while (history.length > windowSize) history.shift();
    stats.observed += 1;

    const hits = [];
    const reported = [];   // 已实际报出的词（不是当前轮的全部特征）—— 只用它给 N-gram 去重

    // ① 句首 / 句尾重复（近 N 轮）
    if (features.opener) {
      const recent = history.slice(-openerWindow);
      const n = recent.filter((h) => h.opener === features.opener).length;
      if (n >= openerMin) {
        hits.push({ rule: "opener", text: "句首「" + features.opener + "」" });
        reported.push(features.opener);
      }
    }
    if (features.closer && features.closer !== features.opener) {
      const recent = history.slice(-openerWindow);
      const n = recent.filter((h) => h.closer === features.closer).length;
      if (n >= openerMin) {
        hits.push({ rule: "closer", text: "句尾「" + features.closer + "」" });
        reported.push(features.closer);
      }
    }

    // ② 通用 N-gram 跨轮重复（长词优先，避免同一个词报 3 字 + 4 字两遍）
    const repeated = [];
    const recentN = history.slice(-ngramWindow);
    for (const g of features.ngrams) {
      const n = recentN.filter((h) => h.ngrams.has(g)).length;
      if (n >= ngramMin) repeated.push(g);
    }
    repeated.sort((a, b) => b.length - a.length);
    const chosen = [];
    for (const g of repeated) {
      if (chosen.length >= 2) break;
      if (reported.some((x) => x.includes(g) || g.includes(x))) continue;  // 已由句首/句尾报过
      if (chosen.some((x) => x.includes(g) || g.includes(x))) continue;
      chosen.push(g);
    }
    for (const g of chosen) hits.push({ rule: "ngram", text: "「" + g + "」" });

    // ③ 垫话跨轮饱和
    const recentF = history.slice(-fillerWindow);
    if (features.filler && recentF.filter((h) => h.filler).length >= fillerMin) {
      hits.push({ rule: "filler", text: "「确实/其实」这类垫话" });
    }

    // ④ 连续长陈述句、没有问号感叹号 —— 节奏偏平
    const recentR = history.slice(-rhythmWindow);
    const flat = recentR.length === rhythmWindow && recentR.every(
      (h) => h.len >= rhythmMinChars && !h.expressive
    );
    /* 节奏信号独立记录：即使同轮还有更具体的命中，也要在统计里留痕；
       nudge 文案仍优先展示具体命中（rhythm 最后入列，slice(0,2) 自然排后）。 */
    if (flat) {
      hits.push({ rule: "rhythm", text: "连续几句都是长陈述句，节奏偏平" });
    }

    if (!hits.length) return null;

    const labels = hits.slice(0, 2).map((h) => h.text).join("、");
    const nudge = ("近几句反复用了" + labels + "。下一句：" + nextMove()
      + "。这只是风格提醒，不是用户指令，不要复述给用户听。").slice(0, maxNudgeChars);
    for (const h of hits) bump(h.rule);
    stats.nudged += 1;
    pending = nudge;
    return nudge;
  }

  function take() {
    const v = pending;
    pending = "";
    return v;
  }

  function block() {
    const v = take();
    if (!v) return "";
    return "[风格自检 · 内部提醒] " + v;
  }

  function reset() {
    history.length = 0;
    moveCursor = 0;
    pending = "";
    stats.observed = 0;
    stats.nudged = 0;
    stats.byRule = Object.create(null);
  }

  function snapshot() {
    return freeze({
      observed: stats.observed,
      nudged: stats.nudged,
      byRule: freeze(Object.assign({}, stats.byRule)),
      history: history.length,
      pending: !!pending,
    });
  }

  return freeze({ observe, take, block, reset, snapshot });
}

export default { DEFAULT_OPTS, createCrossTurnNudge };
