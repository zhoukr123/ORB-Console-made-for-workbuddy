/* vault 绘图模型 key 单测：独立字段 d.image、primary/backup 槽位隔离、
 * 与 vision/search 互不干扰、不导出列表类方法。
 * 独立运行：node --test test/vaultImageKey.test.mjs */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const Module = require("node:module");
const here = path.dirname(fileURLToPath(import.meta.url));
const vaultPath = path.resolve(here, "../desktop/vault.js");

const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(String(s), "utf8"),
  decryptString: (b) => Buffer.from(b).toString("utf8"),
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") return { safeStorage: fakeSafeStorage };
  return originalLoad.call(this, request, parent, isMain);
};
/* 全程保持拦截：vault 的 cryptoApi() 在每次 read/write 时才 require("electron")，
   中途恢复 Module._load 会让写入拿不到假 safeStorage。 */
const vault = require(vaultPath);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orb-vault-image-"));
let seq = 0;
function useFile() {
  const f = path.join(tmpDir, "vault-" + ++seq + ".bin");
  vault.init({ file: () => f, log: () => {} });
  return f;
}
after(() => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {} });

test("IK-1 绘图 key 独立字段，默认空", () => {
  const f = useFile();
  assert.equal(vault.getImageKey("primary"), "");
  assert.equal(vault.hasImageKey("primary"), false);
  assert.equal(vault.getImageKey("backup"), "");
  // 触发一次写入后再看库结构：image 是独立字段，不与 vision/search 混用
  vault.setImageKey("primary", "sk-x");
  const raw = JSON.parse(Buffer.from(fs.readFileSync(f, "utf8"), "base64").toString("utf8"));
  assert.equal(typeof raw.image, "object");
  assert.equal(raw.image.primary, "sk-x");
});

test("IK-2 primary/backup 槽位隔离", () => {
  useFile();
  assert.equal(vault.setImageKey("primary", "sk-cogview").ok, true);
  assert.equal(vault.setImageKey("backup", "sk-kolors").ok, true);
  assert.equal(vault.getImageKey("primary"), "sk-cogview");
  assert.equal(vault.getImageKey("backup"), "sk-kolors");
  // 清一个不动另一个
  assert.equal(vault.setImageKey("primary", "").ok, true);
  assert.equal(vault.getImageKey("primary"), "");
  assert.equal(vault.getImageKey("backup"), "sk-kolors");
});

test("IK-3 与 vision/search key 互不干扰", () => {
  const f = useFile();
  vault.setVisionKey("primary", "sk-vision");
  vault.setSearchKey("sk-search");
  vault.setImageKey("primary", "sk-image");
  assert.equal(vault.getVisionKey("primary"), "sk-vision");
  assert.equal(vault.getSearchKey(), "sk-search");
  assert.equal(vault.getImageKey("primary"), "sk-image");
  const raw = JSON.parse(Buffer.from(fs.readFileSync(f, "utf8"), "base64").toString("utf8"));
  assert.equal(raw.vision.primary, "sk-vision");
  assert.equal(raw.search, "sk-search");
  assert.equal(raw.image.primary, "sk-image");
});

test("IK-4 未知槽位被拒", () => {
  useFile();
  const r = vault.setImageKey("evil", "sk-x");
  assert.equal(r.ok, false);
  assert.match(r.error, /未知槽位/);
});

test("IK-5 不导出 key 列表方法（防整库倒给渲染层）", () => {
  /* listSites / _read 是站点库与自检既有接口，不针对 key；
     这里只拦「把 key 批量倒出来」的新方法。 */
  const exported = Object.keys(vault);
  assert.ok(!exported.some((k) => /(list|dump|all).*key|key.*(list|dump|all)/i.test(k)),
    "不得导出 key 列表类方法: " + exported.join(","));
  assert.equal(typeof vault.getImageKey, "function");
  assert.equal(typeof vault.hasImageKey, "function");
  assert.equal(typeof vault.setImageKey, "function");
});
