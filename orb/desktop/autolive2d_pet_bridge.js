/* ORB 桌宠 · AutoLive2D 自研运行时适配层
 * 目标：替代 pet.html 里的 Cubism/Pixi 模型层，但保留 window.orb 的交互契约。
 * 本文件不引用 Cubism Core、PIXI Live2D 运行时或 moc3 模型。
 */
(() => {
  "use strict";

  const rt = window.__autoLive2dRuntime;
  if (!rt || !rt.ready) {
    console.error("[auto-pet] runtime API missing");
    if (window.orb && window.orb.petReady) window.orb.petReady(false);
    return;
  }

  const PARAM_IDS = rt.parameters.map((p) => p.id);
  const LIMIT = {};
  rt.parameters.forEach((p) => { LIMIT[p.id] = { min: p.min, max: p.max }; });
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
  const lerp = (a, b, t) => a + (b - a) * t;
  const ease = (t) => t * t * (3 - 2 * t);

  /* 旧 motion3 参数 → AutoLive2D 参数。无对应项的发丝/胸部细参直接丢弃，
     由自研运行时的物理链接管，避免旧曲线把模型拉变形。 */
  const MOTION_MAP = {
    ParamAngleX: "ParamAngleX", ParamAngleY: "ParamAngleY", ParamAngleZ: "ParamAngleZ",
    ParamBodyAngleX: "ParamBodyAngleX", ParamBodyAngleY: "ParamBodyAngleY", ParamBodyAngleZ: "ParamBodyAngleZ",
    ParamEyeBallX: "ParamEyeBallX", ParamEyeBallY: "ParamEyeBallY",
    ParamEyeLOpen: "ParamEyeLOpen", ParamEyeROpen: "ParamEyeROpen",
    ParamMouthOpenY: "ParamMouthOpenY", ParamMouthForm: "ParamMouthForm",
    ParamArmLA: "ParamArmLA", ParamArmRA: "ParamArmRA", ParamBreath: "ParamBreath",
    ParamBodyLean: "ParamBodyAngleX", ParamArmLSwing: "ParamArmLA", ParamArmRSwing: "ParamArmRA"
  };

  const state = {
    x: 0, y: 0, size: 360, dragging: false, dragStart: null,
    cursor: null, hit: false, lastHit: false,
    busy: false, motionEnabled: true, panelOpen: false,
    affect: null, persona: "",
    blinkAt: performance.now() + 2200, blinkUntil: 0,
    lip: null, expression: null,
    activeMotion: null, motions: [], idleTimer: 0,
    cur: {
      ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0,
      ParamBodyAngleX: 0, ParamBodyAngleY: 0, ParamBodyAngleZ: 0,
      ParamEyeBallX: 0, ParamEyeBallY: 0,
      ParamEyeLOpen: 1, ParamEyeROpen: 1,
      ParamMouthOpenY: 0, ParamMouthForm: 0,
      ParamArmLA: 0, ParamArmRA: 0, ParamBreath: 0.5
    }
  };

  function onEvent(name, fn) {
    if (window.orb && typeof window.orb[name] === "function") {
      window.orb[name]((v) => { try { fn(v); } catch (e) { console.warn("[auto-pet] event", name, e); } });
    }
  }

  /* ---------- 舞台与命中 ---------- */
  function applyStage() {
    const stage = document.getElementById("stage");
    const avatar = document.getElementById("avatar");
    if (!stage || !avatar) return;
    stage.style.pointerEvents = "none";
    stage.style.minHeight = "100vh";
    stage.style.width = "100vw";
    stage.style.height = "100vh";
    avatar.style.position = "absolute";
    avatar.style.left = "0";
    avatar.style.top = "0";
    avatar.style.width = state.size + "px";
    avatar.style.filter = "drop-shadow(0 18px 26px rgba(0,0,0,0.28))";
    rt.hidePanel();
    rt.setBackground("transparent");
    rt.pauseIdle();
    placeAvatar();
  }
  function avatarBox() {
    const a = document.getElementById("avatar");
    if (!a) return { x: state.x, y: state.y, w: state.size, h: state.size * 4 / 3 };
    const r = a.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }
  function clampAvatar() {
    const h = state.size * 4 / 3;
    state.x = clamp(state.x, -state.size * 0.15, window.innerWidth - state.size * 0.85);
    state.y = clamp(state.y, 0, Math.max(0, window.innerHeight - h * 0.7));
  }
  function placeAvatar() {
    const a = document.getElementById("avatar");
    if (!a) return;
    clampAvatar();
    a.style.transform = "translate(" + state.x.toFixed(1) + "px," + state.y.toFixed(1) + "px) scale(1)";
  }
  function hitTest(p) {
    if (!p) return false;
    const b = avatarBox();
    return p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
  }

  /* ---------- motion3 兼容播放 ---------- */
  function sampleCurve(segments, t) {
    if (!Array.isArray(segments) || segments.length < 3) return 0;
    let i = 0;
    let prev = null;
    while (i + 2 < segments.length) {
      const time = num(segments[i], 0);
      const value = num(segments[i + 1], 0);
      const type = num(segments[i + 2], 0);
      if (prev) {
        if (t <= time) {
          const span = time - prev.time;
          const u = span > 0 ? clamp((t - prev.time) / span, 0, 1) : 1;
          return lerp(prev.value, value, ease(u));
        }
      } else if (t <= time) {
        return value;
      }
      prev = { time, value };
      i += type === 1 ? 7 : 3;
    }
    return prev ? prev.value : 0;
  }
  async function fetchJson(url) {
    const r = await fetch(url, { cache: "no-store" });
    if (!r.ok) throw new Error(url + " -> " + r.status);
    return r.json();
  }
  function packUrl(cfg, token, rel) {
    const parts = [cfg.packId];
    if (cfg.base) parts.push(cfg.base.replace(/^\/+|\/+$/g, ""));
    if (rel) parts.push(String(rel).replace(/^\/+/, ""));
    return "/pack/" + parts.join("/") + "?token=" + encodeURIComponent(token || "");
  }
  async function loadMotions() {
    if (!window.orb || !window.orb.petConfig) return;
    const cfg = await window.orb.petConfig();
    if (!cfg || !cfg.ok || cfg.renderer !== "live2d") return;
    const token = window.orb.getBridgeToken ? await window.orb.getBridgeToken() : "";
    const manifest = await fetchJson(packUrl(cfg, token, cfg.model));
    const refs = (manifest && manifest.FileReferences && manifest.FileReferences.Motions) || {};
    const jobs = [];
    for (const [group, items] of Object.entries(refs)) {
      for (const it of items || []) {
        const file = it.File || it.file;
        if (!file) continue;
        jobs.push(
          fetchJson(packUrl(cfg, token, file))
            .then((data) => ({
              data,
              file: String(file),
              name: String(it.motionName || it.Name || file.replace(/\.motion3\.json$/, "")),
              group: String(group),
              fadeIn: num(it.FadeInTime, 0.3),
              fadeOut: num(it.FadeOutTime, 0.4),
              duration: num(data.Meta && data.Meta.Duration, 2)
            }))
            .catch(() => null)
        );
      }
    }
    const loaded = await Promise.all(jobs);
    state.motions = loaded.filter(Boolean);
    console.log("[auto-pet] motions loaded=" + state.motions.length);
    scheduleIdle(600);
  }
  function findMotion(kind, exactName) {
    const list = state.motions;
    if (!list.length) return null;
    if (exactName) {
      const want = String(exactName).replace(/\.motion3\.json$/, "");
      const hit = list.find((m) => m.name === want || m.file === want || m.file === "orb_" + want + ".motion3.json");
      if (hit) return hit;
    }
    const map = {
      greet: /greet|hello|login/i, touch: /touch|pat/i, nod: /nod|agree/i,
      think: /think|curious/i, shy: /shy|embarrass/i, sleep: /sleep|tired/i,
      done: /done|happy|celebrate/i, down: /down|sad/i, idle: /idle|breath/i
    };
    const re = map[String(kind || "")];
    if (re) {
      const hit = list.find((m) => re.test(m.file) || re.test(m.name) || re.test(m.group));
      if (hit) return hit;
    }
    return list[Math.floor(Math.random() * list.length)] || null;
  }
  function playMotion(kind, exactName, opts) {
    if (!state.motionEnabled || !state.motions.length) return false;
    const m = findMotion(kind, exactName);
    if (!m) return false;
    const o = opts || {};
    const prev = {};
    for (const id of Object.keys(state.cur)) prev[id] = state.cur[id];
    state.activeMotion = {
      motion: m, start: performance.now(), prev,
      fadeIn: Math.max(0.08, num(o.fadeIn, m.fadeIn)),
      fadeOut: Math.max(0.12, num(o.fadeOut, m.fadeOut)),
      hold: num(o.hold, 180)
    };
    return true;
  }
  function scheduleIdle(delay) {
    clearTimeout(state.idleTimer);
    state.idleTimer = setTimeout(() => {
      if (!state.activeMotion) playMotion("idle");
      const m = state.activeMotion && state.activeMotion.motion;
      scheduleIdle(m ? Math.max(1200, m.duration * 1000 + 900) : 5000);
    }, Math.max(200, delay));
  }

  /* ---------- 表情/心境/口型 ---------- */
  const EXPR_MAP = { nod: "nod", greet: "greet", shy: "shy", sleep: "sleep", think: "think", done: "done", loading: "think", idle: "idle" };
  const GESTURE_MOTION = {
    curious_tilt: "think", happy_bounce: "done", comfort_nod: "nod",
    think_look: "think", greet: "greet", tired_sigh: "down", shy_glance: "shy"
  };
  function boostFor(id) {
    const key = EXPR_MAP[String(id || "")] || "touch";
    const table = {
      nod: { ParamAngleX: 7 }, greet: { ParamArmLA: 0.55, ParamAngleY: -3 },
      shy: { ParamAngleY: 6, ParamEyeBallY: -0.3, ParamAngleZ: 3 },
      sleep: { ParamEyeLOpen: 0.72, ParamEyeROpen: 0.72 },
      think: { ParamAngleZ: 5, ParamEyeBallY: 0.35 },
      done: { ParamMouthForm: 0.5, ParamAngleY: -4 },
      touch: { ParamAngleX: 4, ParamMouthForm: 0.2 },
      down: { ParamAngleY: 5, ParamEyeBallY: -0.25 }
    };
    return { values: table[key] || table.touch, until: performance.now() + 1800 };
  }
  function startLip(lip) {
    if (!lip || !Array.isArray(lip.beats) || !lip.beats.length) return false;
    state.lip = { beats: lip.beats, i: 0, beatStart: performance.now() };
    return true;
  }
  function lipValue(now) {
    const seq = state.lip;
    if (!seq) return null;
    let beat = seq.beats[seq.i];
    if (!beat) { state.lip = null; return null; }
    if (now - seq.beatStart >= num(beat.ms, 120)) {
      seq.i += 1; seq.beatStart = now;
      return lipValue(now);
    }
    return num(beat.o, 0);
  }

  /* ---------- 每帧参数合成 ---------- */
  function frame(now) {
    try {
      const target = {};
      for (const id of PARAM_IDS) target[id] = state.cur[id];

      const b = avatarBox();
      const nx = state.cursor ? clamp((state.cursor.x - (b.x + b.w / 2)) / (b.w * 0.9), -1, 1) : 0;
      const ny = state.cursor ? clamp((state.cursor.y - (b.y + b.h * 0.45)) / (b.h * 0.75), -1, 1) : 0;
      target.ParamAngleX = nx * 11;
      target.ParamAngleY = -ny * 7;
      target.ParamAngleZ = nx * 3;
      target.ParamEyeBallX = nx * 0.55;
      target.ParamEyeBallY = -ny * 0.4;
      target.ParamBodyAngleX = nx * 3.5;
      target.ParamBodyAngleZ = nx * 1.4;
      target.ParamBreath = 0.5 + Math.sin(now * 0.0014) * 0.5;

      /* 眨眼 */
      if (now > state.blinkAt && now > state.blinkUntil) {
        state.blinkUntil = now + 140;
        state.blinkAt = now + 2800 + Math.random() * 3600;
      }
      if (now < state.blinkUntil) {
        target.ParamEyeLOpen = 0.12;
        target.ParamEyeROpen = 0.12;
      }

      /* 手势/表情临时偏置 */
      if (state.expression && now < state.expression.until) {
        for (const [id, v] of Object.entries(state.expression.values)) {
          if (id in target) target[id] += v;
        }
      } else {
        state.expression = null;
      }

      /* 文本口型优先 */
      const lip = lipValue(now);
      if (lip != null) {
        target.ParamMouthOpenY = clamp(lip, 0, 1);
        target.ParamMouthForm = clamp(0.2 + lip * 0.5, 0, 1);
      }

      /* 动作层：只覆盖它实际写了曲线的参数，并带淡入淡出 */
      const am = state.activeMotion;
      if (am) {
        const elapsed = (now - am.start) / 1000;
        if (elapsed > am.motion.duration + am.hold / 1000 + am.fadeOut) {
          state.activeMotion = null;
          scheduleIdle(900);
        } else {
          const t = clamp(elapsed, 0, am.motion.duration);
          let w = 1;
          if (elapsed < am.fadeIn) w = ease(clamp(elapsed / am.fadeIn, 0, 1));
          else if (elapsed > am.motion.duration - am.fadeOut) {
            w = ease(clamp((am.motion.duration - elapsed) / am.fadeOut, 0, 1));
          }
          for (const curve of am.motion.data.Curves || []) {
            const id = MOTION_MAP[curve.Id];
            if (!id || !(id in target)) continue;
            const sampled = sampleCurve(curve.Segments, t);
            target[id] = lerp(am.prev[id], sampled, w);
          }
        }
      }

      for (const id of PARAM_IDS) {
        const lim = LIMIT[id];
        const v = clamp(target[id], lim.min, lim.max);
        state.cur[id] = lerp(state.cur[id], v, id === "ParamMouthOpenY" || id === "ParamMouthForm" ? 0.45 : 0.16);
        rt.setParam(id, state.cur[id]);
      }
      placeAvatar();
    } catch (e) {
      console.warn("[auto-pet] frame error", e);
    }
    requestAnimationFrame(frame);
  }

  /* ---------- 指针与交互 ---------- */
  function installPointer() {
    document.addEventListener("contextmenu", (e) => {
      if (hitTest({ x: e.clientX, y: e.clientY })) {
        e.preventDefault();
        if (window.orb && window.orb.petContext) window.orb.petContext({ x: e.clientX, y: e.clientY });
      }
    });
    document.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !hitTest({ x: e.clientX, y: e.clientY })) return;
      state.dragging = true;
      state.dragStart = { px: e.clientX, py: e.clientY, x: state.x, y: state.y, moved: 0 };
      if (window.orb && window.orb.petMove) window.orb.petMove({ phase: "begin" });
      e.preventDefault();
    });
    document.addEventListener("pointermove", (e) => {
      state.cursor = { x: e.clientX, y: e.clientY };
      const h = hitTest(state.cursor);
      if (h !== state.lastHit) {
        state.lastHit = h;
        if (window.orb && window.orb.petInteractive) window.orb.petInteractive(h);
      }
      if (!state.dragging || !state.dragStart) return;
      const dx = e.clientX - state.dragStart.px;
      const dy = e.clientY - state.dragStart.py;
      state.dragStart.moved = Math.max(state.dragStart.moved, Math.abs(dx) + Math.abs(dy));
      state.x = state.dragStart.x + dx;
      state.y = state.dragStart.y + dy;
      clampAvatar();
    });
    document.addEventListener("pointerup", (e) => {
      if (!state.dragging) return;
      state.dragging = false;
      if (window.orb && window.orb.petMove) window.orb.petMove({ phase: "end" });
      if (state.dragStart && state.dragStart.moved < 6) {
        playMotion("touch", null, { fade: 0.2 });
        state.expression = boostFor("touch");
        if (window.orb && window.orb.openPanel) window.orb.openPanel();
      }
      state.dragStart = null;
    });
    if (window.orb && window.orb.onPetCursor) {
      window.orb.onPetCursor((p) => {
        state.cursor = p;
        const h = hitTest(p);
        if (h !== state.lastHit) {
          state.lastHit = h;
          if (window.orb && window.orb.petInteractive) window.orb.petInteractive(h);
        }
      });
    }
  }

  function installEvents() {
    onEvent("onBusy", (v) => { state.busy = !!v; });
    onEvent("onMotion", (v) => { state.motionEnabled = !!v; if (!v) state.activeMotion = null; });
    onEvent("onPanelState", (v) => { state.panelOpen = !!v; });
    onEvent("onPetAffect", (s) => { state.affect = s || null; });
    onEvent("onGesture", (id) => {
      const kind = GESTURE_MOTION[String(id || "")] || "touch";
      playMotion(kind, null, { fade: 0.25 });
      state.expression = boostFor(id);
    });
    onEvent("onCharacterExpression", (s) => {
      if (!s) return;
      const p = (typeof s === "string") ? { expression: s } : s;
      const id = String(p.expression || "");
      if (p.via === "text") {
        state.lip = null;
        if (p.lip) startLip(p.lip);
        if (id) state.expression = boostFor(id);
        if (p.gesture) {
          const kind = GESTURE_MOTION[String(p.gesture)] || "touch";
          playMotion(kind, null, { fade: 0.25 });
        }
        return;
      }
      if (id) {
        state.expression = boostFor(id);
        playMotion("touch", null, { fade: 0.25 });
      }
    });
    window.addEventListener("resize", () => { applyStage(); refreshInteractive(); });
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && window.orb && window.orb.petClose) window.orb.petClose();
    });
  }
  function refreshInteractive() {
    const h = state.cursor ? hitTest(state.cursor) : false;
    state.lastHit = h;
    if (window.orb && window.orb.petInteractive) window.orb.petInteractive(h);
  }

  /* ---------- 启动 ---------- */
  function boot() {
    state.size = Math.round(clamp(Math.min(window.innerHeight * 0.46, window.innerWidth * 0.28), 240, 420));
    state.x = Math.round(window.innerWidth * 0.72 - state.size / 2);
    state.y = Math.round(window.innerHeight - state.size * 4 / 3 - 18);
    applyStage();
    installPointer();
    installEvents();
    refreshInteractive();
    requestAnimationFrame(frame);
    if (window.orb && window.orb.petReady) window.orb.petReady(true);
    loadMotions().catch((e) => console.warn("[auto-pet] motion load failed", e));
    console.log("[auto-pet] ready, renderer=autolive2d, no Cubism Core");
  }
  boot();
})();
