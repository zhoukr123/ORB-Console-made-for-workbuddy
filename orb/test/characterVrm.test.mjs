/* characterVrm.test.mjs — VRM 只做接口，不自己做（2026-11-14 用户口径）
 *
 * 用户原话：「vrm 也是只做接口，不自己做。」
 * 所以这一层能做的事只有三件，测试也只锁这三件 + 它们的安全边界：
 *   ① 认得出 VRM 包（清单 model 字段 + glTF 魔数），并且认得出假包；
 *   ② 给它单独的体积档（图片 8MB 卡不住 30MB 的模型，但不能连纯图片包一起放宽）；
 *   ③ 接上已经存在的两条显示通道（base 占位 / external 写帧），不引任何 3D 引擎。
 *
 * 反向断言同样重要：文件里不许出现 three / three-vrm / WebGL —— 一旦有人
 * 「顺手把渲染也做了」，这个模块的体积与崩溃面就都不再可控了。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  RENDERER, LIMITS, DENY, MODEL_KEYS,
  parseManifest, checkPack, checkEntry, looksLikeVrm, summaryOf,
} from "../characterPack.mjs";
import { createCharacterStore } from "../characterStore.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const CLOCK = () => 1_700_000_000_000;

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

/* 最小合法 glb 头：'glTF' + version 2 + total length */
function vrm(size = 64) {
  const b = Buffer.alloc(Math.max(12, size));
  b.write("glTF", 0, "latin1");
  b.writeUInt32LE(2, 4);
  b.writeUInt32LE(b.length, 8);
  return b;
}

function manifest(over = {}) {
  return JSON.stringify(Object.assign({
    schema: "orb-character/1",
    id: "vrm-test",
    name: "VRM 测试角色",
    renderer: "vrm",
    model: "avatar.vrm",
    base: "face.png",
  }, over));
}

function tmpStore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "orb-char-vrm-"));
  return { store: createCharacterStore({ root, clock: CLOCK }), root };
}

/* ---------- 魔数 ---------- */

test("VR-1 looksLikeVrm 只认 glTF 二进制头，其余一律不认", () => {
  assert.equal(looksLikeVrm(vrm()), true);
  assert.equal(looksLikeVrm(PNG), false);
  assert.equal(looksLikeVrm(Buffer.from("glTF")), false, "太短不算");
  assert.equal(looksLikeVrm(Buffer.alloc(0)), false);
  assert.equal(looksLikeVrm("glTF"), false, "不是 Buffer 不算");
  assert.equal(looksLikeVrm(null), false);
  /* 版本不是 2 的（比如某些自定义容器）也不认 —— 只做接口就要保守。 */
  const bad = vrm(); bad.writeUInt32LE(3, 4);
  assert.equal(looksLikeVrm(bad), false);
});

/* ---------- 清单规则 ---------- */

test("VR-2 vrm 档位：有 model + 有 base 占位 → 通过", () => {
  const r = parseManifest(manifest());
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.manifest.renderer, RENDERER.VRM);
  assert.equal(r.manifest.model, "avatar.vrm");
  assert.equal(r.manifest.external, null);
  assert.equal(summaryOf(r.manifest).model, true);
});

test("VR-3 vrm 档位：声明 external 就得到写帧通道（这是唯一能真显示模型的路）", () => {
  const r = parseManifest(manifest({ base: "", external: { pattern: "vrm-*.png", fps: 24 } }));
  assert.equal(r.ok, true, r.reason);
  assert.ok(r.manifest.external, "vrm + external 必须生成 external 约定");
  assert.equal(r.manifest.external.pattern, "vrm-*.png");
  assert.equal(r.manifest.external.fps, 24);
});

test("VR-4 vrm 档位但既没 base 也没 external → 拒，且理由要说清「不自带 3D 引擎」", () => {
  const r = parseManifest(manifest({ base: "" }));
  assert.equal(r.ok, false);
  assert.equal(r.code, DENY.NO_ENTRY);
  assert.ok(r.reason.includes("3D"), "理由必须点明 ORB 不渲染模型：" + r.reason);
});

test("VR-5 renderer 是 vrm 就必须给 model；给了 model 就必须是 vrm 档", () => {
  const a = parseManifest(manifest({ model: null }));
  assert.equal(a.ok, false);
  assert.equal(a.code, DENY.BAD_FIELD);

  const b = parseManifest(manifest({ renderer: "static" }));
  assert.equal(b.ok, false);
  assert.equal(b.code, DENY.BAD_FIELD);
  assert.ok(b.reason.includes("vrm"));
});

test("VR-6 model 只认 .vrm；路径不安全直接拒", () => {
  const a = parseManifest(manifest({ model: "avatar.glb" }));
  assert.equal(a.ok, false);
  assert.equal(a.code, DENY.BAD_EXT);
  assert.ok(a.reason.includes(MODEL_KEYS[0]));

  for (const bad of ["../avatar.vrm", "/etc/avatar.vrm", ".hidden/avatar.vrm", "avatar.vrm/../../x"]) {
    const r = parseManifest(manifest({ model: bad }));
    assert.equal(r.ok, false, bad + " 不该通过");
  }
});

/* ---------- 体积分档 ---------- */

test("VR-7 体积分档：模型 30MB 能过，图片 30MB 仍然被拒", () => {
  const bigModel = vrm(30 * 1024 * 1024);
  const r1 = checkEntry("avatar.vrm", bigModel.length);
  assert.equal(r1.ok, true, "模型该走自己那一档");
  assert.equal(r1.kind, "model");

  const r2 = checkEntry("face.png", 30 * 1024 * 1024);
  assert.equal(r2.ok, false);
  assert.equal(r2.code, DENY.TOO_BIG);

  /* 超过模型上限仍然拒 —— 分档不是免检。 */
  const r3 = checkEntry("avatar.vrm", LIMITS.maxModelBytes + 1);
  assert.equal(r3.ok, false);
  assert.equal(r3.code, DENY.TOO_BIG);
});

test("VR-8 整包上限只在真有模型时放宽：纯图片包不许跟着飘", () => {
  const imgs = [
    { path: "character.json", size: 1024 },
    { path: "a.png", size: 8 * 1024 * 1024 },
    { path: "b.png", size: 8 * 1024 * 1024 },
    { path: "c.png", size: 8 * 1024 * 1024 },
    { path: "d.png", size: 8 * 1024 * 1024 },
  ];
  const noModel = checkPack(imgs);
  assert.equal(noModel.ok, false, "纯图片包超过 24MB 必须拒");
  assert.equal(noModel.code, DENY.TOO_BIG);

  const withModel = checkPack([{ path: "avatar.vrm", size: 40 * 1024 * 1024 }, ...imgs.slice(0, 2)]);
  assert.equal(withModel.ok, true, withModel.reason);
  assert.equal(withModel.hasModel, true);
});

test("VR-9 .vrm 不属于可执行内容，别被 FORBIDDEN_EXT 顺手误杀", () => {
  const r = checkEntry("avatar.vrm", 1024);
  assert.equal(r.ok, true);
  assert.notEqual(r.code, DENY.SCRIPT);
});

/* ---------- 落地与通道 ---------- */

test("VR-10 装了 VRM 包之后：清单读得回来，写帧目录给得出来", () => {
  const { store } = tmpStore();
  const res = store.install({
    files: [
      { path: "character.json", data: Buffer.from(manifest({ base: "", external: { pattern: "f*.png" } })) },
      { path: "avatar.vrm", data: vrm(2048) },
    ],
  });
  assert.equal(res.ok, true, res.reason);

  const m = store.get(res.id);
  assert.equal(m.renderer, RENDERER.VRM);
  assert.equal(m.model, "avatar.vrm");
  assert.ok(m.external);

  const dir = store.liveDir(res.id);
  assert.ok(dir && fs.existsSync(dir), "VRM + external 必须有写帧目录");
  assert.equal(store.latestFrame(res.id), null, "还没人写帧时返回 null，由上层决定兜底");
});

test("VR-11 假模型（把图片改名成 .vrm）在 validate 这一步就被拦下", () => {
  const { store } = tmpStore();
  const v = store.validate([
    { path: "character.json", data: Buffer.from(manifest()) },
    { path: "avatar.vrm", data: PNG },             // 伪装
    { path: "face.png", data: PNG },
  ]);
  assert.equal(v.ok, false);
  assert.equal(v.code, DENY.BAD_EXT);
  assert.ok(v.reason.includes("魔数"), "理由要说清是按什么判的：" + v.reason);
});

test("VR-12 真模型能过 validate；纯图片包不给写帧目录", () => {
  const { store } = tmpStore();
  const v = store.validate([
    { path: "character.json", data: Buffer.from(manifest()) },
    { path: "avatar.vrm", data: vrm(4096) },
    { path: "face.png", data: PNG },
  ]);
  assert.equal(v.ok, true, v.reason);

  const plain = store.install({
    files: [
      { path: "character.json", data: Buffer.from(JSON.stringify({
        schema: "orb-character/1", id: "plain", name: "纯图", renderer: "static", base: "b.png",
      })) },
      { path: "b.png", data: PNG },
    ],
  });
  assert.equal(plain.ok, true, plain.reason);
  assert.equal(store.liveDir(plain.id), "", "静态包不该拿到一个永远不会有人写的目录");
});

/* ---------- 反向断言：不许偷偷把渲染也做了 ---------- */

test("VR-13 反向锁：角色包链路里不许出现 3D 引擎 / WebGL / 模型解析器", () => {
  const files = ["characterPack.mjs", "characterStore.mjs", "desktop/main.js", "desktop/ball.html"];
  const banned = [/three-vrm/i, /three\.module/i, /from\s+["']three["']/i, /WebGLRenderer/, /gltfLoader/i];
  /* 只扫"会真正引入引擎的代码"，不扫注释与字符串：
     main.js 的路由注释会写「pet_vrm.html（three-vrm 3D 桌宠）」来说明 pack 档走哪页，
     那是文档不是依赖。反向锁的意图是禁止角色包链路 import/require 3D 引擎，
     把注释里的技术名词也算命中，等于逼人不能写清楚路由规则。
     做法：逐行剥掉行注释与块注释、以及引号内的内容，再跑禁用词。 */
  const codeOnly = (src) => src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/.*$/gm, '$1 ')
    .replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""');
  for (const f of files) {
    const src = codeOnly(read(f));
    for (const re of banned) {
      assert.equal(re.test(src), false, f + " 里出现了 " + re + " —— VRM 只做接口，不做渲染");
    }
  }
  assert.ok(!fs.existsSync(path.join(ROOT, "node_modules", "three")), "不许为了 VRM 引 three");
});
