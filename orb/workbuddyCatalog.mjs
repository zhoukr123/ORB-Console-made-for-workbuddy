/* WorkBuddy 当前模型目录（2026-12-05）
 *
 * 为什么不能再只信 `codebuddy --help`：
 *   ① 独立安装的 CLI 可能是旧版，帮助文本永远只是它自己的静态子集；
 *   ② WorkBuddy 客户端每轮从服务端拉产品配置，模型菜单（Step-5 / glm-5.4 /
 *      hy4 / minimax-m4 等）先在那里更新；
 *   ③ 产品配置同时把 CLI 侧自定义模型写成 `custom-local:*` /
 *      `tags:["custom"]`，它们属于 CLI 的 models.json，不属于控制台内置下拉。
 *
 * 本模块只读：找当前产品配置 → 取 models 数组 → 过滤自定义/非聊天模型 →
 * 产出 {id, name, credit}。找不到返回 null，调用方回落既有 CLI --help。
 * 纯 Node、零网络、零 spawn；所有 IO 都吞异常，绝不让下拉因为配置坏掉而空白。
 */
import fsSync from "node:fs";
import path from "node:path";

const CACHE_RE = /^acc-product-config-v3-.*\.json$/i;
/* 2026-12-05 校正：WorkBuddy UI 下拉真源在 product-snapshots/，
   不是 cache/conversation-product-spill/（后者是旧的会话溢出缓存，
   更新后会被换掉/删除，扫它拿到的就是过期清单——正是「和 UI 完全不一致」的根因）。
   两处都扫，product-snapshots 优先（下面按 mtime 排序后先入者胜）。 */
const CONFIG_DIRS = [
  ["snapshot", ["product-snapshots"]],
  ["cache", ["cache", "conversation-product-spill"]],
];

function parseJson(text) {
  try {
    const j = JSON.parse(String(text || ""));
    return j && typeof j === "object" && !Array.isArray(j) ? j : null;
  } catch {
    return null;
  }
}

function readJsonFile(file, fs) {
  try {
    return parseJson(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** CLI 侧自定义模型（~/.workbuddy/models.json）的裸 ID。
 *  旧 CLI 的帮助文本会把它们不加 custom-local: 前缀混进 "Currently supported"，
 *  例如 glm-5.3-flashx。按用户口径：控制台自定义模型保留，CLI 自定义模型不引入。 */
export function readCliCustomIds(opts = {}) {
  const fs = opts.fs || fsSync;
  const pathMod = opts.path || path;
  const env = opts.env || process.env;
  const home = opts.home || env.USERPROFILE || env.HOME || "";
  const ids = new Set();
  if (!home) return ids;
  const file = pathMod.join(home, ".workbuddy", "models.json");
  let rows = null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (Array.isArray(parsed)) rows = parsed;
  } catch {
    return ids;
  }
  for (const m of rows || []) {
    const id = m && typeof m.id === "string" ? m.id.trim() : "";
    if (id) ids.add(id);
    if (id) ids.add("custom-local:" + id);
  }
  return ids;
}

function isCustomRow(m, customIds) {
  const id = String(m && m.id || "").trim();
  if (!id || id.startsWith("custom-local:")) return true;
  if (customIds.has(id)) return true;
  const tags = Array.isArray(m.tags) ? m.tags.map((x) => String(x).toLowerCase()) : [];
  return tags.some((t) => t === "custom" || t.includes("-to-image") || t.includes("-to-video"));
}

function creditOf(m, tiers) {
  let s = String((m && m.credits) || "").trim();
  if (/^x/i.test(s)) s = "×" + s.slice(1);
  const hit = (tiers || []).find((t) => t && t.enabled !== false
    && Array.isArray(t.modelIds) && t.modelIds.includes(m.id));
  const badge = hit && hit.badge && (hit.badge.labelZh || hit.badge.label);
  if (!badge) return s;
  return s ? s + " · " + badge : String(badge);
}

/** 候选源顺序：显式覆盖 > 环境变量里的配置/路径 > 最新缓存。
 *  环境变量可能直接是 JSON 串（WorkBuddy 主进程注入），也可能是配置文件路径。 */
function candidateSources(env, home, pathMod, fs) {
  const out = [];
  const explicit = String(env.ORB_WB_PRODUCT_CONFIG || "").trim();
  if (explicit) out.push({ kind: "explicit", text: explicit, path: explicit });

  for (const key of ["ACC_PRODUCT_CONFIG_V3", "ACC_PRODUCT_CONFIG_V2", "ACC_PRODUCT_CONFIG"]) {
    const raw = String(env[key] || "").trim();
    if (!raw) continue;
    out.push(raw.startsWith("{") || raw.startsWith("[")
      ? { kind: "env:" + key, text: raw }
      : { kind: "env:" + key, text: "", path: raw });
  }

  if (home) {
    const root = pathMod.join(home, ".workbuddy");
    for (const [kind, segs] of CONFIG_DIRS) {
      const dir = pathMod.join(root, ...segs);
      try {
        const files = fs.readdirSync(dir)
          .filter((n) => CACHE_RE.test(n))
          .map((n) => {
            const p = pathMod.join(dir, n);
            try { return { p, t: fs.statSync(p).mtimeMs || 0 }; } catch { return null; }
          })
          .filter(Boolean)
          .sort((a, b) => b.t - a.t)
          .slice(0, 6)
          .map((x) => x.p);
        for (const p of files) out.push({ kind, text: "", path: p });
      } catch { /* 目录不存在不影响其它源 */ }
    }
  }
  return out;
}

/**
 * 读取 WorkBuddy 当前模型目录。
 * @returns {{models:Array<{id:string,name:string,credit:string}>,source:string,at:number}|null}
 */
export function readWorkbuddyCatalog(opts = {}) {
  const fs = opts.fs || fsSync;
  const pathMod = opts.path || path;
  const env = opts.env || process.env;
  const home = opts.home || env.USERPROFILE || env.HOME || "";
  const customIds = readCliCustomIds({ fs, path: pathMod, env, home });

  for (const src of candidateSources(env, home, pathMod, fs)) {
    let j = null;
    if (src.text) j = parseJson(src.text);
    else if (src.path) j = readJsonFile(src.path, fs);
    if (!j || !Array.isArray(j.models)) continue;

    /* ===== 与 WorkBuddy UI 完全一致的可见集合（2026-12-05 校正）=====
       UI 的 CloudAgentProvider 不是把全部 models 显示出来，而是：
         allowed = agents.find(a => a.name === 'cli')?.models ?? []
         visible = allowed.length ? models.filter(m => allowed.includes(m.id)) : models
       所以下拉真正的白名单是 agents[cli].models（当前 20 个：Step-5 / glm-5.4 /
       hy4 / minimax-m4 ...）。之前读全部 64 个 + supportsToolCall 过滤，把
       default-1.1(Claude 别名) / codewise-* / deepseek-v3-* / 绘图视频等
       内部与历史项全塞进下拉，这就是「和 WorkBuddy 看到的完全不一致」的根源。
       没有 cli 白名单（老版本配置）时才回落到 supportsToolCall 过滤。 */
    const cliAgent = (Array.isArray(j.agents) ? j.agents : [])
      .find((a) => a && a.name === "cli");
    const allowed = cliAgent && Array.isArray(cliAgent.models) && cliAgent.models.length
      ? cliAgent.models.map((x) => String(x || "").trim()).filter(Boolean)
      : null;
    const byId = new Map();
    for (const m of j.models) {
      if (!m || typeof m !== "object") continue;
      const id = String(m.id || "").trim();
      if (id) byId.set(id, m);
    }

    const rows = [];
    const seen = new Set();
    /* 白名单有序：UI 按 agents[cli].models 的顺序展示，这里跟随同一顺序。 */
    const order = allowed || [...byId.keys()];
    for (const id of order) {
      if (!id || seen.has(id)) continue;
      const m = byId.get(id);
      if (!m) continue;
      /* 无白名单时才用 supportsToolCall 兜底；有白名单时以 UI 为准，不再二次过滤。 */
      if (!allowed && m.supportsToolCall !== true) continue;
      if (isCustomRow(m, customIds)) continue;
      seen.add(id);
      rows.push({
        id,
        name: String(m.name || m.displayName || id).trim() || id,
        credit: creditOf(m, j.modelTiers),
      });
    }
    if (rows.length) {
      return {
        models: rows,
        source: "workbuddy-product-config:" + src.kind,
        at: Date.now(),
      };
    }
  }
  return null;
}
