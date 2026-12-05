/* 触达审计（2026-11-13）：一个功能算不算「空壳」，不看它代码写得多完整，
 * 看**用户碰不碰得到**。三层交叉核对：
 *
 *   1. 桥暴露的 HTTP 端点  ↔  面板 / 桌面侧实际发出的请求
 *      - 有端点没人请求 → HOLLOW（写了但用户摸不到）
 *      - 有请求没端点   → BROKEN（前端调了个不存在的地址）
 *   2. 主进程 ipcMain.handle  ↔  preload 暴露的 invoke 通道
 *      - 有 handler 没 preload → HOLLOW-IPC
 *      - 有 preload 没 handler → BROKEN-IPC
 *   3. 面板 DOM 里的按钮 id ↔ 被 addEventListener / getElementById 绑过
 *      - 有元素没绑定 → 可能只是展示，人工判断
 *
 * 只报，不改。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DESK = path.join(ORB, 'desktop');
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };

/* ---------------- 1. 端点 ↔ 前端请求 ---------------- */

const bridge = read(path.join(ORB, 'bridge.mjs'));
const endpoints = new Set();
{
  const re = /(?:url\.pathname|pathname)\s*===\s*["'](\/api\/[^"']+)["']/g;
  let m;
  while ((m = re.exec(bridge))) endpoints.add(m[1]);
  /* 前缀式路由（startsWith）也算端点 */
  const re2 = /(?:url\.pathname|pathname)\.startsWith\(\s*["'](\/api\/[^"']+)["']/g;
  while ((m = re2.exec(bridge))) endpoints.add(m[1] + '*');
  /* 2026-12-05 修复：WebSocket 端点（frameStream.mjs 的 /api/frame-stream）
     不在 bridge 的 HTTP 路由里，旧版会把桌面侧的连接误报成 BROKEN。
     orb 根模块里 `path = '/api/...'` / `url: '/api/...'` 的声明同样算真实端点。 */
  for (const f of fs.readdirSync(ORB).filter((x) => x.endsWith('.mjs'))) {
    const src = read(path.join(ORB, f));
    const re3 = /(?:path|url)\s*[:=]\s*["'](\/api\/[^"']+)["']/g;
    let m3;
    while ((m3 = re3.exec(src))) endpoints.add(m3[1]);
  }
}

const frontFiles = [];
(function walk(d) {
  let ents = [];
  try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); }
    else if (/\.(js|cjs|mjs|html)$/.test(e.name)) frontFiles.push(p);
  }
}(DESK));

  /* 面板有两种写法：api('/x')（内部拼 /api 前缀）和 api('/api/x')（写全路径）。
     2026-12-05 修复：旧版对两种写法都无脑加 '/api' 前缀，把 76 个真实调用
     误报成 '/api/api/...' 的 BROKEN。现在只在路径确实没带前缀时才补。 */
function extractApiPaths(src) {
  const out = new Set();
  const re1 = /["'`](\/api\/[A-Za-z0-9_\-./{}:$]*)/g;
  let m;
  while ((m = re1.exec(src))) out.add(m[1].replace(/\$\{[^}]*\}/g, '*'));
  const re2 = /\b(?:api|post|postStream|getJson)\s*\(\s*["'`](\/[A-Za-z0-9_\-./{}:$]*)["'`]/g;
  while ((m = re2.exec(src))) {
    const raw = m[1].replace(/\$\{[^}]*\}/g, '*');
    out.add(raw.startsWith('/api/') ? raw : '/api' + raw);
  }
  return out;
}

const frontSrc = frontFiles.map((f) => ({ f, src: read(f) }));

function consumersOf(apiPath) {
  const base = norm(apiPath.replace(/\*$/, ''));
  const hit = { ui: [], test: [], other: [] };
  const matches = (p) => {
    const b = norm(p.replace(/\*$/, ''));
    return b === base || b.startsWith(base + '/') || base.startsWith(b + '/');
  };
  for (const { f, src } of frontSrc) {
    for (const p of extractApiPaths(src)) {
      if (matches(p)) { hit.ui.push(path.relative(ORB, f)); break; }
    }
  }
  for (const dir of ['tools', 'test']) {
    const d = path.join(ORB, dir);
    let ents = [];
    try { ents = fs.readdirSync(d); } catch { continue; }
    for (const e of ents) {
      if (!/\.(mjs|cjs|js)$/.test(e)) continue;
      const src = read(path.join(d, e));
      for (const p of extractApiPaths(src)) {
        if (matches(p)) { hit.test.push(path.join('orb', dir, e)); break; }
      }
    }
  }
  for (const p of extractApiPaths(bridge)) if (matches(p)) hit.other.push('orb/bridge.mjs');
  return hit;
}

const requested = new Map();   // path -> [files]
for (const { f, src } of frontSrc) {
  const rel = path.relative(ORB, f);
  for (const p of extractApiPaths(src)) {
    if (!requested.has(p)) requested.set(p, []);
    if (!requested.get(p).includes(rel)) requested.get(p).push(rel);
  }
}

const norm = (p) => p.replace(/\/$/, '');
const epList = [...endpoints];
const reqList = [...requested.keys()];

const isCovered = (ep) => {
  const c = consumersOf(ep);
  return c.ui.length > 0;
};
const isKnownEndpoint = (rq) => {
  const rb = norm(rq.replace(/\*$/, ''));
  return epList.some((ep) => {
    const base = norm(ep.replace(/\*$/, ''));
    return rb === base || rb.startsWith(base + '/') || base.startsWith(rb + '/');
  });
};

const hollow = epList.filter((e) => !isCovered(e)).sort();
const broken = reqList.filter((r) => !isKnownEndpoint(r)).sort();

/* ---------------- 2. IPC ↔ preload ---------------- */

const mainJs = read(path.join(DESK, 'main.js'));
/* 2026-12-05 修复：桌面端不止一个 preload（pick / region / camstage / recbar
   各有自己的桥），只扫 preload.js 会把 11 个覆盖层通道误报成 HOLLOW-IPC。
   这里把所有 *preload*.js 都纳入，才是真实的「渲染侧能不能摸到」。 */
const preloadFiles = fs.readdirSync(DESK)
  .filter((f) => /(?:^|-)preload\.js$/i.test(f) || /^preload.*\.js$/i.test(f))
  .map((f) => path.join(DESK, f));
const preloadJs = preloadFiles.map(read).join('\n');
const handled = new Set();
{
  /* 两种注册方式都要算：直接 ipcMain.handle，以及 main.js 里的 safeHandle 包装。 */
  const re = /ipcMain\.handle\(\s*["']([^"']+)["']/g;
  let m; while ((m = re.exec(mainJs))) handled.add(m[1]);
  const re2 = /safeHandle\(\s*["']([^"']+)["']/g;
  while ((m = re2.exec(mainJs))) handled.add(m[1]);
  /* on 型通道：面板可能用 send + 回发，同样算「有处理方」 */
  const re3 = /ipcMain\.on\(\s*["']([^"']+)["']/g;
  while ((m = re3.exec(mainJs))) handled.add(m[1]);
}
const exposed = new Set();
{
  /* 2026-12-05 修复：setSubtitle 这类通道写成 `invoke(show ? "subtitle-show" : "subtitle-hide")`，
     旧版只认「第一个参数恰是字符串字面量」，会把它们误报成 HOLLOW-IPC。
     改为逐行找 invoke/send 调用，把这一行里的所有合法通道名都算暴露。 */
  for (const line of preloadJs.split(/\r?\n/)) {
    if (!/ipcRenderer\.(?:invoke|send)\s*\(/.test(line)) continue;
    const q = /["'`]([^"'`]+)["'`]/g;
    let m;
    while ((m = q.exec(line))) {
      if (/^[a-z][\w:-]*$/i.test(m[1])) exposed.add(m[1]);
    }
  }
}
const ipcHollow = [...handled].filter((c) => !exposed.has(c)).sort();
const ipcBroken = [...exposed].filter((c) => !handled.has(c)).sort();

/* ---------------- 3. 面板元素 ↔ 绑定 ---------------- */

const panelHtml = read(path.join(DESK, 'panel.html'));
/* 面板的交互逻辑大量写在 panel.html 的内联 <script> 里，只扫 .js 会把它们全误判成「没人绑定」。 */
const panelJsAll = frontSrc
  .filter((x) => /\.(js|html)$/.test(x.f))
  .map((x) => x.src)
  .join('\n');
const ids = new Set();
{
  const re = /\bid="([A-Za-z][\w-]*)"/g;
  let m; while ((m = re.exec(panelHtml))) ids.add(m[1]);
}
/* 绑定写法有四种：'#id' 选择器 / 'id' 字面量 / id="id" 之外的 data 引用 / querySelector('#id')。
   统一按「子串 'id' 或 "#id" 出现」判，避免把 $('#'+x) 这类拼串判死。 */
const unbound = [...ids].filter((id) => {
  const re = new RegExp('["\'`]#?' + id + '["\'`]');
  if (re.test(panelJsAll)) return false;
  /* 拼接式：'#' + 'memAdd' 或 `#${x}` 之类，用纯单词出现兜底 */
  return !new RegExp('(?<![\\w-])' + id + '(?![\\w-])').test(
    panelJsAll.replace(/id="[^"]*"/g, ''),
  );
}).sort();

const w = (s) => process.stdout.write(s + '\n');
w('端点 ' + epList.length + ' 个 / 前端引用的 API 路径 ' + reqList.length + ' 个');
w('IPC 通道 ' + handled.size + ' 个（handle+safeHandle+on）/ preload 暴露 ' + exposed.size
  + ' 个（' + preloadFiles.map((f) => path.basename(f)).join(', ') + '）');
w('面板 id ' + ids.size + ' 个');
w('');

/* 三档消费方：界面摸得到 / 只在回归里被请求 / 两句都不沾 */
const tiers = { ui: [], testOnly: [], nobody: [] };
for (const e of epList) {
  const c = consumersOf(e);
  if (c.ui.length) tiers.ui.push(e);
  else if (c.test.length) tiers.testOnly.push(e);
  else tiers.nobody.push(e);
}
w('=== 分档 ===');
w('  界面可达 ' + tiers.ui.length);
w('  仅测试可达（用户摸不到，但有回归价值） ' + tiers.testOnly.length);
w('  无人请求（真死端点） ' + tiers.nobody.length);
w('');
w('=== 无人请求的端点（桥在做，界面和测试都不调） ===');
for (const e of tiers.nobody) w('  ' + e);
w('');
w('=== 仅测试可达（不算死代码，但属于「诊断面」而非产品面） ===');
for (const e of tiers.testOnly) w('  ' + e);
w('');
w('=== BROKEN 前端请求（调了不存在的地址）' + broken.length + ' 个 ===');
for (const e of broken) w('  ' + e + '   ← ' + (requested.get(e) || []).join(', '));
w('');
w('=== HOLLOW-IPC（有 handler，preload 没暴露）' + ipcHollow.length + ' 个 ===');
for (const c of ipcHollow) w('  ' + c);
w('');
w('=== BROKEN-IPC（preload 暴露了，主进程没 handler）' + ipcBroken.length + ' 个 ===');
for (const c of ipcBroken) w('  ' + c);
w('');
w('=== 面板里没有任何 JS 引用到的 id（' + unbound.length + ' 个，多数是纯展示） ===');
w('  ' + unbound.join(' '));
