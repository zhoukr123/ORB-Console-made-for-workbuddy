/* characterLive2d.test.mjs — Live2D 只做接口契约，不碰 SDK / 不渲染（2026-11-21）
 *
 * 用户口径延续 VRM：「只做接口契约」。Live2D 官方 Cubism SDK 需要逐作品授权，
 * ORB 不能内嵌；所以这一层只做四件事，测试也只锁这四件 + 安全边界：
 *   ① 认得出 Live2D 包（renderer=live2d + .model3.json 描述 + .moc3 二进制魔数），认得出假包；
 *   ② model3.json 必须是合法 JSON，moc3 必须过 MOC3 魔数；
 *   ③ 体积分档复用 VRM 那一档（模型 64MB / 整包 96MB），纯图片包不顺带放宽；
 *   ④ 接上已有的两条显示通道（base 占位 / external 写帧），不引任何 2D/3D 引擎。
 *
 * 反向断言：角色包链路里不许出现 Cubism SDK / pixi-live2d / three / WebGL。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  RENDERER, MODEL_KEYS, LIMITS, DENY,
  parseManifest, checkEntry, checkPack, looksLikeMoc3, summaryOf,
  parseModel3Refs, detectVrmVersion,
} from "../characterPack.mjs";
import { createCharacterStore } from "../characterStore.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const CLOCK = () => 1_700_000_000_000;
const MB = 1024 * 1024;

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

/* 最小合法 moc3 头：Cubism 核心二进制前 4 字节是 ASCII "MOC3" */
function moc3(size = 64) {
  const b = Buffer.alloc(Math.max(4, size));
  b.write("MOC3", 0, "latin1");
  return b;
}
/* 默认不引用贴图，保持既有测试的夹具简单；资源完整性由专门的 L2-16 组覆盖。 */
const model3Json = (refs = {}) => Buffer.from(JSON.stringify({
  FileReferences: Object.assign({ Moc: "avatar.moc3" }, refs),
}), "utf8");

function manifest(over = {}) {
  return JSON.stringify(Object.assign({
    schema: "orb-character/1",
    id: "live2d-test",
    name: "Live2D 测试角色",
    renderer: "live2d",
    model: "avatar.model3.json",
    moc: "avatar.moc3",
    base: "face.png",
  }, over));
}

function tmpStore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "orb-char-live2d-"));
  return { store: createCharacterStore({ root, clock: CLOCK }), root };
}

/* ---------- 魔数 ---------- */

test("L2-1 looksLikeMoc3 只认 MOC3 魔数，其余一律不认", () => {
  assert.equal(looksLikeMoc3(moc3()), true);
  assert.equal(looksLikeMoc3(PNG), false);
  assert.equal(looksLikeMoc3(Buffer.from("MOC3")), true, "只要 4 字节也算");
  assert.equal(looksLikeMoc3(Buffer.from("MOC")), false, "太短不算");
  assert.equal(looksLikeMoc3(Buffer.alloc(0)), false);
  assert.equal(looksLikeMoc3("MOC3"), false, "不是 Buffer 不算");
  assert.equal(looksLikeMoc3(null), false);
});

/* ---------- 扩展名分档 ---------- */

test("L2-2 MODEL_KEYS 覆盖 vrm / moc3 / model3.json", () => {
  assert.ok(MODEL_KEYS.includes(".vrm"));
  assert.ok(MODEL_KEYS.includes(".moc3"));
  assert.ok(MODEL_KEYS.includes(".model3.json"));
  assert.equal(checkEntry("avatar.moc3", 1024).kind, "model");
  assert.equal(checkEntry("avatar.model3.json", 1024).kind, "manifest");
});

/* ---------- 清单规则 ---------- */

test("L2-3 live2d 档位：model(.model3.json) + moc(.moc3) + base → 通过", () => {
  const r = parseManifest(manifest());
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.manifest.renderer, RENDERER.LIVE2D);
  assert.equal(r.manifest.model, "avatar.model3.json");
  assert.equal(r.manifest.moc, "avatar.moc3");
  assert.equal(summaryOf(r.manifest).moc, true);
});

test("L2-4 live2d 声明 external 就得到写帧通道", () => {
  const r = parseManifest(manifest({ base: "", external: { pattern: "l2d-*.png", fps: 24 } }));
  assert.equal(r.ok, true, r.reason);
  assert.ok(r.manifest.external);
  assert.equal(r.manifest.external.pattern, "l2d-*.png");
  assert.equal(r.manifest.external.fps, 24);
});

test("L2-5 live2d 既没 base 也没 external → 拒，理由点明不自带 SDK", () => {
  const r = parseManifest(manifest({ base: "" }));
  assert.equal(r.ok, false);
  assert.equal(r.code, DENY.NO_ENTRY);
  assert.ok(r.reason.includes("SDK"), "理由要说清 ORB 不渲染模型：" + r.reason);
});

test("L2-6 live2d 必填 model + moc；model 必须是 .model3.json，moc 必须是 .moc3", () => {
  const noModel = parseManifest(manifest({ model: null }));
  assert.equal(noModel.ok, false);
  assert.equal(noModel.code, DENY.BAD_FIELD);

  const noMoc = parseManifest(manifest({ moc: null }));
  assert.equal(noMoc.ok, false);
  assert.equal(noMoc.code, DENY.BAD_FIELD);

  const badModel = parseManifest(manifest({ model: "avatar.vrm" }));
  assert.equal(badModel.ok, false);
  assert.equal(badModel.code, DENY.BAD_EXT);

  const badMoc = parseManifest(manifest({ moc: "avatar.glb" }));
  assert.equal(badMoc.ok, false);
  assert.equal(badMoc.code, DENY.BAD_EXT);
});

test("L2-7 model / moc 路径不安全直接拒", () => {
  for (const bad of ["../avatar.model3.json", "/etc/avatar.model3.json", ".hidden/a.model3.json"]) {
    assert.equal(parseManifest(manifest({ model: bad })).ok, false, bad);
  }
  for (const bad of ["../avatar.moc3", "/etc/avatar.moc3", ".hidden/a.moc3"]) {
    assert.equal(parseManifest(manifest({ moc: bad })).ok, false, bad);
  }
});

test("L2-8 moc 只允许 live2d 档；别的档位带 moc 被拒", () => {
  const r = parseManifest(manifest({ renderer: "static", model: null, moc: "avatar.moc3", base: "face.png" }));
  assert.equal(r.ok, false);
  assert.equal(r.code, DENY.BAD_FIELD);
});

/* ---------- 体积分档 ---------- */

test("L2-9 模型体积走高档，图片仍受 8MB 限制", () => {
  assert.equal(checkEntry("avatar.moc3", 30 * MB).ok, true, "模型该走自己那一档");
  assert.equal(checkEntry("face.png", 30 * MB).code, DENY.TOO_BIG);
  assert.equal(checkEntry("avatar.moc3", LIMITS.maxModelBytes + 1).code, DENY.TOO_BIG);
});

/* ---------- 许可证声明 ---------- */

test("L2-10 license 只做契约记录，枚举内的保留、未知值丢弃", () => {
  const r = parseManifest(manifest({
    license: {
      avatarPermission: "everyone",
      commercialUsage: "personalNonProfit",
      creditNotation: "required",
      allowRedistribution: "required",
      modification: "allowModification",
      unknownField: "xxx",
      otherLicenseUrl: "https://example.com/license",
    },
  }));
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.manifest.license.avatarPermission, "everyone");
  assert.equal(r.manifest.license.commercialUsage, "personalNonProfit");
  assert.equal(r.manifest.license.modification, "allowModification");
  assert.equal(r.manifest.license.unknownField, undefined, "未知字段丢弃");
  assert.equal(summaryOf(r.manifest).license, true);
});

/* ---------- 落地与校验 ---------- */

test("L2-11 完整 Live2D 包能装；清单 / moc 都能读回", () => {
  const { store } = tmpStore();
  const res = store.install({
    files: [
      { path: "character.json", data: Buffer.from(manifest()) },
      { path: "avatar.model3.json", data: model3Json() },
      { path: "avatar.moc3", data: moc3(2048) },
      { path: "face.png", data: PNG },
    ],
  });
  assert.equal(res.ok, true, res.reason);
  const m = store.get(res.id);
  assert.equal(m.renderer, RENDERER.LIVE2D);
  assert.equal(m.model, "avatar.model3.json");
  assert.equal(m.moc, "avatar.moc3");
});

test("L2-12 假 moc3（把图片改名）在 validate 就被拦下", () => {
  const { store } = tmpStore();
  const v = store.validate([
    { path: "character.json", data: Buffer.from(manifest()) },
    { path: "avatar.model3.json", data: model3Json() },
    { path: "avatar.moc3", data: PNG },
    { path: "face.png", data: PNG },
  ]);
  assert.equal(v.ok, false);
  assert.equal(v.code, DENY.BAD_EXT);
  assert.ok(v.reason.includes("MOC3"), v.reason);
});

test("L2-13 model3.json 不是合法 JSON 也被拒", () => {
  const { store } = tmpStore();
  const v = store.validate([
    { path: "character.json", data: Buffer.from(manifest()) },
    { path: "avatar.model3.json", data: Buffer.from("{not-json") },
    { path: "avatar.moc3", data: moc3(2048) },
    { path: "face.png", data: PNG },
  ]);
  assert.equal(v.ok, false);
  assert.ok(v.reason.includes("JSON"), v.reason);
});

test("L2-14 external + 真 moc3 → 写帧目录给得出来", () => {
  const { store } = tmpStore();
  const res = store.install({
    files: [
      { path: "character.json", data: Buffer.from(manifest({ base: "", external: { pattern: "f*.png" } })) },
      { path: "avatar.model3.json", data: model3Json() },
      { path: "avatar.moc3", data: moc3(2048) },
    ],
  });
  assert.equal(res.ok, true, res.reason);
  const dir = store.liveDir(res.id);
  assert.ok(dir && fs.existsSync(dir), "live2d + external 必须有写帧目录");
  assert.equal(store.latestFrame(res.id), null);
});

/* ---------- L2-16 资源完整性：市面主流包全是「入口 json + 一堆资源」 ---------- */

test("L2-16 parseModel3Refs：解析 Cubism 4 的 FileReferences（贴图/物理/动作/表情）", () => {
  const doc = {
    FileReferences: {
      Moc: "avatar.moc3",
      Textures: ["tex_00.png", "textures/tex_01.png"],
      Physics: "physics3.json",
      Pose: "pose3.json",
      Motions: { Idle: [{ File: "idle.motion3.json" }], Tap: [{ File: "tap.motion3.json" }] },
      Expressions: [{ File: "exp_happy.exp3.json" }],
    },
  };
  const r = parseModel3Refs(Buffer.from(JSON.stringify(doc)));
  assert.equal(r.ok, true);
  assert.deepEqual(r.refs, [
    "avatar.moc3", "tex_00.png", "textures/tex_01.png", "physics3.json", "pose3.json",
    "idle.motion3.json", "tap.motion3.json", "exp_happy.exp3.json",
  ]);
});

test("L2-17 parseModel3Refs：非法 JSON / 缺 FileReferences / 路径逃逸都拒", () => {
  assert.equal(parseModel3Refs(Buffer.from("{bad")).ok, false);
  assert.equal(parseModel3Refs(Buffer.from("[]")).ok, false);
  assert.equal(parseModel3Refs(Buffer.from("{}")).ok, false);
  const evil = parseModel3Refs(Buffer.from(JSON.stringify({
    FileReferences: { Moc: "avatar.moc3", Textures: ["../../secret.png"] },
  })));
  assert.equal(evil.ok, true);
  assert.equal(evil.refs.includes("../../secret.png"), false, "上跳路径不许进 refs");
});

test("L2-18 装包时缺贴图 → 直接拒绝，不留到 host 白屏", () => {
  const { store } = tmpStore();
  const res = store.install({
    files: [
      { path: "character.json", data: Buffer.from(manifest({ base: "", external: { pattern: "f*.png" } })) },
      { path: "avatar.model3.json", data: model3Json({ Textures: ["tex.png"] }) },
      { path: "avatar.moc3", data: moc3(2048) },
      /* 故意不给 tex.png */
    ],
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, DENY.MISSING_FILE);
  assert.match(res.reason, /tex\.png/);
});

test("L2-19 子目录下的 model3.json：引用按相对目录解析，齐全则通过", () => {
  const { store } = tmpStore();
  const mf = JSON.parse(manifest({ base: "", model: "model/avatar.model3.json", moc: "model/avatar.moc3", external: { pattern: "f*.png" } }));
  const res = store.install({
    files: [
      { path: "character.json", data: Buffer.from(JSON.stringify(mf)) },
      { path: "model/avatar.model3.json", data: model3Json({ Textures: ["tex.png"] }) },
      { path: "model/avatar.moc3", data: moc3(2048) },
      { path: "model/tex.png", data: PNG },
    ],
  });
  assert.equal(res.ok, true, res.reason);
  assert.equal(res.id, mf.id);
});

/* ---------- VRM 版本识别（宿主兼容性提示的数据源） ---------- */

function vrmBuffer(extensionsUsed) {
  /* 手搓最小 glTF 2.0 容器：12 字节头 + JSON chunk。 */
  const json = Buffer.from(JSON.stringify({ asset: { version: "2.0" }, extensionsUsed }), "utf8");
  const padded = Buffer.alloc(Math.ceil(json.length / 4) * 4, 0x20);
  json.copy(padded);
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0);   // glTF
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + padded.length, 8);
  const chunkHead = Buffer.alloc(8);
  chunkHead.writeUInt32LE(padded.length, 0);
  chunkHead.write("JSON", 4, "ascii");
  return Buffer.concat([head, chunkHead, padded]);
}

test("L2-20 detectVrmVersion：0.x / 1.0 / 未知三段识别", () => {
  assert.equal(detectVrmVersion(vrmBuffer(["VRM"])), "0.x");
  assert.equal(detectVrmVersion(vrmBuffer(["VRMC_vrm"])), "1.0");
  assert.equal(detectVrmVersion(vrmBuffer([])), "");
  assert.equal(detectVrmVersion(Buffer.from("not a vrm")), "");
});

test("L2-21 VRM 包装完能读回版本标记（面板提示宿主兼容性的依据）", () => {
  const { store } = tmpStore();
  const mf = JSON.stringify({
    schema: "orb-character/1", id: "vrm-ver-test", name: "版本测试",
    renderer: "vrm", model: "avatar.vrm", base: "face.png",
  });
  const res = store.install({
    files: [
      { path: "character.json", data: Buffer.from(mf) },
      { path: "avatar.vrm", data: vrmBuffer(["VRMC_vrm"]) },
      { path: "face.png", data: PNG },
    ],
  });
  assert.equal(res.ok, true, res.reason);
  const got = store.get(res.id);
  assert.equal(got.vrmVersion, "1.0", "回读清单应保留探测出的版本");
});

/* ---------- 反向断言 ---------- */

test("L2-15 反向锁：角色包链路里不许出现 Cubism SDK / three / WebGL", () => {
  const files = [
    "characterPack.mjs", "characterStore.mjs",
    "desktop/main.js", "desktop/ball.html", "desktop/companionMode.js",
  ];
  /* 只锁真实代码引用（import / require / 构造器调用），不锁注释里的自然语言 ——
     契约层注释本来就要写「不碰 Cubism SDK」，那不是引入依赖。 */
  const banned = [
    /(?:import|require)\s*\(?\s*["'][^"']*(?:pixi-live2d|cubism|live2d-widget|three)/i,
    /\bfrom\s+["'][^"']*(?:pixi-live2d|cubism|live2d-widget|three)["']/i,
    /new\s+WebGLRenderer\b/, /\bGLTFLoader\b/,
  ];
  for (const f of files) {
    const src = read(f);
    for (const re of banned) {
      assert.equal(re.test(src), false, f + " 里出现了 " + re + " —— 只做接口，不做渲染");
    }
  }
  assert.ok(!fs.existsSync(path.join(ROOT, "node_modules", "three")), "不许为了渲染引 three");
});
