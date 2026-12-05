/* camOverlay 纯逻辑单测（2026-11-26）：画中画几何 + 是否合成判定。
 * 成片摄像头叠加的真假，先在这层钉死：默认关不叠加、开则几何可预期、
 * 坏值不产生 NaN、摄像头流失败能降级。不起 Electron、不碰 DOM。 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const O = require(path.join(ROOT, "desktop", "camOverlay.js"));

/* ---------- 是否合成 ---------- */
test("CAMO-1 默认关：enabled 非 true 一律不合成", () => {
  assert.equal(O.shouldComposite({}, {}), false);
  assert.equal(O.shouldComposite({ enabled: false }, {}), false);
  assert.equal(O.shouldComposite({ enabled: "true" }, {}), false);
  assert.equal(O.shouldComposite(null, {}), false);
});

test("CAMO-2 开启但能力缺失不合成（防空头宣称）", () => {
  assert.equal(O.shouldComposite({ enabled: true }, { hasCanvasCaptureStream: false }), false);
  assert.equal(O.shouldComposite({ enabled: true }, { hasGetUserMedia: false }), false);
  assert.equal(O.shouldComposite({ enabled: true }, {
    hasCanvasCaptureStream: true, hasGetUserMedia: true,
  }), true);
});

/* ---------- 形状 / 比例 ---------- */
test("CAMO-3 形状白名单：非法值回退 round", () => {
  assert.equal(O.normalizeShape("circle"), "circle");
  assert.equal(O.normalizeShape("square"), "square");
  assert.equal(O.normalizeShape("round"), "round");
  assert.equal(O.normalizeShape("blob"), "round");
  assert.equal(O.normalizeShape(null), "round");
});

test("CAMO-4 比例换算：circle=1 / 16:9 / 4:3 / 1:1 / custom / free", () => {
  assert.equal(O.ratioNumber({ shape: "circle", ratio: "16:9" }), 1);
  assert.ok(Math.abs(O.ratioNumber({ shape: "round", ratio: "16:9" }) - 16 / 9) < 1e-6);
  assert.ok(Math.abs(O.ratioNumber({ shape: "round", ratio: "4:3" }) - 4 / 3) < 1e-6);
  assert.equal(O.ratioNumber({ shape: "square", ratio: "1:1" }), 1);
  assert.ok(Math.abs(O.ratioNumber({ shape: "round", ratio: "custom", customRatio: "21:9" }) - 21 / 9) < 1e-6);
  assert.ok(Math.abs(O.ratioNumber({ shape: "round", ratio: "free", camW: 800, camH: 600 }) - 4 / 3) < 1e-6);
  /* 非法自定义比例回退 4:3，不产生 NaN/Infinity。 */
  const bad = O.ratioNumber({ shape: "round", ratio: "custom", customRatio: "??" });
  assert.ok(Number.isFinite(bad) && bad > 0);
});

/* ---------- 摆位几何 ---------- */
test("CAMO-5 画中画矩形：中心点 + 宽高比例，落在画布内", () => {
  const pref = { bx: 0.76, by: 0.72, bw: 0.2, bh: 0.25 };
  const r = O.overlayRect(pref, 1920, 1080);
  assert.equal(r.w, 384);   // 0.2 * 1920
  assert.equal(r.h, 270);   // 0.25 * 1080
  assert.equal(r.x, Math.round(0.76 * 1920 - r.w / 2));
  assert.equal(r.y, Math.round(0.72 * 1080 - r.h / 2));
  assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 1920 && r.y + r.h <= 1080);
});

test("CAMO-6 摆位靠边不越界（夹取）", () => {
  const r = O.overlayRect({ bx: 1, by: 1, bw: 0.5, bh: 0.5 }, 1000, 1000);
  assert.equal(r.x, 500);
  assert.equal(r.y, 500);
  assert.ok(r.x + r.w <= 1000 && r.y + r.h <= 1000);
});

test("CAMO-7 坏值不产生 NaN / 负数 / 0 宽高", () => {
  const r = O.overlayRect({ bx: NaN, by: "x", bw: -1, bh: 0 }, 1920, 1080);
  assert.ok(Number.isInteger(r.x) && Number.isInteger(r.y));
  assert.ok(r.w > 0 && r.h > 0);
  assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 1920 && r.y + r.h <= 1080);
  const r2 = O.overlayRect({}, 0, 0);
  assert.ok(r2.w > 0 && r2.h > 0, '画布退化到 1x1 仍有正尺寸');
  assert.ok(r2.x >= 0 && r2.y >= 0 && r2.x + r2.w <= 1 && r2.y + r2.h <= 1,
    '退化画布也不越界');
});

/* ---------- 居中裁切 ---------- */
test("CAMO-8 coverCrop：4:3 源裁成 16:9 裁上下不拉伸", () => {
  const c = O.coverCrop(640, 480, 16 / 9);
  /* 源比目标更方（1.33 < 1.78）→ 保留全宽、裁掉上下。 */
  assert.equal(c.sw, 640);
  assert.ok(Math.abs(c.sw / c.sh - 16 / 9) < 0.01);
  assert.equal(c.sx, 0);
  assert.equal(c.sy, Math.round((480 - c.sh) / 2));
});

test("CAMO-9 coverCrop：16:9 源裁成 1:1 裁左右", () => {
  const c = O.coverCrop(1280, 720, 1);
  /* 源比目标更宽（1.78 > 1）→ 保留全高、裁掉左右。 */
  assert.equal(c.sh, 720);
  assert.ok(Math.abs(c.sw / c.sh - 1) < 0.02);
  assert.equal(c.sx, Math.round((1280 - c.sw) / 2));
  assert.equal(c.sy, 0);
});

test("CAMO-10 coverCrop 坏值安全", () => {
  const c = O.coverCrop(0, 0, NaN);
  assert.ok(c.sw > 0 && c.sh > 0 && c.sx >= 0 && c.sy >= 0);
});

/* ---------- 圆角 ---------- */
test("CAMO-11 圆角：circle 画圆、square 直角、round 小圆角", () => {
  assert.equal(O.cornerRadius("circle", 100, 200), 50);   // 取短边一半
  assert.equal(O.cornerRadius("square", 100, 200), 0);
  const r = O.cornerRadius("round", 100, 200);
  assert.ok(r >= 2 && r < 50);
});
