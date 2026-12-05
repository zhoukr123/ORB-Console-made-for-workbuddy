/* 浏览器扩展主题跟随控制台的链路锁（2026-11-20）。
 * 链路：panel reportTheme → main theme-changed → 桥 /api/browser/theme →
 *       provider.theme() 广播 → 扩展 onNativeMessage 'theme' → popup 套 CSS。
 * 这些是静态接线断言：任何一层改断（端点改名 / 字段改错 / 忘记广播）都立刻红。 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createBrowserProvider } from "../browserProvider.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

test("provider.theme() 把主题作为无归属广播推入 drain（谁都能取）", async () => {
  const p = createBrowserProvider({});
  const snap = { name: "t1", vars: { "--accent": "#5b6ee8", "--bg": "#12162b" } };
  const r = p.theme(snap);
  assert.equal(r.ok, true);
  /* 没有任何 channel / instance 归属：drain 不传参也能拿到。 */
  const msgs = p.drain();
  const themeMsg = msgs.find((m) => m.type === "theme");
  assert.ok(themeMsg, "drain 应拿到 theme 广播");
  assert.equal(themeMsg.name, "t1");
  assert.equal(themeMsg.vars["--accent"], "#5b6ee8");
  assert.equal("channel_epoch" in themeMsg, false, "广播不能带 channel 归属");
});

test("provider.theme() 容错：非法输入不抛、不污染队列", () => {
  const p = createBrowserProvider({});
  assert.equal(p.theme(null).ok, false);
  assert.equal(p.theme("t1").ok, false);
  assert.equal(p.drain().filter((m) => m.type === "theme").length, 0);
  /* 缺 name 时回退 t2，vars 非对象时给空对象。 */
  p.theme({});
  const m = p.drain().find((x) => x.type === "theme");
  assert.equal(m.name, "t2");
  assert.deepEqual(m.vars, {});
});

test("桥：端点 + 白名单校验 + status 回带 + 握手补推齐全", () => {
  const bridge = read("bridge.mjs");
  assert.match(bridge, /pathname === "\/api\/browser\/theme" && req\.method === "POST"/, "主题上报端点存在");
  assert.match(bridge, /function acceptBrowserTheme/, "桥侧有主题校验函数");
  assert.match(bridge, /THEME_ALLOWED_IDS/, "主题名白名单存在");
  assert.ok(bridge.includes("url\\s*\\(") && bridge.includes("expression\\s*\\("), "拒绝 url()/expression() 注入");
  assert.match(bridge, /browserProvider\.theme\(/, "上报后广播给扩展");
  assert.match(bridge, /theme: browserThemeSnapshot\(\)/, "status 回带主题镜像");
  assert.match(bridge, /m\.type === "provider_hello"[\s\S]{0,120}browserProvider\.theme\(/, "握手补推主题");
});

test("主进程：换肤即上报桥（合并、静默失败、带 token）", () => {
  const main = read(path.join("desktop", "main.js"));
  assert.match(main, /ipcMain\.on\("theme-changed"[\s\S]{0,600}mirrorThemeToBridge\(\)/, "theme-changed 触发上报");
  assert.match(main, /function mirrorThemeToBridge/, "上报函数存在");
  assert.match(main, /\/api\/browser\/theme/, "上报到正确端点");
  assert.match(main, /bridgeTokenSync\(\)/, "带桥令牌");
  assert.match(main, /\}\)\.catch\(\(\) => \{\}\)/, "失败静默");
});

test("扩展：接收主题消息 + 缓存 + 进 status + popup 应用", () => {
  const bg = read(path.join("browser-extension", "background.js"));
  const popupJs = read(path.join("browser-extension", "popup.js"));
  const popupHtml = read(path.join("browser-extension", "popup.html"));

  assert.match(bg, /case 'theme'/, "收到桥的主题广播");
  assert.match(bg, /applyThemeMessage\(message\)/, "走统一的校验/落库函数");
  assert.match(bg, /chrome\.storage\.session\.set\(\{ orbTheme: state\.theme \}\)/, "持久化缓存");
  assert.match(bg, /theme: \{ name: state\.theme\.name/, "status 带主题给 popup");
  assert.match(bg, /chrome\.storage\.session\.get\(\{ orbTheme: null \}\)/, "启动时恢复缓存");

  assert.match(popupJs, /applyTheme\(s\.theme\)/, "render 应用主题");
  assert.match(popupJs, /setAttribute\('data-theme'/, "切换色板");
  assert.match(popupJs, /root\.style\.setProperty\(k, v\)/, "注入自选色令牌");

  for (const id of ["t1", "t2", "t3", "t4"]) {
    assert.ok(popupHtml.includes(`[data-theme="${id}"]`), `色板 ${id} 存在`);
  }
  assert.match(popupHtml, /--accent/, "强调色令牌存在");
});
