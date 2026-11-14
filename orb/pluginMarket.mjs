/* pluginMarket.mjs — WorkBuddy 插件市场的只读索引（离线、真实数据）
 *
 * 数据来源（本机磁盘，不联网、不猜）：
 *   %USERPROFILE%\.workbuddy\plugins\known_marketplaces.json     已知市场清单
 *   <installLocation>/.codebuddy-plugin/marketplace.json         每个市场收录的插件
 *
 * 本机常见 6 个市场、合计 600+ 条收录，且每条 source 指向的插件目录**就在本机**，
 * 所以「搜索市场」和「从市场安装」用的是同一份真实数据，不需要伪造条目。
 *
 * 设计纪律：
 *  - 只读：本模块不写任何文件，安装动作由桥侧调 pluginHost.register 完成。
 *  - 容错：某个市场清单缺失/损坏只跳过该市场并存一条 warning，不整体失败。
 *  - 有界：SKILL.md 只读前 4000 字，避免把大文件塞进注册表。
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

export const PLUGIN_ROOT = path.join(os.homedir(), ".workbuddy", "plugins");

const MARKET_CANDS = [
  ".codebuddy-plugin/marketplace.json",
  "marketplace.json",
  ".claude-plugin/marketplace.json",
];

/* DeepSeek Harness 插件市场：与 WorkBuddy 市场不同源、不同安装机制。
 * 它本身也是 DSH 的一个插件（dsh-market 等），运行时要靠 dsh CLI 拉取，本地没有 marketplace.json；
 * 这里只把它们作为“市场源”列出来（ecosystem:dsh，remote:true，count 0），
 * 让插件市场页同时覆盖 WorkBuddy 与 DSH 两个生态，不伪造收录条目。
 * 联网拉取逻辑由前端/DSH CLI 负责，本模块只读、不实装。 */
export const DSH_MARKETPLACES = [
  {
    name: "dsh-market",
    description: "DeepSeek Harness 官方精选市场（awesome-dsh-plugin，1550+ 插件）。安装：dsh plugin --profile web add dshmarket",
    type: "dsh",
    ecosystem: "dsh",
    remote: true,
    homepage: "https://github.com/dsh-market/dsh-market",
  },
  {
    name: "dsh-plugin-hub",
    description: "DSH 社区插件中心（dsh-plugin.org，20000+ 插件）",
    type: "dsh",
    ecosystem: "dsh",
    remote: true,
    homepage: "https://dsh-plugin.org",
  },
  {
    name: "deepseek-harness-market",
    description: "DeepSeek Harness Market（dshpluginhub.ai，4400+ 插件）",
    type: "dsh",
    ecosystem: "dsh",
    remote: true,
    homepage: "https://dshpluginhub.ai",
  },
];

/** 读取可选的 DSH 市场覆盖文件（与 known_marketplaces.json 同目录），覆盖/补充内置种子。
 *  用户可把自己搭好的 DSH 本地市场索引目录填进 installLocation，扫描时会并上真实收录。 */
function readDshKnown(root) {
  const p = path.join(root, "known_dsh_marketplaces.json");
  const j = readJson(p);
  if (j && typeof j === "object") return j;
  return null;
}
export const MANIFEST_CANDS = [
  "plugin.json",
  ".codebuddy-plugin/plugin.json",
  ".workbuddy-plugin/plugin.json",
  ".claude-plugin/plugin.json",
];

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch (e) { return null; }
}
function exists(p) {
  try { fs.accessSync(p); return true; } catch (e) { return false; }
}
function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch (e) { return false; }
}

/** id 必须 ^[a-z0-9][a-z0-9-]{0,31}$（与 pluginHost 同一规则，这里不 import 以免循环） */
export function safeId(raw) {
  const s = String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s.length > 32 ? s.slice(0, 32) : s;
}

function authorName(a) {
  if (!a) return "";
  if (typeof a === "string") return a;
  return String(a.name || a.url || "");
}

/** 把一条市场收录归一成界面/搜索能直接用的形状 */
function normalizeEntry(plugin, mkt) {
  const name = String(plugin.name || "").trim();
  if (!name) return null;

  /* source 可能是相对路径字符串，也可能是 {source:"github", repo:...} 这类远端描述。
     远端的我们装不了（要联网拉包），照样列出但标 hasSource:false —— 只读不装，不假装。 */
  let rel = "";
  let hasSource = false;
  if (typeof plugin.source === "string") {
    rel = plugin.source;
    hasSource = true;
  } else if (plugin.source && typeof plugin.source === "object") {
    rel = String(plugin.source.path || plugin.source.url || plugin.source.repo || "");
    hasSource = false;
  }
  const dir = rel ? path.resolve(mkt.dir, rel) : "";
  if (hasSource && dir && !isDir(dir)) hasSource = false;

  return {
    key: mkt.name + ":" + name,
    name,
    id: safeId(name),
    version: String(plugin.version || ""),
    description: String(plugin.description || plugin.description_zh || ""),
    descriptionEn: String(plugin.description_en || ""),
    category: String(plugin.category || ""),
    author: authorName(plugin.author),
    homepage: String(plugin.homepage || plugin.repository || ""),
    license: String(plugin.license || ""),
    marketplace: mkt.name,
    marketplaceDesc: mkt.description,
    dir: hasSource ? dir : "",
    hasSource,
  };
}

/**
 * 扫全部已知市场。
 * @param {{ root?: string }} [opts]
 * @returns {{ ok:boolean, root:string, marketplaces:Array, plugins:Array, warnings:string[], scannedAt:number }}
 */
export function scanMarket(opts = {}) {
  const root = opts.root || PLUGIN_ROOT;
  const warnings = [];
  const marketplaces = [];
  const plugins = [];

  const knownPath = path.join(root, "known_marketplaces.json");
  const known = readJson(knownPath);
  if (!known || typeof known !== "object") {
    return { ok: false, root, marketplaces: [], plugins: [], warnings: ["known_marketplaces.json 不可读"], scannedAt: Date.now() };
  }

  for (const [name, m] of Object.entries(known)) {
    if (!m || typeof m !== "object") continue;
    const dir = m.installLocation || path.join(root, "marketplaces", name);
    const mktFile = MARKET_CANDS.map((c) => path.join(dir, c)).find(exists);
    const meta = {
      name,
      description: String(m.description || ""),
      dir,
      type: String(m.type || ""),
      ecosystem: "wb",
      isBuiltIn: Boolean(m.isBuiltIn),
      lastUpdated: String(m.lastUpdated || ""),
      count: 0,
      ok: false,
    };
    marketplaces.push(meta);

    if (!mktFile) {
      warnings.push(`市场 ${name} 无 marketplace.json（已跳过）`);
      continue;
    }
    const j = readJson(mktFile);
    if (!j || !Array.isArray(j.plugins)) {
      warnings.push(`市场 ${name} 清单不可解析（已跳过）`);
      continue;
    }
    meta.ok = true;
    meta.description = String(j.description || meta.description || "");
    for (const p of j.plugins) {
      const e = normalizeEntry(p, meta);
      if (!e) continue;
      plugins.push(e);
      meta.count++;
    }
  }

  /* 覆盖 DSH 生态市场源（与 WorkBuddy 市场并列）。remote 市场本地无 marketplace.json，
     仍作为市场条目列出（count 0），不伪造收录；若用户填了本地 installLocation 则并上真实收录。 */
  const dshKnown = readDshKnown(root) || {};
  const dshSeed = Object.assign({}, ...DSH_MARKETPLACES.map((x) => ({ [x.name]: x })));
  const dshAll = Object.assign({}, dshSeed, dshKnown);   // 覆盖文件优先于内置种子
  for (const [name, m] of Object.entries(dshAll)) {
    if (!m || typeof m !== "object") continue;
    const dir = m.installLocation || "";
    const meta = {
      name,
      description: String(m.description || (DSH_MARKETPLACES.find((x) => x.name === name) || {}).description || ""),
      dir,
      type: "dsh",
      ecosystem: "dsh",
      isBuiltIn: false,
      remote: Boolean(m.remote) || !dir,
      lastUpdated: String(m.lastUpdated || ""),
      count: 0,
      ok: false,
    };
    marketplaces.push(meta);
    if (!dir) { warnings.push(`DSH 市场 ${name} 为远程源（无本地索引），仅列出、不计入收录`); continue; }
    const mktFile = MARKET_CANDS.map((c) => path.join(dir, c)).find(exists);
    if (!mktFile) { warnings.push(`DSH 市场 ${name} 无 marketplace.json（已跳过收录）`); continue; }
    const j = readJson(mktFile);
    if (!j || !Array.isArray(j.plugins)) { warnings.push(`DSH 市场 ${name} 清单不可解析（已跳过）`); continue; }
    meta.ok = true;
    meta.description = String(j.description || meta.description || "");
    for (const p of j.plugins) { const e = normalizeEntry(p, meta); if (!e) continue; plugins.push(e); meta.count++; }
  }

  return { ok: true, root, marketplaces, plugins, warnings, scannedAt: Date.now() };
}

/* ------------------------------------------------------------------ *
 * DeepSeek Harness 实时目录（联网拉取 awesome-dsh-plugin 公开索引）
 * 拉来的只是目录元数据（名字/数量/来源），让 DSH 市场列表变真实；
 * 真实安装由 dshAdapter.mjs 负责（拉包→转译→过现有闸门）。
 * 离线 / 超时 / 解析失败 → 优雅降级：返回 ok:false，调用方保持 count:0。
 * ------------------------------------------------------------------ */

const DSH_CATALOG_URLS = [
  "https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json",
  "https://awesome-dsh-plugin.com/index.json",
  "https://dshmarket.com/index.json",
];

function normalizeDshCatalogEntry(j) {
  if (!j || typeof j !== "object") return null;
  const name = String(j.name || j.id || j.title || "").trim();
  if (!name) return null;
  return {
    name,
    id: safeId(name),
    version: String(j.version || ""),
    description: String(j.description || j.description_zh || j.description_en || ""),
    category: String(j.category || ""),
    author: authorName(j.author),
    homepage: String(j.homepage || j.repository || j.url || ""),
    license: String(j.license || ""),
    marketplace: "dsh-market",
    marketplaceDesc: "DeepSeek Harness 官方精选市场（awesome-dsh-plugin，实时拉取）",
    dir: "",
    hasSource: false,
    ecosystem: "dsh",
    remote: true,
    liveCatalog: true,
    // 安装适配层用：来源解析线索（只收精选注册表来源，其余拒绝）
    repo: String(j.repository || j.repo || j.github || ""),
    npm: String(j.npm || j.package || ""),
    tarball: String(j.tarball || j.download || j.dist_url || ""),
    ref: String(j.ref || j.tag || ""),
  };
}

function normalizeDshCatalog(j) {
  let arr = null;
  if (Array.isArray(j)) arr = j;
  else if (j && Array.isArray(j.plugins)) arr = j.plugins;
  else if (j && Array.isArray(j.index)) arr = j.index;
  else if (j && Array.isArray(j.items)) arr = j.items;
  if (!arr) return [];
  const out = [];
  for (const p of arr) {
    const e = normalizeDshCatalogEntry(p);
    if (e) out.push(e);
  }
  return out;
}

/** 联网拉 DSH 目录；可注入 fetchImpl（测试用）。
 *  多个镜像**并行**尝试（Promise.any），最坏只等一次超时，不会叠加成 N×超时；全失败优雅降级。 */
export async function fetchDshCatalog({ fetchImpl, timeoutMs = 5000 } = {}) {
  const doFetch = fetchImpl || (typeof fetch !== "undefined" ? fetch : null);
  if (!doFetch) return { ok: false, error: "no-fetch", entries: [] };
  const attempts = DSH_CATALOG_URLS.map(async (url) => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await doFetch(url, { signal: ctrl.signal });
      if (!res || !res.ok) throw new Error("HTTP " + (res && res.status));
      const j = await res.json();
      const entries = normalizeDshCatalog(j);
      if (!entries.length) throw new Error("empty-or-unknown-shape");
      return { ok: true, url, entries, byMarket: { "dsh-market": entries.length } };
    } finally { clearTimeout(t); }
  });
  try {
    return await Promise.any(attempts);
  } catch (e) {
    const errs = Array.isArray(e && e.errors) ? e.errors.map((x) => String((x && x.message) || x)) : [];
    return { ok: false, error: errs.join("; ") || "all-failed", entries: [] };
  }
}

/** 把实时拉来的 DSH 目录合并进扫描结果：补真实数量，追加可搜索条目（hasSource:false，
 *  仍装不了，由 dshAdapter 负责安装）。返回同一 idx 对象（就地更新）。 */
export function mergeDshCatalog(idx, dsh) {
  if (!idx || !dsh || !dsh.ok || !Array.isArray(dsh.entries) || !dsh.entries.length) return idx;
  const seen = new Set((idx.plugins || []).map((p) => p.key));
  let added = 0;
  for (const e of dsh.entries) {
    if (seen.has(e.key)) continue;
    idx.plugins.push(e);
    seen.add(e.key);
    added++;
  }
  const target = (idx.marketplaces || []).find((m) => m.name === "dsh-market");
  if (target) {
    target.count = (target.count || 0) + added;
    target.ok = true;
    target.liveCatalog = true;
    target.remote = true;
    target.description = "DeepSeek Harness 官方精选市场（awesome-dsh-plugin，实时拉取 " + added + " 条）";
  } else {
    idx.marketplaces.push({
      name: "dsh-market", description: "DeepSeek Harness 实时目录", dir: "", type: "dsh",
      ecosystem: "dsh", isBuiltIn: false, remote: true, count: added, ok: true, liveCatalog: true,
    });
  }
  if (Array.isArray(idx.warnings)) {
    idx.warnings = idx.warnings.filter((w) => !/^DSH 市场 dsh-market 为远程源/.test(w));
  }
  return idx;
}

/* ------------------------------------------------------------------ *
 * 搜索：名字 > 分类 > 描述，命中越靠前越像用户想找的
 * ------------------------------------------------------------------ */

function scoreOf(e, q) {
  const n = e.name.toLowerCase();
  const d = e.description.toLowerCase();
  const c = e.category.toLowerCase();
  if (n === q) return 100;
  if (n.startsWith(q)) return 85;
  if (n.includes(q)) return 70;
  if (e.id.includes(q)) return 62;
  if (c.includes(q)) return 45;
  if (d.includes(q)) return 32;
  if (e.marketplace.toLowerCase().includes(q)) return 18;
  return 0;
}

/**
 * @param {Array} plugins scanMarket().plugins
 * @param {{ q?:string, marketplace?:string, limit?:number }} [opt]
 */
export function searchMarket(plugins, opt = {}) {
  const q = String(opt.q || "").trim().toLowerCase();
  const mkt = String(opt.marketplace || "");
  const limit = Math.max(1, Math.min(Number(opt.limit) || 60, 500));

  let pool = plugins;
  if (mkt) pool = pool.filter((e) => e.marketplace === mkt);

  if (!q) {
    /* 无关键词：先给能装在本机的（hasSource），再按名字排 */
    const sorted = pool.slice().sort((a, b) => {
      if (a.hasSource !== b.hasSource) return a.hasSource ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return { total: sorted.length, items: sorted.slice(0, limit) };
  }

  const hits = [];
  for (const e of pool) {
    const s = scoreOf(e, q);
    if (s > 0) hits.push({ e, s });
  }
  hits.sort((a, b) => (b.s - a.s) || a.e.name.localeCompare(b.e.name));
  return { total: hits.length, items: hits.slice(0, limit).map((h) => h.e) };
}

/* ------------------------------------------------------------------ *
 * 读取一个市场插件的源码目录 → 喂给 ingestPlugin 的材料
 * ------------------------------------------------------------------ */

export function readSource(dir) {
  if (!dir || !isDir(dir)) return { ok: false, error: "source-missing", dir: dir || "" };

  const manifestPath = MANIFEST_CANDS.map((c) => path.join(dir, c)).find(exists);
  const manifest = manifestPath ? readJson(manifestPath) : null;
  if (!manifestPath || !manifest) return { ok: false, error: "manifest-unreadable", dir };

  /* 市场插件常把 MCP 服务写在同目录的 mcp.json 里（顶层 mcpServers 只是路径）。
     这里就地解析成对象，适配器不必碰文件系统，也能拿到真实的服务名。 */
  if (manifest.mcpServers && typeof manifest.mcpServers === "string") {
    const inline = readJson(path.resolve(dir, manifest.mcpServers));
    if (inline && typeof inline === "object") {
      manifest.mcpServers = inline.mcpServers && typeof inline.mcpServers === "object" ? inline.mcpServers : inline;
    } else {
      delete manifest.mcpServers;
    }
  }

  /* SKILL.md：根目录优先，其次 skills/<name>/SKILL.md */
  let skillMd = "";
  const skillRoot = path.join(dir, "SKILL.md");
  if (exists(skillRoot)) {
    skillMd = readHead(skillRoot);
  } else {
    const skillsDir = path.join(dir, "skills");
    if (isDir(skillsDir)) {
      let names = [];
      try { names = fs.readdirSync(skillsDir); } catch (e) { names = []; }
      for (const n of names) {
        const f = path.join(skillsDir, n, "SKILL.md");
        if (exists(f)) { skillMd = readHead(f); break; }
      }
    }
  }

  let hasScripts = isDir(path.join(dir, "scripts"));
  if (!hasScripts && isDir(path.join(dir, "skills"))) {
    try {
      hasScripts = fs.readdirSync(path.join(dir, "skills")).some((n) => isDir(path.join(dir, "skills", n, "scripts")));
    } catch (e) { hasScripts = false; }
  }

  return { ok: true, dir, manifestPath, manifest, skillMd, hasScripts };
}

function readHead(p, max = 4000) {
  try {
    const s = fs.readFileSync(p, "utf8");
    return s.length > max ? s.slice(0, max) : s;
  } catch (e) {
    return "";
  }
}
