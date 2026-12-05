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
      if (/PET_DRAG_|ELECTRON_FATAL=|PET_RENDER_(FAIL|TIMEOUT)/.test(l)) console.log(l);
    }
    const pass = /PET_DRAG_OK/.test(out) && code === 0;
    console.log(pass ? "PET_DRAG_SMOKE_OK" : "PET_DRAG_SMOKE_FAIL");
    process.exit(pass ? 0 : 1);
  });
  return;
}

(async () => {
  const { app, BrowserWindow, ipcMain, screen } = require("electron");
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
  /* 全局窗口架构：窗口不移动；拖拽只改页面内 avatar。记录 phase 与租约上报。 */
  const dragPhases = [], interactiveLog = [];
  ipcMain.on("pet-move", (_e, d) => { dragPhases.push((d && d.phase) || "legacy"); });
  ipcMain.on("pet-interactive", (_e, on) => { interactiveLog.push(!!on); });
  /* 交互事件桩：渲染层 on() 注册需要这些 channel 不报错（on 只是监听，不用 handle）。 */

  const wa = screen.getPrimaryDisplay().workArea;
  const win = new BrowserWindow({
    x: wa.x, y: wa.y, width: wa.width, height: wa.height,
    show: true, frame: false, transparent: true, movable: false, resizable: false,
    webPreferences: {
      contextIsolation: true, nodeIntegration: false,
      preload: path.join(DESK, "preload.js"),
    },
  });
  /* 模拟主进程盯光标广播：跟随角色舞台中心，保持命中稳定（真实场景光标跟着角色走）。 */
  let simCursor = null;
  const cursorTimer = setInterval(() => {
    if (win && !win.isDestroyed() && simCursor) win.webContents.send("pet:cursor", simCursor);
  }, 60);
  await win.webContents.session.cookies.set({
    url: "http://127.0.0.1:" + st.port, name: "orb_pet", value: "smoke-token", httpOnly: true,
  });
  win.loadURL("http://127.0.0.1:" + st.port + "/pet.html?smoke=1&token=smoke-token");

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
          return {
            ready: document.body.classList.contains('ready'),
            error: document.body.classList.contains('error'),
            hint: (document.getElementById('hintMsg')||{}).textContent || '',
            canvas: c ? { w: c.width, h: c.height } : null,
            hasPIXI: !!window.PIXI, hasCore: !!window.Live2DCubismCore,
          };
        })()`);
        console.log("PET_PROBE=" + JSON.stringify(r));
        clearTimeout(timer);

        /* ===== 全局窗口拖拽验证 =====
           旧架构拖窗口 → 会跳飞；新架构拖页面内 avatar → 窗口纹丝不动，
           只有 #stage 的 left/top 随拖动改变。
           Live2D 档舞台按桌面高度铺开（live2dStageSize），不再是 280×360；
           这里必须从真实 rect 取中心和尺寸，否则测试点在透明区，假失败。 */
        const readStage = () => win.webContents.executeJavaScript("(()=>{const s=document.getElementById('stage');const r=s.getBoundingClientRect();return {x:parseFloat(s.style.left)||0,y:parseFloat(s.style.top)||0,rect:{x:r.x,y:r.y,w:r.width,h:r.height}};})()");
        /* 停掉光标模拟定时器，等页面 resize/clamp 稳定后再测，避免时序竞争。 */
        clearInterval(cursorTimer);
        await new Promise(r2 => setTimeout(r2, 300));
        const winBefore = win.getPosition();
        let stageBefore = await readStage();
        await new Promise(r2 => setTimeout(r2, 150));
        const stageConfirm = await readStage();
        if (Math.abs(stageConfirm.x - stageBefore.x) < 1 && Math.abs(stageConfirm.y - stageBefore.y) < 1) stageBefore = stageConfirm;
        /* Canvas 内部分辨率 = CSS 尺寸 × DPR（Windows 125%/150% 缩放），
           不能拿物理像素直接和 CSS rect 比。 */
        const dpr = Math.min(Number(await win.webContents.executeJavaScript("window.devicePixelRatio || 1")) || 1, 2);
        const stageSizeOk = !!r.canvas && Math.abs(r.canvas.w - stageBefore.rect.w * dpr) <= 3
          && Math.abs(r.canvas.h - stageBefore.rect.h * dpr) <= 3;
        console.log("PET_DRAG_DIAG stageBefore=" + JSON.stringify(stageBefore) + " dpr=" + dpr + " stageSizeOk=" + stageSizeOk);

        /* 按真实可见像素找按下点：立绘不是矩形，中心可能落在发丝/腿间透明区。 */
        const hitPoint = await win.webContents.executeJavaScript(`(() => {
          const sm = window.__petSmoke;
          const rect = document.getElementById('stage').getBoundingClientRect();
          if (!sm || !sm.hitStage) return null;
          for (let ry = 0.2; ry <= 0.82; ry += 0.06) {
            for (let rx = 0.2; rx <= 0.82; rx += 0.06) {
              const lx = rect.width * rx, ly = rect.height * ry;
              if (sm.hitStage(lx, ly)) return { x: rect.x + lx, y: rect.y + ly, lx, ly };
            }
          }
          return null;
        })()`);
        const sx = hitPoint ? hitPoint.x : stageBefore.rect.x + stageBefore.rect.w / 2;
        const sy = hitPoint ? hitPoint.y : stageBefore.rect.y + stageBefore.rect.h / 2;
        console.log("PET_DRAG_DIAG hitPoint=" + JSON.stringify(hitPoint) + " sx=" + sx + " sy=" + sy);
        simCursor = { x: sx, y: sy };
        await new Promise(r2 => setTimeout(r2, 80));
        await win.webContents.executeJavaScript(`document.body.dispatchEvent(new PointerEvent('pointerdown',{button:0,pointerId:1,clientX:${sx},clientY:${sy},bubbles:true}))`);
        await new Promise(r2 => setTimeout(r2, 100));
        simCursor = { x: sx - 120, y: sy - 90 };   // 光标跟着角色走
        await win.webContents.executeJavaScript(`window.dispatchEvent(new PointerEvent('pointermove',{pointerId:1,clientX:${sx-120},clientY:${sy-90},bubbles:true}))`);
        await new Promise(r2 => setTimeout(r2, 250));
        const stageT250 = await readStage();
        await new Promise(r2 => setTimeout(r2, 1200));
        const stageAfter = await readStage();
        console.log("PET_DRAG_DIAG stage@250=" + JSON.stringify(stageT250) + " stage@1450=" + JSON.stringify(stageAfter));
        await win.webContents.executeJavaScript(`window.dispatchEvent(new PointerEvent('pointerup',{pointerId:1,clientX:${sx-120},clientY:${sy-90},bubbles:true}))`);
        await new Promise(r2 => setTimeout(r2, 100));
        const winAfter = win.getPosition();

        const seq = dragPhases.join(",");
        const winDx = winAfter[0] - winBefore[0], winDy = winAfter[1] - winBefore[1];
        const stageDx = stageAfter.x - stageBefore.x, stageDy = stageAfter.y - stageBefore.y;
        /* 断言：①窗口恒不动 ②角色舞台确实移动（≈-120,-90）③phase 协议通 ④租约上报过 */
        const windowStill = Math.abs(winDx) <= 2 && Math.abs(winDy) <= 2;
        const avatarMoved = Math.abs(stageDx) > 40 && Math.abs(stageDy) > 30;
        /* 断言方向一致（往左上拖 → 角色往左上移），不锁死精确像素：
           模型开场的呼吸动画会让 getBounds 微动，pointerdown 命中点随之有偏差。 */
        const followsCursor = stageDx < -40 && stageDy < -30;
        /* 新架构 move 在页面内完成，不发 IPC（减少洪泛）；只需 begin/end 锁定接管期。 */
        const protocol = ["begin", "end"].every((x) => dragPhases.includes(x));
        const leaseOk = interactiveLog.includes(true);

        /* ===== 角色外点击不得移动角色（用户明确约束）=====
           在远离角色的空白处按下+拖动，avatar 必须纹丝不动。 */
        const outsideStage = await readStage();
        const ox = Math.max(10, outsideStage.x - 200), oy = Math.max(10, outsideStage.y - 200);
        const phaseBeforeOutside = dragPhases.length;
        await win.webContents.executeJavaScript(`document.body.dispatchEvent(new PointerEvent('pointerdown',{button:0,pointerId:2,clientX:${ox},clientY:${oy},bubbles:true}))`);
        await win.webContents.executeJavaScript(`window.dispatchEvent(new PointerEvent('pointermove',{pointerId:2,clientX:${ox+80},clientY:${oy+60},bubbles:true}))`);
        await new Promise(r2 => setTimeout(r2, 200));
        await win.webContents.executeJavaScript(`window.dispatchEvent(new PointerEvent('pointerup',{pointerId:2,clientX:${ox+80},clientY:${oy+60},bubbles:true}))`);
        await new Promise(r2 => setTimeout(r2, 80));
        const stageAfterOutside = await readStage();
        const outsideIgnored = Math.abs(stageAfterOutside.x - outsideStage.x) <= 2 &&
                               Math.abs(stageAfterOutside.y - outsideStage.y) <= 2 &&
                               dragPhases.length === phaseBeforeOutside;   // 未触发新的 begin

        console.log("PET_DRAG_PROBE=" + JSON.stringify({ winDx, winDy, stageDx, stageDy, hasHitPoint: !!hitPoint, stageSizeOk, windowStill, avatarMoved, followsCursor, protocol, leaseOk, outsideIgnored, seq, interactive: interactiveLog.slice(-6) }));
        const dragOk = r.ready && !!hitPoint && stageSizeOk && windowStill && avatarMoved && followsCursor && protocol && leaseOk && outsideIgnored;
        if (dragOk) console.log("PET_DRAG_OK");
        else console.log("PET_DRAG_FAIL: ready=" + r.ready + " hasHitPoint=" + !!hitPoint + " stageSizeOk=" + stageSizeOk + " windowStill=" + windowStill + " avatarMoved=" + avatarMoved + " followsCursor=" + followsCursor + " protocol=" + protocol + " leaseOk=" + leaseOk + " outsideIgnored=" + outsideIgnored);
        clearInterval(cursorTimer);
        try { srv.close(); } catch {}
        setTimeout(() => app.exit(dragOk ? 0 : 1), 200);
      } catch (e) {
        console.log("PET_PROBE=eval-error:" + String(e && e.message));
        clearTimeout(timer);
        try { srv.close(); } catch {}
        setTimeout(() => app.exit(1), 200);
      }
    }, 9000);
  });
})();
