import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CODE, validateSkillMd, validateDescriptor, versionDiff, selfTest,
} from "../descriptorSpec.mjs";
import { createPluginHost } from "../pluginHost.mjs";

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => fs.readFileSync(path.join(ORB, name), "utf8");

const good = () => ({
  id: "pdf.summary",
  whenToUse: "当用户提供本地 PDF 且明确要求逐页摘要时启用",
  counterExample: "用户只是问 PDF 格式 definition，不要自动打开或摘要文件",
  version: "1.0.0",
  supersedes: [],
});

const skillMd = [
  "---",
  "name: pdf-summary",
  "description: 本地 PDF 逐页摘要",
  "---",
  "# PDF 摘要",
  "按页输出摘要，不联网。",
].join("\n");

test("反例自检：坏样本必须被拒，好样本必须通过", () => {
  const st = selfTest();
  assert.deepEqual([...st.failed], []);
  assert.equal(st.ok, true);
});

test("descriptor：缺 whenToUse / 泛用途 / 缺反例一律拒", () => {
  assert.equal(validateDescriptor(good()).ok, true);
  assert.equal(validateDescriptor({ ...good(), whenToUse: "" }).code, CODE.MISSING_WHEN);
  assert.equal(
    validateDescriptor({ ...good(), whenToUse: "通用写作助手，处理各种任务" }).code,
    CODE.VAGUE_WHEN,
  );
  assert.equal(validateDescriptor({ ...good(), counterExample: "无" }).code, CODE.MISSING_COUNTER);
});

test("descriptor：版本链缺失与坏版本号被拒，指纹稳定", () => {
  assert.equal(validateDescriptor({ ...good(), version: "latest" }).code, CODE.BAD_VERSION);
  assert.equal(validateDescriptor({ ...good(), supersedes: "1.0.0" }).code, CODE.BAD_VERSION_CHAIN);
  const a = validateDescriptor(good());
  const b = validateDescriptor(good());
  assert.equal(a.fingerprint, b.fingerprint, "同输入指纹必须确定");
  assert.equal(validateDescriptor({ ...good(), id: "BAD ID" }).code, CODE.BAD_DESCRIPTOR);
});

test("SKILL.md 形态：frontmatter + 正文合格；裸文本 / 脚本块拒绝", () => {
  const ok = validateSkillMd(skillMd);
  assert.equal(ok.ok, true);
  assert.ok(ok.fingerprint);
  assert.equal(validateSkillMd("hello").code, CODE.BAD_SKILL_MD);
  assert.equal(validateSkillMd(skillMd.replace("按页输出摘要", "<script>evil()</script>")).code, CODE.BAD_SKILL_MD);
  assert.equal(validateSkillMd(skillMd.replace("description: 本地 PDF 逐页摘要", "title: x")).code, CODE.BAD_SKILL_MD);
  assert.equal(validateDescriptor({ ...good(), skillMd }).ok, true);
});

test("版本差异：改动能被查出，不再出现共用人跟着变却没人知道", () => {
  const clean = versionDiff(good(), good());
  assert.equal(clean.ok, true);
  assert.deepEqual([...clean.changed], []);
  const changed = versionDiff(good(), { ...good(), version: "1.1.0", counterExample: "另一个反例" });
  assert.equal(changed.ok, false);
  assert.ok(changed.changed.includes("version"));
  assert.ok(changed.changed.includes("counterExample"));
  assert.equal(changed.to, "1.1.0");
});

test("注册闸门：strict 模式拒不合规 descriptor；默认模式不打断存量", () => {
  const strict = createPluginHost({ requireDescriptorSpec: true });
  const plugin = { id: "x1", level: "A", run: () => ({ ok: true }) };
  const denied = strict.register(plugin);
  assert.equal(denied.ok, false);
  assert.match(denied.error, /^descriptor:missing-when-to-use$/);

  const withSpec = strict.register({ ...plugin, id: "x2", descriptor: good() });
  assert.equal(withSpec.ok, true);
  assert.equal(createPluginHost().register({ ...plugin, id: "x3" }).ok, true);
});

test("桥接线：descriptor 校验与版本 diff 都可经 ops 调用", () => {
  const bridge = read("bridge.mjs");
  assert.match(bridge, /import \{ validateDescriptor, validateSkillMd, versionDiff \} from "\.\/descriptorSpec\.mjs"/);
  assert.match(bridge, /case "descriptor\.validate": out\.data = validateDescriptor/);
  assert.match(bridge, /case "descriptor\.skill\.validate": out\.data = validateSkillMd/);
  assert.match(bridge, /case "descriptor\.diff": out\.data = versionDiff/);
  const pack = read("pack.cjs");
  assert.match(pack, /descriptorSpec\.mjs/);
});
