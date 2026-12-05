/* proactiveLookupPref.mjs —— 「主动开口是否可自决检索」开关（2026-11-23）。
 *
 * 背景（用户反馈）：主动开口说过「你想知道今天出了什么事呀？可惜我这边消息库没更新，
 * 什么大新闻都没捞着」——它把「没查」说成了「没捞着」，而实际上桥侧的检索入口
 * （liveLookupBlock / judgeLookupStage / 两阶段 agentLookupStage）全部被刻意挡在
 *  `!proactiveTurn` 分支里：主动开口这一轮既拿不到检索能力段（LOOKUP_CAPABILITY），
 * 也发不出 <<ORB_FETCH>>。这是设计如此，不是故障；但对「想知道今天出了什么事」
 * 这类话题卡（lookup-news）来说，开口内容与可用能力对不上，就成了能力错报。
 *
 * 本模块只做一件事：一个默认关闭、可持久化、可读回的布尔开关。
 *   · 关（默认）：主动开口与现状逐字一致 —— 只说手里已有的事，不查外界。
 *   · 开：主动开口这一轮也注入检索能力段、开放两阶段自决检索，
 *     让它对「今天出了什么事」这类问句能真的去查一次再据实说。
 *
 * 纪律：
 *   · 零网络 / 零模型 / 零定时器 —— 纯状态，可单测；
 *   · fail-closed：文件不存在 / 坏 / 字段缺失或非 true 一律判关，宁可少查不可乱查；
 *   · 只认 `enabled === true` 这一个键（布尔严格），别的键一律不读不写；
 *   · 原子写（tmp + rename），写失败内存态也回退，绝不存在「界面说开、实际没生效」。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.ORB_DATA_DIR || path.join(HERE, "..");
const DEFAULT_FILE = path.join(DATA_DIR, ".companion-proactive-lookup.json");

function str(v) { return typeof v === "string" ? v : (v == null ? "" : String(v)); }

/** 开关文件路径：允许 env 覆盖（测试隔离 / 多实例），默认落在 DATA_DIR。 */
export function fileOf(opts) {
  return str(opts && opts.file) || str(process.env.ORB_PROACTIVE_LOOKUP_FILE) || DEFAULT_FILE;
}

/**
 * 创建开关实例。
 * @param {{file?:string}} opts
 * @returns {{enabled:()=>boolean, set:(on:boolean)=>object, stats:()=>object}}
 */
export function createProactiveLookupPref(opts = {}) {
  const file = fileOf(opts);
  let loaded = false;
  let value = false;              // fail-closed：默认关
  let writeOk = false;
  let lastWriteAt = 0;

  function load() {
    if (loaded) return value;
    loaded = true;
    try {
      const j = JSON.parse(fs.readFileSync(file, "utf8"));
      /* 只认 enabled === true —— 字符串 "true" / 1 / 别的键一律按关处理。 */
      value = !!(j && j.enabled === true);
    } catch { value = false; }
    return value;
  }

  function set(on) {
    const next = on === true;
    const payload = { enabled: next, updatedAt: Date.now() };
    try {
      const text = JSON.stringify(payload, null, 2) + "\n";
      const tmp = file + ".tmp";
      try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch {}
      fs.writeFileSync(tmp, text, "utf8");
      fs.renameSync(tmp, file);
      value = next; loaded = true; writeOk = true; lastWriteAt = payload.updatedAt;
      return { ok: true, enabled: next, prefsWrite: true, file: path.basename(file) };
    } catch (e) {
      /* 写不进去就不生效：内存态保持原值，绝不出现「界面说开、实际没开」。 */
      writeOk = false;
      return { ok: false, enabled: load(), prefsWrite: false, error: String(e && e.message || e) };
    }
  }

  function stats() {
    return Object.freeze({
      enabled: load(),
      writeOk,
      lastWriteAt,
      file: path.basename(file),
    });
  }

  return Object.freeze({ enabled: load, set, stats });
}

export const proactiveLookupPref = createProactiveLookupPref();
