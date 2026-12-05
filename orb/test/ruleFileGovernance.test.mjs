import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CODE, isUnder, validateManifest, classifyPath, assertWritableTarget,
  fileFacts, snapshotFiles, stripVolatile, diffSnapshots, selfTest,
} from "../ruleFileGovernance.mjs";

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST = JSON.parse(await fs.readFile(path.join(ORB, "rule-file-manifest.json"), "utf8"));

const fakeFs = (files, mtimes = {}) => ({
  readFile: async (p) => {
    if (!(p in files)) { const e = new Error("missing"); e.code = "ENOENT"; throw e; }
    return Buffer.from(files[p]);
  },
  stat: async (p) => ({ mtimeMs: mtimes[p] ?? 1 }),
  now: () => 99,
});

test("规则守卫反例自检：该失败时必须失败", () => {
  const st = selfTest();
  assert.deepEqual([...st.failed], []);
  assert.equal(st.ok, true);
});

test("清单自检：共用源与挂载副本边界清楚，无绝对路径和 ..", () => {
  const v = validateManifest(MANIFEST);
  assert.deepEqual([...v.reasons], []);
  assert.equal(v.ok, true);
  assert.ok(v.manifest.sourcePaths.length >= 3);
  assert.ok(v.manifest.mountRoots.length >= 1);
  for (const p of [...v.manifest.sourcePaths, ...v.manifest.mountRoots]) {
    assert.equal(path.isAbsolute(p), false);
    assert.ok(!p.split("/").includes(".."));
  }
  assert.equal(isUnder("governance/mounts", "governance/mounts/rules/a.md"), true);
  assert.equal(isUnder("governance/mounts", "ruleCompliance.mjs"), false);
  assert.equal(validateManifest({ sourcePaths: ["a.md"], mountRoots: ["."] }).ok, false,
    "挂载根不能覆盖整棵源树");
});

test("写入闸门：共用源拒绝，挂载副本放行，越界拒绝", () => {
  assert.equal(classifyPath("ruleCompliance.mjs", MANIFEST), "source");
  assert.equal(classifyPath("governance/mounts/ruleCompliance.mjs", MANIFEST), "mount");
  assert.equal(classifyPath("../../outside.md", MANIFEST), "outside");
  const denied = assertWritableTarget({ path: "searchCredentials.mjs" }, MANIFEST);
  assert.equal(denied.ok, false);
  assert.equal(denied.code, CODE.SOURCE_WRITE_DENIED);
  assert.match(denied.note, /只读/);
  assert.equal(assertWritableTarget({ path: "governance/mounts/a.md" }, MANIFEST).ok, true);
  assert.equal(assertWritableTarget({ path: "../private/a.md" }, MANIFEST).code, CODE.MOUNT_OUTSIDE);
});

test("快照 diff：内容变、被 touch、丢失、多出都能抓到", async () => {
  const base = await snapshotFiles(["rules/a.md"], fakeFs({ "rules/a.md": "abc" }, { "rules/a.md": 10 }));
  const same = await snapshotFiles(["rules/a.md"], fakeFs({ "rules/a.md": "abc" }, { "rules/a.md": 10 }));
  assert.equal(diffSnapshots(base, same).ok, true);

  const changed = await snapshotFiles(["rules/a.md"], fakeFs({ "rules/a.md": "abd" }, { "rules/a.md": 10 }));
  assert.equal(diffSnapshots(base, changed).code, CODE.CHANGED);

  const touched = await snapshotFiles(["rules/a.md"], fakeFs({ "rules/a.md": "abc" }, { "rules/a.md": 11 }));
  assert.equal(diffSnapshots(base, touched).code, CODE.TOUCHED);
  assert.equal(diffSnapshots(base, touched, { checkTouched: false }).ok, true,
    "持久化基线跨机器不比 mtime，但进程内默认要比较");

  const missing = await snapshotFiles(["rules/a.md"], fakeFs({}));
  assert.equal(diffSnapshots(base, missing).code, CODE.MISSING);

  const added = await snapshotFiles(["rules/a.md", "rules/b.md"],
    fakeFs({ "rules/a.md": "abc", "rules/b.md": "xyz" }, { "rules/a.md": 10, "rules/b.md": 11 }));
  assert.equal(diffSnapshots(base, added).code, CODE.ADDED);
});

test("挂载副本工作流：只写副本时源快照无 diff", async () => {
  const source = { "repo/rules/a.md": "shared" };
  const before = await snapshotFiles(["repo/rules/a.md"], fakeFs(source));
  source["mounts/a.md"] = "edited";
  const after = await snapshotFiles(["repo/rules/a.md"], fakeFs(source));
  assert.equal(diffSnapshots(before, after).ok, true, "副本被写不应污染共用源");
  assert.equal(source["repo/rules/a.md"], "shared");
});

test("fileFacts：缺失文件返回 missing，其他错误 fail-closed 抛出", async () => {
  const missing = await fileFacts("rules/nope.md", fakeFs({}));
  assert.equal(missing.missing, true);
  await assert.rejects(fileFacts("rules/boom.md", {
    readFile: async () => { const e = new Error("boom"); e.code = "EACCES"; throw e; },
    stat: async () => ({ mtimeMs: 1 }),
  }), /boom/);
});

test("持久化基线：清单里的共用源都存在且哈希与基线一致", async () => {
  const cfg = validateManifest(MANIFEST).manifest;
  const baselinePath = path.join(ORB, cfg.baseline);
  const baseline = JSON.parse(await fs.readFile(baselinePath, "utf8"));
  const current = await snapshotFiles(
    cfg.sourcePaths.map((p) => path.join(ORB, p)),
    { readFile: fs.readFile, stat: fs.stat },
  );
  for (const f of current.files) assert.equal(f.missing, false, "共用源文件不能缺失: " + f.path);
  const d = diffSnapshots(stripVolatile(baseline), stripVolatile(current));
  assert.deepEqual([...d.changed], []);
  assert.deepEqual([...d.missing], []);
  assert.deepEqual([...d.added], []);
  assert.equal(d.ok, true);
});
