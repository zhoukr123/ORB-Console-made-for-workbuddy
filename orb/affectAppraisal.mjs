/* affectAppraisal.mjs — 对话内容 / 背景 → 白名单情绪事件（2026-11-13）
 *
 * 对标真实生命：说话内容、当下背景、关系里的其它事实都该影响心境。
 * 但「内容影响状态」最容易变成两个坑：让模型判情绪、或者让请求体塞任意 delta。
 * 这里两个都不做：
 *  ① 纯确定性规则表，零模型调用；原文只在服务端内存里扫一遍，用完即弃，
 *     账本里只留事件 id 与规则名，**不存原文、不存命中词、不存 PII**。
 *  ② 输出只能是 affectState.EVENT_IDS 白名单里的事件 id；未知一律丢掉（fail-closed）。
 *     九维增量仍全走 affectState 的 EFFECT 确定性表，这里一个数值都不产出。
 *  ③ 每轮最多 2 个事件，超长文本截断，防一句刷屏把状态打满。
 *
 * 不变量：状态仍是 simulated、不宣称真实意识；第一人称情绪叙事由表达层承担，
 * 有可核对的共同经历作基础时**允许自然说出**（用户已明确设定），
 * 禁的只是无依据地冒充共同经历 / 离线经历。
 */
import { createHash } from "node:crypto";
import { EVENT_IDS, MOOD_VALUES } from "./affectState.mjs";

const sha = (v) => createHash("sha256").update(String(v)).digest("hex").slice(0, 16);
const str = (v, max = 200) => typeof v === "string" ? v.slice(0, max) : "";
const freeze = (v) => Object.freeze(v);
const ALLOWED = new Set(EVENT_IDS);
export const MOOD_LABELS = freeze(MOOD_VALUES.slice());
export const MAX_EVENTS_PER_TURN = 2;
export const MAX_TEXT_CHARS = 500;
export const IDLE_MS = 30 * 60 * 1000;

/* 顺序即优先级：具体在前、寒暄在后。词表是模拟参数，不是心理学结论。 */
const PATTERNS = freeze([
  { id: "revocation", event: "user.revocation", words: ["撤销", "收回", "关掉权限", "取消授权", "别再", "revoke", "disable"] },
  { id: "interruption", event: "user.interruption", words: ["别说了", "停一下", "先别", "等一下", "打断一下", "stop", "wait", "hold on"] },
  { id: "praise", event: "user.praise", words: ["谢谢", "感谢", "太好了", "好棒", "真棒", "厉害", "喜欢你", "做得好", "thank", "thanks", "great", "nice job", "love you"] },
  { id: "task-fail", event: "task.fail", words: ["失败了", "没成功", "还是不行", "出错了", "报错", "崩了", "failed", "error", "broken"] },
  { id: "task-done", event: "task.done", words: ["搞定了", "完成了", "弄好了", "解决了", "done", "finished", "fixed"] },
  { id: "milestone", event: "task.milestone", words: ["第一次", "终于", "里程碑", "上线了", "发布", "milestone", "first time", "finally"] },
  { id: "greeting", event: "session.greet", words: ["你好", "嗨", "哈喽", "早上好", "晚上好", "在吗", "hello", "hi", "hey"] },
]);

/** 把一轮用户文本映射成白名单事件。返回值里没有任何原文 / 命中词。 */
export function appraiseText(raw) {
  const text = str(raw, MAX_TEXT_CHARS).toLowerCase();
  const hits = [];
  if (text) {
    for (const p of PATTERNS) {
      if (p.words.some((w) => text.includes(w))) hits.push({ rule: p.id, event: p.event });
      if (hits.length >= MAX_EVENTS_PER_TURN) break;
    }
  }
  const events = [...new Set(hits.map((h) => h.event))]
    .filter((e) => ALLOWED.has(e)).slice(0, MAX_EVENTS_PER_TURN);
  return freeze({
    ok: true, events,
    hits: freeze(hits.filter((h) => events.includes(h.event)).map((h) => freeze({ rule: h.rule, event: h.event }))),
    signals: freeze({ textChars: text.length, matched: events.length, capped: hits.length >= MAX_EVENTS_PER_TURN }),
    /* 只留一个不含原文的探针哈希，供影子账核对「这轮确实扫过文本」。 */
    probe: text ? sha(text.length + ":" + events.join(",")) : "",
    storedText: false, modelCalls: 0, writes: 0, outbound: 0,
  });
}

/**
 * 背景结构量 → 白名单事件。只吃确定性信号，不读画面内容 / 聊天原文。
 * awayMs：距上次交互；period：senseTime 的时段；taskOutcome：确定性任务结果。
 */
export function appraiseBackground(bg = {}) {
  const o = bg && typeof bg === "object" ? bg : {};
  const away = Number(o.awayMs) || 0;
  const out = [];
  if (str(o.period, 20) === "deep-night") out.push("time.deep-night");
  if (o.userJustReturned === true) out.push("user.return");
  else if (away >= IDLE_MS) out.push("user.idle-long");
  if (o.revoked === true) out.push("user.revocation");
  if (o.granted === true) out.push("user.grant");
  if (o.taskOutcome === "done") out.push("task.done");
  if (o.taskOutcome === "fail") out.push("task.fail");
  if (o.proactiveTaken === true) out.push("user.praise");
  const events = [...new Set(out)].filter((e) => ALLOWED.has(e)).slice(0, MAX_EVENTS_PER_TURN);
  return freeze({
    ok: true, events,
    signals: freeze({ period: str(o.period, 20), awayMs: away, derived: events.length }),
    storedText: false, modelCalls: 0, writes: 0, outbound: 0,
  });
}

/** 一轮里把文本与背景合成一次，仍受「最多 2 个事件」硬上限。 */
export function appraiseTurn(input = {}) {
  const o = input && typeof input === "object" ? input : {};
  const a = appraiseText(o.text);
  const b = appraiseBackground(o.background);
  const events = [...new Set([...a.events, ...b.events])]
    .filter((e) => ALLOWED.has(e)).slice(0, MAX_EVENTS_PER_TURN);
  return freeze({
    ok: true, events,
    fromText: a.events, fromBackground: b.events,
    hits: a.hits, signals: freeze({ text: a.signals, background: b.signals }),
    storedText: false, modelCalls: 0,
  });
}

export default { appraiseText, appraiseBackground, appraiseTurn, MOOD_LABELS, MAX_EVENTS_PER_TURN, IDLE_MS };
