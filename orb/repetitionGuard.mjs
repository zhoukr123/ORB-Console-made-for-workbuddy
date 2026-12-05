/* 退化重复熔断（degenerate repetition circuit breaker）—— 纯函数模块，可单测。
 *
 * 为什么要这一层：
 *   2026-11-19 真机事故：伙伴聊海龟汤，模型回答从正常推理退化成
 *     “冬天”……“冻”……“老”…… / “冬天”……“冻”……“年轻”……
 *   反复刷屏到 2275 字（撞 max_tokens 才停），用户以为"无限死循环"手动终止。
 *   根因是模型自身的退化重复（ LLM 在长生成里的已知失效模式），不是代码死循环。
 *   但代码缺一道闸：任由重复 token 烧到上限、刷屏、浪费积分。
 *   前沿共识（2026）：给推理/生成设 wall-clock 与 token 硬上限之外，还要有
 *   "内容级"熔断 —— 检测到输出进入低信息重复态就提前脱离，而不是烧满预算。
 *
 * 检测什么：
 *   把文本按换行 / 中文省略号 / 分号切成"片段"，只看尾部窗口：
 *     ① 同一片段在尾部窗口里重复 ≥ N 次；或
 *     ② 尾部出现 A-B-A-B 交替（两个片段轮番出现 ≥ 若干轮）。
 *   两者都命中即判"退化重复"，返回 true + 命中证据（哪个片段、几次）。
 *
 * 防误伤（这是能不能挂主链的关键）：
 *   · 只认**短片段**（默认 ≤ 24 字）—— 排比句、歌词、正常长句不会被当片段。
 *   · 只统计尾部窗口（默认最后 16 段）—— 开头正常、结尾跑飞才截断；通篇正常不误伤。
 *   · 片段必须**高度一致**（去空白后完全相等，或归一化后相等）—— 语义相近但措辞不同不算。
 *   · 短文本（片段数 < 5）不判 —— 正常的一两句重复强调不动。
 *   · 纯数字/纯标点/单字片段不计 —— 避免 "1 2 3" 列表、"哈 哈 哈" 语气词被误伤。
 *
 * 硬边界：
 *   零副作用、零 IO、零模型调用、不联网。只返回判定证据，不改写任何文本；
 *   截不截断由调用方决定。这样本模块可独立单测、可复用在流式/非流式两条出口。
 */
const freeze = (v) => Object.freeze(v);

/** 默认阈值：保守优先，宁可漏判也不误伤正常回答。 */
export const DEFAULT_OPTS = freeze({
  minSegments: 6,        // 片段少于这个数不判（短回答里重复一两次是正常强调）
  window: 16,            // 只看尾部这么多个片段
  maxSegmentChars: 24,   // 超过这个长度的片段不参与判定（长排比不误伤）
  minSegmentChars: 2,    // 太短的片段（单字/空）不计
  repeatTimes: 4,        // 同一片段在窗口内出现 ≥ 这个次数 → 命中
  alternateRounds: 3,    // A-B-A-B 交替 ≥ 这个轮数 → 命中
});

/** 归一化：去首尾空白、折叠内部空白，让排版差异不影响相等判定。 */
function norm(s) {
  return String(s == null ? "" : s).replace(/\s+/g, "").trim();
}

/** 是不是"有信息量的短片段"：纯数字 / 纯标点 / 全单字重复 都不计。 */
function meaningful(seg, opts) {
  const s = norm(seg);
  if (s.length < opts.minSegmentChars || s.length > opts.maxSegmentChars) return false;
  if (/^[\d\s.,;:%+\-*/=<>]+$/.test(s)) return false;          // 纯数字/符号
  if (/^(.)\1+$/.test(s)) return false;                         // 纯叠字（哈bbb）
  return true;
}

/** 把文本切成片段：换行、中文/英文省略号、分号都当分隔符。 */
export function splitSegments(text) {
  return String(text == null ? "" : text)
    .split(/[\n\r;；]+|…+|(?:\.\.\.)+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/**
 * 检测尾部窗口是否进入退化重复。
 * 返回 { repeated, code, segment, count } 或 { repeated: false }。
 *   code: 'repeat'（同一片段刷屏）| 'alternate'（两片段交替刷屏）
 * 只做判定与取证，不改文本。
 */
export function detectRepetition(text, optsIn = {}) {
  const opts = Object.assign({}, DEFAULT_OPTS, optsIn || {});
  const all = splitSegments(text);
  if (all.length < opts.minSegments) return freeze({ repeated: false });

  const window = all.slice(-opts.window).map(norm).filter((s) => meaningful(s, opts));
  if (window.length < opts.minSegments) return freeze({ repeated: false });

  // ① 同一片段在窗口里出现多次
  const freq = new Map();
  for (const s of window) freq.set(s, (freq.get(s) || 0) + 1);
  let top = "", topN = 0;
  for (const [s, n] of freq) if (n > topN) { top = s; topN = n; }
  if (topN >= opts.repeatTimes) {
    return freeze({ repeated: true, code: "repeat", segment: top, count: topN });
  }

  // ② 两个片段交替出现：取出现最多的两个，从尾部往前数连续 A↔B 切换次数。
  const ranked = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2);
  if (ranked.length === 2) {
    const a = ranked[0][0], b = ranked[1][0];
    let switches = 0;
    for (let i = window.length - 1; i > 0; i--) {
      const cur = window[i], prev = window[i - 1];
      if ((cur === a && prev === b) || (cur === b && prev === a)) switches++;
      else if (cur === a || cur === b) break;   // 遇到 a/b 但没交替 → 停
      else break;                               // 混入其它片段 → 停
    }
    const roundCount = Math.floor(switches / 2);
    if (roundCount >= opts.alternateRounds) {
      return freeze({ repeated: true, code: "alternate", segment: a + " / " + b, count: roundCount });
    }
  }

  return freeze({ repeated: false });
}

/** 便捷判定：只要布尔。 */
export function isDegenerate(text, opts = {}) {
  return detectRepetition(text, opts).repeated === true;
}

export default { DEFAULT_OPTS, splitSegments, detectRepetition, isDegenerate };
