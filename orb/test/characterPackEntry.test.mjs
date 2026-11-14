/* characterPackEntry.test.mjs — 角色包走插件市场那条入口时的判定
 *
 * 插件市场只有一条投递链路（选文件 / 选文件夹 / 拖入 都汇到同一个函数），角色包是
 * 插在它前面的一个分岔。这个分岔判错只有两种后果，必须都不发生：
 *   ① 把真插件包当角色包吞掉 —— 用户装不上插件，且报错全是角色包的词；
 *   ② 把真角色包推回插件链路 —— 报错变成"不认识这个包"，用户根本猜不到原因。
 * 所以这里测的不是"能不能装"，而是「分岔条件是否只认清单文件名」。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { namesHaveManifest, DENY } from "../characterPack.mjs";
import { zipNames, readZip, looksLikeZip } from "../pluginPack.mjs";
import { createCharacterStore } from "../characterStore.mjs";

/* ---------- 最小 zip 写入器（与 pluginPack.test.mjs 同款，只在测试里用） ---------- */
function makeZip(files, opt = {}) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(String(f.path), "utf8");
    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data), "utf8");
    const method = opt.deflate ? 8 : 0;
    const data = opt.deflate ? zlib.deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(raw.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    chunks.push(local, nameBuf, data);
    central.push(cen, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const cenBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cenBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, cenBuf, eocd]);
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

function charManifest(over = {}) {
  return JSON.stringify(Object.assign({
    schema: "orb-character/1",
    id: "entry-test",
    name: "入口测试角色",
    renderer: "static",
    base: "",
    expressions: { idle: "face.png" },
  }, over));
}

function tmpStore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "orb-char-entry-"));
  return { store: createCharacterStore({ root, clock: () => Date.now() }), root };
}

/* ---------- zipNames：只念名字，不解压 ---------- */

test("zipNames 与 readZip 给出同一批文件名（不压缩 / 压缩两种情况）", () => {
  const files = [
    { path: "character.json", data: charManifest() },
    { path: "face.png", data: PNG },
    { path: "sub/extra.gif", data: "GIF89a" },
  ];
  for (const deflate of [false, true]) {
    const buf = makeZip(files, { deflate });
    assert.ok(looksLikeZip(buf));
    const n = zipNames(buf);
    assert.equal(n.ok, true);
    assert.deepEqual(n.names, ["character.json", "face.png", "sub/extra.gif"]);
    const z = readZip(buf);
    assert.equal(z.ok, true);
    assert.deepEqual(z.entries.map((e) => e.path), n.names);
  }
});

test("zipNames 解压失败也不影响念名字：内容坏了照样能判类型", () => {
  /* 中央目录完好、数据区被搅坏 —— 真要解包会失败，但"是不是角色包"这个
     问题只需要文件名，所以这一步必须还能答上来。 */
  const buf = makeZip([{ path: "character.json", data: charManifest() }, { path: "a.png", data: PNG }]);
  const broken = Buffer.from(buf);
  broken.fill(0x00, 40, 80);
  const n = zipNames(broken);
  assert.equal(n.ok, true);
  assert.ok(n.names.includes("character.json"));
});

test("zipNames 对非 zip 老实说打不开，不抛", () => {
  for (const buf of [Buffer.from("not a zip at all, definitely"), Buffer.alloc(0)]) {
    const n = zipNames(buf);
    assert.equal(n.ok, false);
    assert.equal(n.names.length, 0);
    assert.ok(n.error);
  }
});

/* ---------- 分岔判据 ---------- */

test("namesHaveManifest 认两种约定清单名，且允许放在子目录里", () => {
  assert.equal(namesHaveManifest(["orb.character.json"]), true);
  assert.equal(namesHaveManifest(["character.json"]), true);
  assert.equal(namesHaveManifest(["myChar/character.json"]), true);
  assert.equal(namesHaveManifest(["myChar\\character.json"]), true);
  assert.equal(namesHaveManifest(["a/b/c/orb.character.json"]), true);
});

test("namesHaveManifest 不认插件包的典型文件名 —— 插件包绝不能被吞掉", () => {
  const pluginNames = [
    ["plugin.json", "index.js", "README.md"],
    ["SKILL.md"],
    ["manifest.json", "src/main.js"],
    ["plugin.json", "sub/character.json.bak"],
    ["character.jsonc", "plugin.json"],
    ["myplugin/plugin.json"],
  ];
  for (const names of pluginNames) {
    assert.equal(namesHaveManifest(names), false, names.join(","));
  }
});

test("namesHaveManifest 对空输入与脏输入返回 false，不抛", () => {
  for (const v of [null, undefined, [], "character.json", 42, [null, undefined, {}]]) {
    assert.equal(namesHaveManifest(v), false);
  }
});

/* ---------- 解包后的条目真的能过角色契约 ---------- */

test("角色包 zip 解出来的条目能过 validate，插件包 zip 不能", () => {
  const { store } = tmpStore();

  const charZip = makeZip([
    { path: "character.json", data: charManifest() },
    { path: "face.png", data: PNG },
  ], { deflate: true });
  const cz = readZip(charZip);
  assert.equal(cz.ok, true);
  const cv = store.validate(cz.entries);
  assert.equal(cv.ok, true, cv.reason);
  assert.equal(cv.manifest.id, "entry-test");

  const plugZip = makeZip([
    { path: "plugin.json", data: JSON.stringify({ name: "p" }) },
    { path: "index.js", data: "module.exports = {};" },
  ]);
  const pz = readZip(plugZip);
  assert.equal(pz.ok, true);
  /* 插件包带着 .js，角色契约会整包拒绝 —— 这正是主进程走不到 install 的原因 */
  const pv = store.validate(pz.entries);
  assert.equal(pv.ok, false);
  assert.equal(pv.code, DENY.SCRIPT);
});

test("validate 只校验不落盘：dryRun 之后磁盘上一个字节都没多", () => {
  const { store, root } = tmpStore();
  const before = fs.readdirSync(root).sort();
  const v = store.validate([
    { path: "character.json", data: Buffer.from(charManifest()) },
    { path: "face.png", data: PNG },
  ]);
  assert.equal(v.ok, true);
  assert.deepEqual(fs.readdirSync(root).sort(), before);
  assert.equal(store.activeId(), "orb-builtin");
  assert.equal(store.asset("entry-test", "face.png").ok, false);
});

test("带了清单但清单写坏的包：留在角色分岔里说清原因，不推回插件链路", () => {
  const { store } = tmpStore();
  const bad = makeZip([
    { path: "character.json", data: "{ this is not json" },
    { path: "face.png", data: PNG },
  ]);
  const z = readZip(bad);
  /* 名字上有清单 → 判为角色包，于是不会落回插件链路 */
  assert.equal(namesHaveManifest(z.entries.map((e) => e.path)), true);
  const v = store.validate(z.entries);
  assert.equal(v.ok, false);
  assert.equal(v.code, DENY.BAD_INPUT);
  assert.ok(v.reason.includes("JSON"));
});
