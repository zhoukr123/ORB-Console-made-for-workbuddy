#!/usr/bin/env node
/* 桌宠直渲冒烟：真起 Electron 窗口，用本地服务 + Cubism 运行库渲染角色包模型。
 * 抓的是「老版 PIXI + Cubism SDK 在 Electron 44 里到底能不能跑」这类只有真跑
 * 才知道的问题；node --test 和静态检查都覆盖不到 WebGL / canvas。
 *
 * 用法：node tools/pet-render-smoke.cjs
 * 输出 PET_RENDER_OK 表示模型真的渲染出了 canvas。
 */
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const DESK = path.join(ROOT, "orb", "desktop");
const IN_ELECTRON = !!process.versions.electron;

if (!IN_ELECTRON) {
  const candidates = [
    path.join(DESK, "node_modules", "electron", "dist", "electron.exe"),
    path.join(DESK, "node_modules", "electron", "dist", "electron"),
  ];
  const exe = candidates.find((p) => fs.existsSync(p));
  if (!exe) { console.log("PET_RENDER_FAIL: 找不到 electron"); process.exit(1); }
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const pass = process.argv.slice(2).filter((a) => a !== "--electron-child");
  const child = spawn(exe, [__filename, "--electron-child", ...pass], { env, cwd: DESK, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += String(d); });
  child.stderr.on("data", (d) => { out += String(d); });
  child.on("exit", (code) => {
    for (const l of out.trim().split("\n")) {
      if (/PET_PROBE=|ELECTRON_FATAL=|PET_RENDER_(FAIL|TIMEOUT)/.test(l)) console.log(l);
    }
    const pass = /PET_RENDER_OK/.test(out) && code === 0;
    console.log(pass ? "PET_RENDER_OK" : "PET_RENDER_FAIL");
    process.exit(pass ? 0 : 1);
  });
  return;
}

(async () => {
  const { app, BrowserWindow, ipcMain } = require("electron");
  app.disableHardwareAcceleration();
  await app.whenReady();
  /* 用独立 userData 避免和正在运行的控制台抢单实例锁；模型目录单独指向真实 .orbdata。 */
  const chars = path.join(DESK, ".orbdata", "characters");
  const { createLive2dServer } = await import("../live2dServer.mjs");
  /* 可通过 --child 后的参数指定包：node pet-render-smoke.cjs --electron-child hailunna-4-l2d:hailunna_4.model3.json
     默认测有动作的 xuefeng；另测无动作的 hailunna（走参数反馈路径）。 */
  const arg = process.argv.find((a) => a.includes(':') && a.includes('-l2d'));
  const packId = arg ? arg.split(':')[0] : "xuefeng-3-l2d";
  const modelFile = arg ? arg.split(':')[1] : "xuefeng_3.model3.json";
  const packDir = path.join(chars, packId);
  if (!fs.existsSync(path.join(packDir, modelFile))) {
    console.log("PET_RENDER_FAIL: 测试角色包不存在 " + packId + "/" + modelFile); process.exit(1);
  }

  const srv = createLive2dServer({
    pageDir: DESK,
    tokenOf: () => "smoke-token",
    packDirOf: (id) => (id === packId ? packDir : ""),
  });
  const st = await srv.listen();
  if (!st.ok) { console.log("PET_RENDER_FAIL: 服务起不来 " + st.error); process.exit(1); }

  ipcMain.handle("pet-config", async () => ({ ok: true, packId, name: "测试", base: "", model: modelFile }));
  ipcMain.handle("pet-ready", async () => {});
  ipcMain.handle("pet-status", async () => ({ ok: true, open: true, mini: false }));
  ipcMain.handle("pet-toggle", async () => ({ ok: true, mini: false }));
  ipcMain.handle("pet-close", async () => ({ ok: true }));
  ipcMain.on("pet-move", () => {});
  /* 交互事件桩：渲染层 on() 注册需要这些 channel 不报错（on 只是监听，不用 handle）。 */

  /* 全局窗口：铺满 workArea；页面内 canvas 仍是 280×360 的角色舞台。 */
  const wa = require("electron").screen.getPrimaryDisplay().workArea;
  const win = new BrowserWindow({
    x: wa.x, y: wa.y, width: wa.width, height: wa.height,
    show: true, frame: false, transparent: true, movable: false, resizable: false,
    webPreferences: {
      contextIsolation: true, nodeIntegration: false,
      preload: path.join(DESK, "preload.js"),
    },
  });
  await win.webContents.session.cookies.set({
    url: "http://127.0.0.1:" + st.port, name: "orb_pet", value: "smoke-token", httpOnly: true,
  });
  win.loadURL("http://127.0.0.1:" + st.port + "/pet.html?token=smoke-token");

  const timer = setTimeout(() => {
    console.log("PET_RENDER_FAIL: 超时");
    try { srv.close(); } catch {} setTimeout(() => app.exit(1), 200);
  }, 25000);

  win.webContents.on("did-fail-load", (e, code, desc, url) => {
    console.log("PET_PROBE=fail-load:" + code + " " + desc + " " + url);
  });
  win.webContents.on("console-message", (e) => {
    if (e.level === 3) console.log("PET_PROBE=console-error:" + e.message.slice(0, 300));
  });

  win.webContents.once("did-finish-load", () => {
    setTimeout(async () => {
      try {
        const r = await win.webContents.executeJavaScript(`(() => {
          const c = document.querySelector('#stage canvas');
          /* 2026-12-05：Live2D 档舞台早已改为「按窗口高度取 0.88、宽高比 0.64」
             （pet.html 的 live2dStageSize），旧的 280×360 断言是 Q 版尺寸，
             真机上把正常渲染误判成 PET_RENDER_FAIL。这里按页面同一公式算期望值。 */
          let eh = Math.round(Math.min(Math.max((window.innerHeight || 900) * 0.88, 360), 1180));
          let ew = Math.round(eh * 0.64);
          const wMax = Math.round((window.innerWidth || 700) * 0.92);
          if (ew > wMax) { ew = wMax; eh = Math.round(ew / 0.64); }
          /* canvas.width 是物理像素（PIXI resolution = min(DPR,2)），CSS 宽高才是逻辑像素。 */
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          return {
            ready: document.body.classList.contains('ready'),
            error: document.body.classList.contains('error'),
            hint: (document.getElementById('hintMsg')||{}).textContent || '',
            canvas: c ? { w: c.width, h: c.height, cssW: c.style.width, cssH: c.style.height } : null,
            expected: { w: Math.round(ew * dpr), h: Math.round(eh * dpr), cssW: ew, cssH: eh, dpr },
            hasPIXI: !!window.PIXI, hasCore: !!window.Live2DCubismCore,
          };
        })()`);
        console.log("PET_PROBE=" + JSON.stringify(r));
        clearTimeout(timer);
        /* 按 live2dStageSize 的动态期望值核对（±2px 无边框取整误差），
           同时要求没有 error 态；hint 文案只是最后一次进度提示，成功时不会清空。 */
        const ok = r.ready && !r.error && r.canvas && r.expected
          && Math.abs(r.canvas.w - r.expected.w) <= 2
          && Math.abs(r.canvas.h - r.expected.h) <= 2;
        if (ok) console.log("PET_RENDER_OK: canvas " + r.canvas.w + "x" + r.canvas.h
          + " (expected " + r.expected.w + "x" + r.expected.h + ")");
        try { srv.close(); } catch {}
        setTimeout(() => app.exit(ok ? 0 : 1), 200);
      } catch (e) {
        console.log("PET_PROBE=eval-error:" + String(e && e.message));
        clearTimeout(timer);
        try { srv.close(); } catch {}
        setTimeout(() => app.exit(1), 200);
      }
    }, 9000);
  });
})();
