/* dshAdapter.mjs — DeepSeek Harness 插件 → ORB 控制台的「转译适配层」
 *
 * 为什么是适配层而不是过滤层：ORB 的 pluginHost / installManifest 吃的是 WorkBuddy
 * 插件格式（plugin.json: skills + mcpServers + scripts），经统一 ingest 分派；
 * DSH 插件是另一套（engines.dsh、dsh 运行时原语、dsh plugin --profile web add 安装）。
 * 这里把能力交集（skill / MCP 连接器 / agent 编排）翻成 ORB 能识别的清单，其余（主题 /
 * UI 原语 / dsh 运行时专属）保留字段并「丢弃报告」，由 ORB 摄入层兜底成 descriptor。
 *
 * 安全底线（与 dsh-market 自身规则一致）：
 *  - 来源严格限定在精选注册表主机（npmjs / jsdelivr / github / awesome-dsh-plugin），
 *    任意其它主机一律拒绝，不让未审查包进 ORB。
 *  - 下载有大小上限 + 超时；解包防目录穿越。
 *  - 翻译后的清单仍经 installManifest + 真实 artifactGate，危险能力照常要 approvedBy。
 *  - 授权不落盘，但安装记录会落盘：伙伴态的授权集合纯内存、重启清零；
 *    DSH 安装成功且给了 persistDir 时，writePersistedDsh 会把清单写到
 *    orb-dsh-plugin.json，重启后由 readPersistedDsh 装回来。
 *    两者别混：装上了 ≠ 拿到了授权，能力仍须用户逐项显式下放。
 *
 * 解包用纯 Node（zlib + 手写的 tar 解析），不依赖外部 tar 命令，避免 PATH / 注入问题。
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import zlib from "node:zlib";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { installManifest } from "./pluginEcosystem.mjs";

const execFileAsync = promisify(execFile);

/* 允许的来源主机（精选注册表）。与 dsh-market「只收精选源、其余拒绝」对齐。 */
const ALLOWED_HOSTS = new Set([
  "registry.npmjs.org",
  "cdn.jsdelivr.net",
  "github.com",
  "raw.githubusercontent.com",
  "awesome-dsh-plugin.com",
  "dshmarket.com",
]);

const MAX_BYTES = 50 * 1024 * 1024; // 单包 50MB 上限

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ""; }
}
function assertAllowed(url) {
  const h = hostOf(url);
  if (!h || !ALLOWED_HOSTS.has(h)) throw new Error("source-host-not-allowed: " + h);
  return url;
}

/* 把 entry 里的来源线索解析成可下载 URL。纯函数，便于单测。 */
export function resolveDshSource(entry = {}) {
  const tarball = String(entry.tarball || entry.download || entry.dist_url || "");
  if (/^https?:\/\//.test(tarball)) return { kind: "url", url: assertAllowed(tarball) };

  const npm = String(entry.npm || entry.package || "");
  if (npm) {
    const pkg = npm.replace(/^npm:/, "");
    return { kind: "npm", spec: pkg, url: assertAllowed("https://registry.npmjs.org/" + pkg.replace("/", "%2f")) };
  }

  const url = String(entry.url || "");
  if (/^https?:\/\//.test(url)) return { kind: "url", url: assertAllowed(url) };

  const repo = String(entry.repo || entry.repository || entry.github || entry.homepage || "");
  const m = repo.match(/github\.com[/:]([^/]+)\/([^/#?]+?)(?:\.git)?$/i)
    || repo.match(/^([\w.-]+)\/([\w.-]+?)(?:\.git)?$/);
  if (m) {
    const owner = m[1];
    const r = m[2].replace(/\.git$/, "");
    const ref = String(entry.ref || entry.tag || "main");
    return { kind: "github", owner, repo: r, ref, url: assertAllowed(`https://github.com/${owner}/${r}/archive/refs/heads/${ref}.tar.gz`) };
  }
  return null;
}

/* 下载为 Buffer；npm registry URL 会先解析 tarball。可注入 fetchImpl（测试用）。 */
export async function downloadBuffer(url, { fetchImpl, timeoutMs = 20000, maxBytes = MAX_BYTES } = {}) {
  const doFetch = fetchImpl || (typeof fetch !== "undefined" ? fetch : null);
  if (!doFetch) throw new Error("no-fetch");

  let target = assertAllowed(url);
  // npm registry 清单 → 解析 dist.tarball
  if (/registry\.npmjs\.org/.test(target) && !/\.tgz$/.test(target)) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await doFetch(target, { signal: ctrl.signal });
      if (!r.ok) throw new Error("npm-registry-http-" + r.status);
      const j = await r.json();
      const tb = j && j.dist && j.dist.tarball;
      if (!tb) throw new Error("no-tarball-in-registry");
      target = assertAllowed(tb);
    } finally { clearTimeout(t); }
  }

  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await doFetch(target, { signal: ctrl.signal });
    if (!r.ok) throw new Error("http-" + r.status);
    const ab = await r.arrayBuffer();
    if (ab.byteLength > maxBytes) throw new Error("package-too-large");
    return Buffer.from(ab);
  } finally { clearTimeout(t); }
}

function readStr(buf, start, len) {
  let s = "";
  for (let i = 0; i < len; i++) {
    const c = buf[start + i];
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s;
}
function safeJoin(base, name) {
  const p = path.resolve(base, name);
  const b = path.resolve(base);
  if (p !== b && !p.startsWith(b + path.sep)) throw new Error("path-traversal: " + name);
  return p;
}

/* 纯 Node 解 gzip+tar；支持 GNU 长文件名 (@LongLink)，防目录穿越。 */
export function extractTarGz(buffer, destDir) {
  const data = zlib.gunzipSync(buffer);
  fs.mkdirSync(destDir, { recursive: true });
  let off = 0;
  let longName = null;
  while (off + 512 <= data.length) {
    const block = data.subarray(off, off + 512);
    if (block[0] === 0) break; // 零块 = 结束
    const name = readStr(block, 0, 100);
    const size = parseInt(readStr(block, 124, 12).trim() || "0", 8) || 0;
    const typeflag = String.fromCharCode(block[156]);
    off += 512;
    if (typeflag === "L") { // GNU 长文件名
      longName = data.subarray(off, off + size).toString("utf8").replace(/\0+$/, "");
      off += Math.ceil(size / 512) * 512;
      continue;
    }
    const entryName = longName || name;
    longName = null;
    if (!entryName) { off += Math.ceil(size / 512) * 512; continue; }
    if (typeflag === "5") { // 目录
      fs.mkdirSync(safeJoin(destDir, entryName), { recursive: true });
    } else if (typeflag === "0" || typeflag === "\0" || typeflag === "") { // 普通文件
      const content = data.subarray(off, off + size);
      const fp = safeJoin(destDir, entryName);
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      fs.writeFileSync(fp, content);
    }
    off += Math.ceil(size / 512) * 512;
  }
}

/* 在解包目录里找 DSH 插件清单（排除 node_modules）。 */
export function findDshManifest(root) {
  const cands = ["plugin.json", "dsh-plugin.json", "package.json", "manifest.json"];
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 6 || found.length >= 8) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name === "node_modules") continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (cands.includes(e.name)) found.push(p);
    }
  };
  walk(root, 0);
  for (const p of found) {
    try {
      const j = JSON.parse(fs.readFileSync(p, "utf8"));
      if (j && typeof j === "object") return { path: p, manifest: j };
    } catch {}
  }
  return null;
}

function readHeadFile(root, names, max = 8000) {
  for (const n of names) {
    const walk = (dir, depth) => {
      if (depth > 5) return null;
      let ents = [];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
      for (const e of ents) {
        if (e.name === "node_modules") continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { const r = walk(p, depth + 1); if (r) return r; }
        else if (e.name.toLowerCase() === n.toLowerCase()) {
          try { const s = fs.readFileSync(p, "utf8"); return s.length > max ? s.slice(0, max) : s; } catch { return null; }
        }
      }
      return null;
    };
    const r = walk(root, 0);
    if (r) return r;
  }
  return "";
}

/* 把 DSH 清单翻成 ORB 能识别的形状。纯函数，便于单测。
 * 返回 { manifest, skillMd, hasScripts, dropped[], summary }。 */
export function translateDshManifest(dshManifest = {}, opts = {}) {
  const dm = dshManifest && typeof dshManifest === "object" ? dshManifest : {};
  const dropped = [];
  const name = String(dm.name || dm.id || dm.title || "dsh-plugin");
  const manifest = {
    name,
    version: String(dm.version || ""),
    description: String(dm.description || dm.description_zh || dm.description_en || ""),
  };

  // MCP servers（DSH 可能藏在 mcp / mcpServers / servers）
  let mcp = dm.mcpServers || dm.mcp || dm.servers;
  if (mcp && typeof mcp === "object" && !Array.isArray(mcp)) {
    manifest.mcpServers = mcp;
  } else if (Array.isArray(mcp)) {
    const obj = {};
    for (const s of mcp) if (s && s.name) obj[s.name] = s;
    if (Object.keys(obj).length) manifest.mcpServers = obj;
  }
  /* 顶层 mcpServers 已由 pluginEcosystem.mcpServerNames 识别，不需要伪造一个空
   * extensions 对象 —— 旧写法与 adaptMcpConnector 探测的
   * extensions.*.policy.mcpServers 形状不一致，只会造成「看起来像 MCP 策略」的误判。
   * 若 DSH 清单自带 extensions，原样保留。 */

  // agent / team 编排：原样保留，ORB hasAgents 会识别
  if (Array.isArray(dm.agents) && dm.agents.length) manifest.agents = dm.agents;
  if (dm.expertType) manifest.expertType = dm.expertType;

  // skill 类：category 标 skill，让 ORB isSkill 命中
  const skillLike = Boolean(dm.category === "skill" || Array.isArray(dm.skills) || Array.isArray(dm.commands));
  if (skillLike) manifest.category = "skill";

  // DSH 专属 / UI 原语：保留字段不删（ORB 摄入层会兜底成 descriptor），但记入丢弃报告
  const dropKeys = ["themes", "theme", "ui", "panels", "widgets", "icons", "engines", "settings", "contributes", "activationEvents"];
  for (const k of Object.keys(dm)) {
    if (dropKeys.includes(k)) {
      dropped.push({ feature: k, reason: "DSH 专属/UI 原语，ORB 无对应运行时，已忽略（仅登记可解析部分）" });
    }
  }

  let skillMd = opts.skillMd || "";
  if (!skillMd && Array.isArray(dm.skills)) {
    skillMd = dm.skills.map((s) => `- ${s.name || ""}: ${s.description || s.instructions || ""}`).join("\n");
  }
  if (!skillMd) skillMd = manifest.description;

  return {
    manifest,
    skillMd,
    hasScripts: Boolean(opts.hasScripts),
    dropped,
    summary: `已映射为 ORB ${manifest.category || "未知"} 插件` + (manifest.mcpServers ? "（含 MCP 连接器）" : ""),
  };
}

/* ------------------------------------------------------------------ *
 * 持久化：把「翻译后的 ORB 清单」落盘，供桥重启后按台账装回。
 * 只写一份固定名的 JSON（不含可执行代码、不写任意路径）；重启读回时仍走
 * 同一个 installManifest + artifactGate，不新开一条摄入通道。
 * ------------------------------------------------------------------ */
export const DSH_STORE_FILE = "orb-dsh-plugin.json";

export function writePersistedDsh(dir, rec) {
  if (!dir || typeof dir !== "string") return { ok: false, error: "persist-dir-required" };
  if (!rec || !rec.manifest || typeof rec.manifest !== "object") return { ok: false, error: "manifest-required" };
  try {
    fs.mkdirSync(dir, { recursive: true });
    const p = path.join(dir, DSH_STORE_FILE);
    fs.writeFileSync(p, JSON.stringify({ version: 1, at: Date.now(), ...rec }, null, 2), "utf8");
    return { ok: true, dir, file: p };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

export function readPersistedDsh(dir) {
  if (!dir || typeof dir !== "string") return { ok: false, error: "persist-dir-required" };
  const base = path.resolve(dir);
  const p = path.join(base, DSH_STORE_FILE);
  try {
    const j = JSON.parse(fs.readFileSync(p, "utf8"));
    if (!j || j.version !== 1 || !j.manifest || typeof j.manifest !== "object") {
      return { ok: false, error: "bad-persisted-file" };
    }
    const name = String(j.manifest.name || j.name || "").trim();
    if (!name) return { ok: false, error: "persisted-name-required" };
    return {
      ok: true, name,
      manifest: j.manifest,
      skillMd: String(j.skillMd || ""),
      hasScripts: Boolean(j.hasScripts),
      sourceHash: String(j.sourceHash || ""),
      approvedBy: String(j.approvedBy || ""),
      marketplace: String(j.marketplace || "dsh-market"),
    };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

/* ------------------------------------------------------------------ *
 * DSH CLI 输出格式适配：本机装了 dsh CLI 时走「已安装插件本地目录」通道。
 *
 * 不假设某一种固定输出：各版本 / 各 profile 的 list 可能是 JSON 数组、包装
 * 对象，或表格文本。这里把已知形状都归一成 [{name, version, dir}]，认不出就
 * 返回空数组，由调用方静默降级回 HTTP 拉包（绝不猜一个假目录）。
 * ------------------------------------------------------------------ */
const CLI_NAME_KEYS = ["name", "id", "package", "plugin"];
const CLI_DIR_KEYS = ["dir", "path", "installLocation", "installPath", "location", "root"];

function cliRowFromObject(o) {
  if (!o || typeof o !== "object") return null;
  let name = "";
  for (const k of CLI_NAME_KEYS) { if (o[k]) { name = String(o[k]); break; } }
  if (!name) return null;
  let dir = "";
  for (const k of CLI_DIR_KEYS) { if (o[k] && typeof o[k] === "string") { dir = o[k]; break; } }
  return {
    name, version: String(o.version || o.ver || ""), dir,
    source: String(o.source || o.marketplace || "dsh-cli"),
  };
}

export function parseDshCliList(stdout) {
  const raw = String(stdout == null ? "" : stdout).trim();
  if (!raw) return [];
  /* ① JSON 数组 / 包装对象 */
  if (raw.startsWith("[") || raw.startsWith("{")) {
    let j = null;
    try { j = JSON.parse(raw); } catch { j = null; }
    if (j) {
      let arr = null;
      if (Array.isArray(j)) arr = j;
      else if (Array.isArray(j.plugins)) arr = j.plugins;
      else if (Array.isArray(j.items)) arr = j.items;
      else if (Array.isArray(j.data)) arr = j.data;
      else if (j.data && Array.isArray(j.data.plugins)) arr = j.data.plugins;
      else if (j.result && Array.isArray(j.result.plugins)) arr = j.result.plugins;
      if (arr) return arr.map(cliRowFromObject).filter(Boolean);
    }
  }
  /* ② 逐行文本：name[@version] [version] /path；表头与分隔线跳过。
        路径特征：含 / 或 \ 或以盘符开头。 */
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    const s = line.trim().replace(/^[-*✓•+]\s*/, "");
    if (!s || /^[-=]{3,}$/.test(s)) continue;
    const parts = s.split(/\t+|\s{2,}|\s+/).filter(Boolean);
    if (!parts.length || /^(name|plugin|package|名称)$/i.test(parts[0])) continue;
    const first = parts[0];
    const at = first.indexOf("@");
    const name = at > 0 ? first.slice(0, at) : first;
    let version = at > 0 ? first.slice(at + 1) : "";
    let dir = "";
    for (let i = parts.length - 1; i >= 1; i--) {
      const p = parts[i];
      if (p.includes("/") || p.includes("\\") || /^[a-zA-Z]:/.test(p)) { dir = p; break; }
    }
    if (!version) {
      for (let i = 1; i < parts.length; i++) {
        if (/^v?\d+\.\d+/.test(parts[i])) { version = parts[i]; break; }
      }
    }
    /* 只有「至少还能认出版本或路径」的行才算条目：单行乱码不该被当成插件。 */
    if (name && (dir || version || parts.length >= 2)) {
      out.push({ name, version, dir, source: "dsh-cli" });
    }
  }
  return out;
}

export const DSH_CLI_DEFAULT_CMD = ["dsh", "plugin", "--profile", "web", "list", "--json"];

function cliCommand(opts = {}) {
  const raw = opts.cmd || process.env.ORB_DSH_CLI_CMD || null;
  if (Array.isArray(raw) && raw.length) return { file: String(raw[0]), args: raw.slice(1).map(String) };
  if (typeof raw === "string" && raw.trim()) {
    const p = raw.trim().split(/\s+/);
    return { file: p[0], args: p.slice(1) };
  }
  return { file: DSH_CLI_DEFAULT_CMD[0], args: DSH_CLI_DEFAULT_CMD.slice(1) };
}

let cliProbeCache = null;
/** 探测 dsh CLI 并拿已安装插件列表。60s 内缓存，避免每次安装都 spawn。 */
export async function probeDshCli(opts = {}) {
  if (!opts.force && cliProbeCache && Date.now() - cliProbeCache.at < 60_000) return cliProbeCache.result;
  const cmd = cliCommand(opts);
  let result;
  try {
    const { stdout } = await execFileAsync(cmd.file, cmd.args, {
      timeout: Number(opts.timeoutMs) || 4000, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
    });
    const rows = parseDshCliList(stdout);
    result = rows.length
      ? { ok: true, rows, cmd, raw: String(stdout || "").slice(0, 4000) }
      : { ok: false, reason: "cli-empty-output", rows: [], cmd };
  } catch (e) {
    result = {
      ok: false, rows: [], cmd,
      reason: (e && e.code) === "ENOENT" ? "dsh-cli-not-installed" : String((e && e.message) || e),
    };
  }
  cliProbeCache = { at: Date.now(), result };
  return result;
}

/** 从 CLI 给出的本地已安装目录安装：读清单 → 转译 → 同一个 installManifest + 闸门。 */
export async function installFromDshLocalDir(pluginHost, dir, opts = {}) {
  const root = path.resolve(String(dir || ""));
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return { ok: false, error: "cli-dir-missing", dir: root };
  }
  const found = findDshManifest(root);
  if (!found) return { ok: false, error: "no-manifest", dir: root, name: opts.name };
  const skillMd = readHeadFile(root, ["SKILL.md", "skill.md", "README.md", "readme.md"]) || "";
  const hasScripts = fs.existsSync(path.join(root, "scripts"));
  const t = translateDshManifest(found.manifest, { skillMd, hasScripts });
  const sourceHash = "sha256:" + createHash("sha256")
    .update(JSON.stringify({ manifest: t.manifest, skillMd: t.skillMd })).digest("hex").slice(0, 32);
  const res = installManifest(
    pluginHost,
    { manifest: t.manifest, skillMd: t.skillMd, hasScripts: t.hasScripts },
    { sourceHash, epoch: opts.epoch, approvedBy: String(opts.approvedBy || "") },
  );
  const name = String(opts.name || t.manifest.name || "dsh-plugin");
  const marketplace = String(opts.marketplace || "dsh-market");
  let persisted = { ok: false, error: "no-persist-dir" };
  if (res.ok && opts.persistDir) {
    persisted = writePersistedDsh(opts.persistDir, {
      name, marketplace, sourceHash,
      manifest: t.manifest, skillMd: t.skillMd, hasScripts: t.hasScripts,
      approvedBy: String(opts.approvedBy || ""), dropped: t.dropped, summary: t.summary,
    });
  }
  return {
    ok: res.ok, ...res,
    dropped: t.dropped, summary: t.summary,
    name, marketplace, sourceHash, persisted, viaCli: true,
  };
}

/* 编排：优先 CLI 本地目录，失败降级 HTTP 拉包 → 解包 → 转译 → 同一个 installManifest。 */
export async function installDshPlugin(pluginHost, entry, opts = {}) {
  /* CLI 通道可用且按名字匹配到已安装插件时，直接读它的本地目录，不联网。
     探测失败 / 没匹配 / 显式 cli:false → 静默降级回 HTTP。 */
  if (opts.cli !== false) {
    const probe = opts.cliRows
      ? { ok: true, rows: opts.cliRows }
      : await probeDshCli({ force: Boolean(opts.cliForce) });
    if (probe.ok) {
      const want = String((entry && entry.name) || "").toLowerCase();
      const row = probe.rows.find((r) => String(r.name || "").toLowerCase() === want && r.dir)
        || probe.rows.find((r) => r.dir && want && String(r.name || "").toLowerCase().includes(want));
      if (row) {
        return await installFromDshLocalDir(pluginHost, row.dir, {
          ...opts, name: entry && entry.name, marketplace: entry && entry.marketplace,
        });
      }
    }
  }
  const src = resolveDshSource(entry);
  if (!src) return { ok: false, error: "no-source", name: entry && entry.name };
  let buf;
  try {
    buf = await downloadBuffer(src.url, { fetchImpl: opts.fetchImpl, timeoutMs: opts.timeoutMs });
  } catch (e) {
    return { ok: false, error: "download-failed", reason: String((e && e.message) || e), name: entry && entry.name };
  }
  const tmp = path.join(os.tmpdir(), "orb-dsh-" + (entry && entry.id || randomUUID()));
  fs.mkdirSync(tmp, { recursive: true });
  try {
    extractTarGz(buf, tmp);
    const found = findDshManifest(tmp);
    if (!found) return { ok: false, error: "no-manifest", name: entry && entry.name };
    const skillMd = readHeadFile(tmp, ["SKILL.md", "skill.md", "README.md", "readme.md"]) || "";
    const hasScripts = fs.existsSync(path.join(tmp, "scripts")) || fs.existsSync(path.join(findTopDir(tmp), "scripts"));
    const t = translateDshManifest(found.manifest, { skillMd, hasScripts });
    const sourceHash = "sha256:" + createHash("sha256").update(buf).digest("hex").slice(0, 32);
    const res = installManifest(
      pluginHost,
      { manifest: t.manifest, skillMd: t.skillMd, hasScripts: t.hasScripts },
      { sourceHash, epoch: opts.epoch, approvedBy: String(opts.approvedBy || "") },
    );
    const name = String((entry && entry.name) || t.manifest.name || "dsh-plugin");
    const marketplace = String((entry && entry.marketplace) || "dsh-market");
    /* 只在安装成功后落盘：装失败的包不该留下「重启又装回来」的残影。 */
    let persisted = { ok: false, error: "no-persist-dir" };
    if (res.ok && opts.persistDir) {
      persisted = writePersistedDsh(opts.persistDir, {
        name, marketplace, sourceHash,
        manifest: t.manifest, skillMd: t.skillMd, hasScripts: t.hasScripts,
        approvedBy: String(opts.approvedBy || ""),
        dropped: t.dropped, summary: t.summary,
      });
    }
    return {
      ok: res.ok,
      ...res,
      dropped: t.dropped,
      summary: t.summary,
      name, marketplace, sourceHash, persisted,
    };
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
}

function findTopDir(root) {
  try {
    const d = fs.readdirSync(root, { withFileTypes: true }).find((e) => e.isDirectory());
    return d ? path.join(root, d.name) : root;
  } catch { return root; }
}
