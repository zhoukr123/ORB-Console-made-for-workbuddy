#!/usr/bin/env node
/* 桌宠截图探针：复用 pet-render-smoke 的可用 Electron 启动结构。
 * 用法：node tools/pet-shot.cjs <out.png> [packId:model3.json] [--nopatch]
 * 输出 JSON 结果写到 out.png 同名的 .json。
 */
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const DESK = path.join(ROOT, "orb", "desktop");
const IN_ELECTRON = !!process.versions.electron;
const OUT = process.argv.find((a) => /\.png$/i.test(a)) || path.join(ROOT, "orb", "tools", "pet-shot.png");
const LOG = OUT.replace(/\.png$/i, ".json");
const ARG_PACK = process.argv.find((a) => /^[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+\.json$/i.test(a));
const NOPATCH = process.argv.includes("--nopatch");
const PACK = ARG_PACK || "orb-l2d-v11-linked:orb_model.model3.json";
const packId = PACK.split(":")[0];
const modelFile = PACK.split(":")[1] || "orb_model.model3.json";

if (!IN_ELECTRON) {
  const candidates = [
    path.join(DESK, "node_modules", "electron", "dist", "electron.exe"),
    path.join(DESK, "node_modules", "electron", "dist", "electron"),
  ];
  const exe = candidates.find((p) => fs.existsSync(p));
  if (!exe) { console.log("SHOT_FAIL: 找不到 electron"); process.exit(1); }
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const args = [__filename, "--electron-child", OUT, PACK];
  if (NOPATCH) args.push("--nopatch");
  const child = spawn(exe, args, { env, cwd: DESK, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += String(d); });
  child.stderr.on("data", (d) => { out += String(d); });
  child.on("exit", (code) => {
    fs.appendFileSync(LOG, "\nCHILD_OUT=" + out);
    for (const l of out.trim().split("\n")) if (/^SHOT_|PROBE=/.test(l)) console.log(l);
    process.exit(code);
  });
  setTimeout(() => { try { child.kill(); } catch {} fs.appendFileSync(LOG, "\nPARENT_TIMEOUT"); process.exit(2); }, 60000);
  return;
}

(async () => {
  try {
    const PIN_ARG = process.argv.find((a) => /^--pin=/.test(a)) || "";
    fs.writeFileSync(LOG, "CHILD_START\n");
    const { app, BrowserWindow, ipcMain } = require("electron");
    await app.whenReady();
    const chars = path.join(DESK, ".orbdata", "characters");
    const { pathToFileURL } = require("url");
    const srvUrl = pathToFileURL(path.join(ROOT, "orb", "live2dServer.mjs")).href;
    const { createLive2dServer } = await import(srvUrl);
    const packDir = path.join(chars, packId);
    if (!fs.existsSync(path.join(packDir, modelFile))) {
      fs.appendFileSync(LOG, "SHOT_FAIL: 包不存在 " + packDir); app.exit(1); return;
    }
    const srv = createLive2dServer({
      pageDir: DESK,
      tokenOf: () => "shot-token",
      packDirOf: (id) => (id === packId ? packDir : ""),
    });
    const st = await srv.listen();
    if (!st.ok) { fs.appendFileSync(LOG, "SHOT_FAIL: server " + st.error); app.exit(1); return; }
    ipcMain.handle("pet-config", async () => ({ ok: true, packId, name: "shot", base: "", model: modelFile }));
    ipcMain.handle("pet-ready", async () => {});
    ipcMain.handle("pet-status", async () => ({ ok: true, open: true, mini: false }));
    ipcMain.handle("pet-toggle", async () => ({ ok: true, mini: false }));
    ipcMain.handle("pet-close", async () => {});
    ipcMain.handle("pet-affect-snapshot", async () => ({ ok: false }));
    ipcMain.on("pet-move", () => {});
    const wa = require("electron").screen.getPrimaryDisplay().workArea;
    const win = new BrowserWindow({
      x: wa.x, y: wa.y, width: 720, height: 1100, show: true,
      frame: false, transparent: false, movable: false, resizable: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false,
        preload: path.join(DESK, "preload.js") },
    });
    await win.webContents.session.cookies.set({
      url: "http://127.0.0.1:" + st.port, name: "orb_pet", value: "shot-token", httpOnly: true,
    });
    const MOTION = process.argv.find((a) => /^--motion=/.test(a));
    const motionName = MOTION ? MOTION.split("=")[1] : "";
    let query = "?token=shot-token&smoke=1";
    if (NOPATCH) query += "&nopatch=1";
    win.loadURL("http://127.0.0.1:" + st.port + "/pet.html" + query);
    const timer = setTimeout(async () => {
      fs.appendFileSync(LOG, "SHOT_FAIL: timeout\n");
      try { const img = await win.webContents.capturePage(); fs.writeFileSync(OUT, img.toPNG()); } catch (e) {}
      try { srv.close(); } catch {} app.exit(1);
    }, 30000);
    win.webContents.on("did-fail-load", (e, code, desc) => fs.appendFileSync(LOG, "SHOT_FAIL: load " + code + " " + desc + "\n"));
    win.webContents.on("console-message", (e, level, msg) => {
      if (/PixiJS|WebGL|Canvas|renderer/i.test(msg)) fs.appendFileSync(LOG, "CONSOLE=" + msg.slice(0, 300) + "\n");
    });
    win.webContents.on("did-finish-load", () => {
      setTimeout(async () => {
        try {
          if (motionName) {
            await win.webContents.executeJavaScript(`window.__petSmoke && window.__petSmoke.triggerMotion(${JSON.stringify(motionName)})`);
            await new Promise((res) => setTimeout(res, 350));
          }
          const PIN = PIN_ARG;
          if (PIN) {
            const kv = PIN.slice(5).split(",");
            const obj = {};
            for (const pair of kv) { const [k, v] = pair.split("="); obj[k] = Number(v); }
            await win.webContents.executeJavaScript(`window.__petSmoke && window.__petSmoke.pin(${JSON.stringify(obj)})`);
            await new Promise((res) => setTimeout(res, 250));
          }
          const r = await win.webContents.executeJavaScript(`(() => {
            const s = window.__petSmoke || {};
            return {
              ready: document.body.classList.contains('ready'),
              drawable: s.drawableProbe ? s.drawableProbe() : null,
              order: s.renderOrder ? s.renderOrder('eye|irid|eyewhite|face|front hair') : null,
              params: s.params ? s.params('ParamEye') : null,
              renderer: s.canvas ? String(s.canvas) : null,
            };
          })()`);
          fs.appendFileSync(LOG, "SHOT_PROBE=" + JSON.stringify(r) + "\n");
          let img = null;
          for (let attempt = 0; attempt < 5 && !img; attempt++) {
            try { img = await win.webContents.capturePage(); }
            catch (ce) { fs.appendFileSync(LOG, "SHOT_RETRY " + attempt + " " + String(ce && ce.message) + "\n"); await new Promise((res) => setTimeout(res, 400)); }
          }
          if (!img) {
            // WebGL 表面不可抓取时，读 canvas.toDataURL 作为回退
            const dataUrl = await win.webContents.executeJavaScript(`(() => {
              const s = window.__petSmoke || {};
              if (s.grab) { const u = s.grab(); if (u && u.indexOf('data:') === 0) return u; }
              if (s.grab2) { const u = s.grab2(); if (u && u.indexOf('data:') === 0) return u; }
              const c = document.querySelector('canvas');
              try { return c && c.toDataURL ? c.toDataURL('image/png') : null; } catch(e) { return null; }
            })()`);
            if (dataUrl) { fs.writeFileSync(OUT, Buffer.from(dataUrl.split(',')[1], 'base64')); fs.appendFileSync(LOG, "SHOT_SAVED_CANVAS\n"); }
            else throw new Error('capturePage and canvas both failed');
          } else {
            fs.writeFileSync(OUT, img.toPNG());
          }
          fs.appendFileSync(LOG, "SHOT_SAVED=" + OUT + "\n");
          clearTimeout(timer);
          try { srv.close(); } catch {}
          setTimeout(() => app.exit(0), 200);
        } catch (e) {
          fs.appendFileSync(LOG, "SHOT_FAIL: eval " + String(e && e.message) + "\n");
          clearTimeout(timer); try { srv.close(); } catch {} app.exit(1);
        }
      }, 9000);
    });
  } catch (e) {
    fs.appendFileSync(LOG, "SHOT_FAIL: fatal " + String(e && e.stack || e) + "\n");
    setTimeout(() => app.exit(1), 100);
  }
})();
