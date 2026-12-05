#!/usr/bin/env node
/* 精灵表桌宠冒烟：真起 Electron 窗口，走 /pack/orb-sprite/ 同源服务加载图集，
 * 验证帧表/舞台尺寸/15fps/并集掩膜命中/逐帧推进。抓的是「图集在 Electron 里
 * 到底能不能解码、帧表 URL 对不对」这类静态检查覆盖不到的问题。
 *
 * 用法：node tools/pet-sprite-smoke.cjs
 * 输出 PET_SPRITE_OK 表示精灵表真的渲染并推进了帧。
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
  if (!exe) { console.log("PET_SPRITE_FAIL: 找不到 electron"); process.exit(1); }
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const pass = process.argv.slice(2).filter((a) => a !== "--electron-child");
  const child = spawn(exe, [__filename, "--electron-child", ...pass], { env, cwd: DESK, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += String(d); });
  child.stderr.on("data", (d) => { out += String(d); });
  child.on("exit", (code) => {
    for (const l of out.trim().split("\n")) {
      if (/PET_PROBE=|ELECTRON_FATAL=|PET_SPRITE_(FAIL|TIMEOUT)/.test(l)) console.log(l);
    }
    const ok = /PET_SPRITE_OK/.test(out) && code === 0;
    console.log(ok ? "PET_SPRITE_OK" : "PET_SPRITE_FAIL");
    process.exit(ok ? 0 : 1);
  });
  return;
}

(async () => {
  const { app, BrowserWindow, ipcMain, screen } = require("electron");
  app.disableHardwareAcceleration();
  await app.whenReady();
  const spriteDir = path.join(DESK, "anim-alt");
  if (!fs.existsSync(path.join(spriteDir, "atlas", "atlas.json"))) {
    console.log("PET_SPRITE_FAIL: 图集不存在，先跑 node tools/webp-to-atlas.mjs"); process.exit(1);
  }
  const { createLive2dServer } = await import("../live2dServer.mjs");
  const srv = createLive2dServer({
    pageDir: DESK, tokenOf: () => "smoke-token",
    packDirOf: (id) => (id === "orb-sprite" ? spriteDir : ""),
  });
  const st = await srv.listen();
  if (!st.ok) { console.log("PET_SPRITE_FAIL: 服务起不来 " + st.error); process.exit(1); }

  const wa = screen.getPrimaryDisplay().workArea;
  const expectH = Math.round(wa.width / 3);
  ipcMain.handle("pet-config", async () => ({
    ok: true, packId: "orb-sprite", name: "精灵表动画", renderer: "sprite",
    stageH: expectH, atlas: "atlas/atlas.json", idle: "atlas/idle.png",
  }));
  ipcMain.handle("pet-ready", async () => {});
  ipcMain.handle("pet-status", async () => ({ ok: true, open: true, mini: false }));
  ipcMain.on("pet-move", () => {});

  const win = new BrowserWindow({
    x: wa.x, y: wa.y, width: wa.width, height: wa.height,
    show: true, frame: false, transparent: true, movable: false, resizable: false,
    /* 全屏透明窗没有焦点，Chromium 默认会把后台 timer 节流到 ~1s，
       220ms 内帧表只推进 1 帧会被误判成"逐帧播不动"。测试窗关掉后台节流。 */
    webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, preload: path.join(DESK, "preload.js") },
  });
  await win.webContents.session.cookies.set({
    url: "http://127.0.0.1:" + st.port, name: "orb_pet", value: "smoke-token", httpOnly: true,
  });
  win.loadURL("http://127.0.0.1:" + st.port + "/pet.html?smoke=1&token=smoke-token");

  const timer = setTimeout(() => {
    console.log("PET_SPRITE_TIMEOUT: 超时");
    try { srv.close(); } catch {} setTimeout(() => app.exit(1), 200);
  }, 30000);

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
          const s = window.__petSmoke ? window.__petSmoke.sprite() : null;
          return {
            ready: document.body.classList.contains('ready'),
            error: document.body.classList.contains('error'),
            hint: (document.getElementById('hintMsg')||{}).textContent || '',
            probe: s,
            bounds: window.__petSmoke ? window.__petSmoke.spriteBounds() : null,
            hitBody: (window.__petSmoke && s) ? window.__petSmoke.spriteHit(s.stageW / 2, s.stageH / 2) : false,
            hitOut: window.__petSmoke ? window.__petSmoke.spriteHit(-500, -500) : true,
          };
        })()`);
        console.log("PET_PROBE=" + JSON.stringify(r));
        /* 开启首演：不再靠抓播放中的瞬时帧，直接读页面记录的"实际播过哪张"。 */
        const boot = await win.webContents.executeJavaScript(`(() => {
          const sm = window.__petSmoke || {};
          return sm.boot ? sm.boot() : null;
        })()`);
        console.log("PET_PROBE=boot:" + JSON.stringify(boot));
        const p = r.probe || {};
        /* 先播动作，等 3 帧（约 200ms）再看 idx 是否推进，验证逐帧定时真的在跑。 */
        await win.webContents.executeJavaScript(`window.__petSmoke.spritePlay('greet')`);
        /* 无焦点透明窗的 timer 仍可能被 Chromium 节流，留足 6 帧的余量再断言。 */
        await new Promise(res => setTimeout(res, 450));
        const adv = await win.webContents.executeJavaScript(`window.__petSmoke.sprite().idx`);
        console.log("PET_PROBE=advance:" + adv);

        /* 真实触发链：和 Q 版共用 paramFeedback，语义别名 down→sleep 必须生效。 */
        await win.webContents.executeJavaScript(`window.__petSmoke.spriteFeedback('down')`);
        const fb = await win.webContents.executeJavaScript(`({
          kind: window.__petSmoke.sprite().kind,
          atlas: window.__petSmoke.spriteAtlasInfo(),
        })`);
        console.log("PET_PROBE=feedback:" + JSON.stringify(fb));

        clearTimeout(timer);
        const frameTotal = p.actions ? Object.values(p.actions).reduce((a, b) => a + b, 0) : 0;
        const ok = r.ready && !r.error && p.mode && p.stageH === expectH
          && frameTotal === 548 && p.frameMs === 67 && p.sheetCount === 12
          && p.mask && p.mask.w === 226 && p.mask.h === 320
          && !!r.bounds && r.hitBody === true && r.hitOut === false && adv >= 2
          && boot && boot.played === 'greet' && boot.motionAllowed === true
          && fb.kind === 'sleep' && fb.atlas && fb.atlas.idle === 'atlas/idle.png'
          && fb.atlas.align && fb.atlas.align.mode === 'person-anchor';
        if (ok) console.log("PET_SPRITE_OK: stageH=" + p.stageH + " frames=" + frameTotal + " fps=" + (1000 / p.frameMs).toFixed(2) + " advance=" + adv);
        try { srv.close(); } catch {}
        setTimeout(() => app.exit(ok ? 0 : 1), 200);
      } catch (e) {
        console.log("PET_PROBE=eval-error:" + String(e && e.message));
        clearTimeout(timer);
        try { srv.close(); } catch {}
        setTimeout(() => app.exit(1), 200);
      }
    }, 6000);
  });
})();
