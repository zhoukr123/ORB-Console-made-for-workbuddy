/* dshAdapter 单测：来源解析 / 纯 Node 解包 / 转译 / 端到端安装（mock fetch）。
 * 全部离线可跑，不依赖网络与 DSH CLI。 */
import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  resolveDshSource, extractTarGz, translateDshManifest, installDshPlugin,
  writePersistedDsh, readPersistedDsh, DSH_STORE_FILE,
  parseDshCliList, probeDshCli, installFromDshLocalDir,
} from "../dshAdapter.mjs";
import { fetchDshCatalog, mergeDshCatalog } from "../pluginMarket.mjs";
import { createPluginHost, createArtifactGate, installManifest } from "../pluginEcosystem.mjs";

/* ---- 测试用 tar.gz 构造（只填 extractTarGz 会读的字段，不校验 checksum） ---- */
function tarHeader(name, size) {
  const b = Buffer.alloc(512, 0);
  b.write(name, 0, 100, "utf8");
  b.write("0000644\0", 100, 8, "ascii");
  b.write("0000000\0", 108, 8, "ascii");
  b.write("0000000\0", 116, 8, "ascii");
  b.write(size.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
  b.write("00000000000\0", 136, 12, "ascii");
  b.write("        ", 148, 8, "ascii");
  b.write("0", 156, 1, "ascii");
  b.write("ustar\0", 257, 6, "ascii");
  b.write("00", 263, 2, "ascii");
  return b;
}
function makeTarGz(files) {
  const parts = [];
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, "utf8");
    parts.push(tarHeader(name, data.length));
    parts.push(data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) parts.push(Buffer.alloc(pad, 0));
  }
  parts.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(parts));
}
function mockFetchReturning(buffer) {
  return async () => ({ ok: true, arrayBuffer: async () => new Uint8Array(buffer).buffer });
}
function tmpDir() {
  const d = path.join(os.tmpdir(), "orb-dsh-test-" + Math.random().toString(36).slice(2));
  fs.mkdirSync(d, { recursive: true });
  return d;
}

test("resolveDshSource: github / npm / tarball，拒绝非精选主机", () => {
  assert.equal(resolveDshSource({ repo: "github.com/a/b" }).kind, "github");
  assert.equal(resolveDshSource({ npm: "some-pkg" }).kind, "npm");
  assert.equal(resolveDshSource({ tarball: "https://github.com/a/b/archive/x.tar.gz" }).kind, "url");
  assert.equal(resolveDshSource({}), null);
  assert.throws(() => resolveDshSource({ tarball: "https://evil.example.com/x.tgz" }), /source-host-not-allowed/);
});

test("extractTarGz: 解出文件内容，防目录穿越", () => {
  const gz = makeTarGz({ "plugin.json": '{"name":"x"}', "sub/SKILL.md": "hello" });
  const dir = tmpDir();
  extractTarGz(gz, dir);
  assert.equal(fs.readFileSync(path.join(dir, "plugin.json"), "utf8"), '{"name":"x"}');
  assert.equal(fs.readFileSync(path.join(dir, "sub", "SKILL.md"), "utf8"), "hello");
  const evil = makeTarGz({ "../evil.txt": "x" });
  assert.throws(() => extractTarGz(evil, tmpDir()), /path-traversal/);
});

test("translateDshManifest: skill / mcp / 主题丢弃", () => {
  const skill = translateDshManifest({ name: "s", category: "skill", description: "d" }, { skillMd: "md" });
  assert.equal(skill.manifest.category, "skill");
  assert.equal(skill.skillMd, "md");

  const mcp = translateDshManifest({ name: "c", mcpServers: { srv: { command: "x" } } });
  assert.ok(mcp.manifest.mcpServers && mcp.manifest.mcpServers.srv);

  const theme = translateDshManifest({ name: "t", themes: { a: 1 }, engines: { dsh: "0.2" } });
  assert.ok(theme.dropped.some((d) => d.feature === "themes"));
  assert.ok(theme.dropped.some((d) => d.feature === "engines"));
});

test("installDshPlugin: 拉包→转译→过闸门安装到注册表（mock fetch）", async () => {
  const gz = makeTarGz({
    "plugin.json": JSON.stringify({ name: "dsh-echo", version: "1.0.0", description: "echo skill", category: "skill" }),
    "SKILL.md": "# dsh-echo\n用一句话回显用户输入。",
  });
  const gate = createArtifactGate({ epochProvider: () => 7 });
  const host = createPluginHost({ artifactGate: gate, epochProvider: () => 7 });
  const entry = { name: "dsh-echo", id: "dsh-echo", marketplace: "dsh-market", ecosystem: "dsh", tarball: "https://github.com/t/dsh-echo/archive/refs/heads/main.tar.gz" };
  const res = await installDshPlugin(host, entry, { epoch: 7, approvedBy: "user:test", fetchImpl: mockFetchReturning(gz), cli: false });
  assert.equal(res.ok, true, JSON.stringify(res.plugins));
  const ids = host.list().plugins.map((p) => p.id);
  assert.ok(ids.includes("wb-skill-dsh-echo"), "应注册 skill：" + JSON.stringify(ids));
});

test("fetchDshCatalog: 注入 fetch 解析目录；全失败优雅降级", async () => {
  const ok = await fetchDshCatalog({
    fetchImpl: async () => ({ ok: true, json: async () => ({ plugins: [{ name: "pdf-tool", description: "x", repository: "github.com/a/b", version: "1.0.0" }] }) }),
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.entries.length, 1);
  assert.equal(ok.entries[0].ecosystem, "dsh");
  assert.equal(ok.entries[0].repo, "github.com/a/b");

  const off = await fetchDshCatalog({ fetchImpl: async () => { throw new Error("offline"); } });
  assert.equal(off.ok, false);
  assert.deepEqual(off.entries, []);
});

test("持久化往返：装完落盘，模拟桥重启读回后装回全新注册表", async () => {
  const gz = makeTarGz({
    "plugin.json": JSON.stringify({ name: "dsh-echo", version: "1.0.0", description: "echo skill", category: "skill" }),
    "SKILL.md": "# dsh-echo\n用一句话回显用户输入。",
  });
  const gate = createArtifactGate({ epochProvider: () => 7 });
  const host = createPluginHost({ artifactGate: gate, epochProvider: () => 7 });
  const dir = tmpDir();
  const entry = { name: "dsh-echo", id: "dsh-echo", marketplace: "dsh-market", ecosystem: "dsh", tarball: "https://github.com/t/dsh-echo/archive/refs/heads/main.tar.gz" };
  const res = await installDshPlugin(host, entry, {
    epoch: 7, approvedBy: "user:test", fetchImpl: mockFetchReturning(gz), persistDir: dir, cli: false,
  });
  assert.equal(res.ok, true);
  assert.equal(res.persisted.ok, true, JSON.stringify(res.persisted));

  const p = readPersistedDsh(dir);
  assert.equal(p.ok, true);
  assert.equal(p.name, "dsh-echo");
  assert.equal(p.approvedBy, "user:test");
  assert.ok(p.sourceHash.startsWith("sha256:"));
  assert.equal(p.manifest.category, "skill");

  /* 模拟桥重启：全新内存注册表，按台账 via:dsh 读回，走同一个 installManifest。 */
  const gate2 = createArtifactGate({ epochProvider: () => 7 });
  const host2 = createPluginHost({ artifactGate: gate2, epochProvider: () => 7 });
  const r2 = installManifest(
    host2,
    { manifest: p.manifest, skillMd: p.skillMd, hasScripts: p.hasScripts },
    { sourceHash: p.sourceHash, epoch: 7, approvedBy: p.approvedBy },
  );
  assert.equal(r2.ok, true, JSON.stringify(r2.plugins));
  assert.ok(host2.list().plugins.some((x) => x.id === "wb-skill-dsh-echo"), "重启后应装回 skill");
});

test("持久化文件被篡改 / 缺失一律 fail-closed，不装回", () => {
  const dir = tmpDir();
  assert.equal(readPersistedDsh(dir).ok, false, "缺文件应拒绝");
  assert.equal(writePersistedDsh("", { manifest: { name: "x" } }).ok, false, "无目录应拒绝");
  assert.equal(writePersistedDsh(dir, {}).ok, false, "无 manifest 应拒绝");
  const ok = writePersistedDsh(dir, { manifest: { name: "x" }, sourceHash: "sha256:1" });
  assert.equal(ok.ok, true);
  fs.writeFileSync(path.join(dir, DSH_STORE_FILE), JSON.stringify({ version: 99, manifest: { name: "x" } }));
  assert.equal(readPersistedDsh(dir).ok, false, "版本不符应拒绝");
  fs.writeFileSync(path.join(dir, DSH_STORE_FILE), "not-json");
  assert.equal(readPersistedDsh(dir).ok, false, "坏 JSON 应拒绝");
});

test("parseDshCliList: JSON 数组 / 包装对象 / 表格文本都归一", () => {
  const json = parseDshCliList('[{"name":"pdf-tool","version":"1.2.0","path":"/p/pdf","source":"dsh-market"}]');
  assert.equal(json.length, 1);
  assert.equal(json[0].dir, "/p/pdf");
  assert.equal(json[0].version, "1.2.0");

  const wrapped = parseDshCliList('{"plugins":[{"id":"a","installLocation":"C:/dsh/a"},{"id":"b"}]}');
  assert.equal(wrapped.length, 2);
  assert.equal(wrapped[0].dir, "C:/dsh/a");
  assert.equal(wrapped[1].dir, "");

  const table = parseDshCliList("NAME  VERSION  PATH\n"
    + "pdf-tool  1.2.0  /p/pdf\n"
    + "✓ echo@2.0.0\t/p/echo\n"
    + "----------\n\n");
  assert.equal(table.length, 2);
  assert.equal(table[0].name, "pdf-tool");
  assert.equal(table[0].dir, "/p/pdf");
  assert.equal(table[1].name, "echo");
  assert.equal(table[1].version, "2.0.0");
  assert.equal(table[1].dir, "/p/echo");

  assert.deepEqual(parseDshCliList(""), []);
  assert.deepEqual(parseDshCliList("garbage-not-a-list"), []);
});

test("probeDshCli: CLI 不存在时优雅降级，不抛异常", async () => {
  const r = await probeDshCli({ force: true, cmd: ["orb-no-such-dsh-cli-xyz", "--list"], timeoutMs: 1000 });
  assert.equal(r.ok, false);
  assert.deepEqual(r.rows, []);
  assert.match(r.reason, /not-installed|ENOENT|spawn/i);
});

test("CLI 通道：注入已安装目录，installDshPlugin 优先本地目录且不联网", async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({
    name: "cli-skill", version: "1.0.0", description: "cli skill", category: "skill",
  }));
  fs.writeFileSync(path.join(dir, "SKILL.md"), "# cli-skill\n本地目录装的。");
  const gate = createArtifactGate({ epochProvider: () => 7 });
  const host = createPluginHost({ artifactGate: gate, epochProvider: () => 7 });
  const entry = { name: "cli-skill", id: "cli-skill", marketplace: "dsh-market", ecosystem: "dsh" };
  const res = await installDshPlugin(host, entry, {
    epoch: 7, approvedBy: "user:test",
    cliRows: [{ name: "cli-skill", version: "1.0.0", dir }],
    fetchImpl: async () => { throw new Error("不该联网"); },
  });
  assert.equal(res.ok, true, JSON.stringify(res.plugins));
  assert.equal(res.viaCli, true);
  assert.ok(host.list().plugins.some((p) => p.id === "wb-skill-cli-skill"));

  const missing = await installFromDshLocalDir(host, path.join(dir, "nope"), { epoch: 7 });
  assert.equal(missing.ok, false);
  assert.equal(missing.error, "cli-dir-missing");
});

test("mergeDshCatalog: 合并实时目录，补真实数量并清掉过时提示", () => {
  const idx = { ok: true, marketplaces: [{ name: "dsh-market", count: 0, ecosystem: "dsh", remote: true }], plugins: [], warnings: ["DSH 市场 dsh-market 为远程源（无本地索引），仅列出、不计入收录"] };
  const dsh = {
    ok: true,
    entries: [
      { key: "dsh-market:a", name: "a", marketplace: "dsh-market", ecosystem: "dsh", hasSource: false },
      { key: "dsh-market:b", name: "b", marketplace: "dsh-market", ecosystem: "dsh", hasSource: false },
    ],
  };
  const out = mergeDshCatalog(idx, dsh);
  assert.equal(out.marketplaces[0].count, 2);
  assert.equal(out.plugins.length, 2);
  assert.ok(!out.warnings.some((w) => /dsh-market 为远程源/.test(w)));
});
