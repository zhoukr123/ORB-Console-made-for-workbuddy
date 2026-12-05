/* imageGen 双通道判定单测。独立运行：node --test test/imageGen.test.mjs */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as ig from "../imageGen.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(here, "..", f), "utf8");

const SLOT = { baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "cogview-3-flash" };
const BASE = { enabled: true, slot: SLOT, apiKey: "sk-test", prompt: "一只戴帽子的猫", size: "1024x1024" };

test("IG-1 默认关闭：enabled 非 true 一律拒绝，无外发", () => {
  for (const enabled of [false, undefined, null, 0, "true"]) {
    const r = ig.authorize({ ...BASE, enabled });
    assert.equal(r.ok, false);
    assert.equal(r.code, ig.CODE.DISABLED);
    assert.equal(r.audit.allowed, false);
  }
});

test("IG-2 放行：契约字段齐全", () => {
  const r = ig.authorize(BASE);
  assert.equal(r.ok, true);
  assert.equal(r.code, ig.CODE.OK);
  assert.equal(r.resolved.baseUrl, SLOT.baseUrl);
  assert.equal(r.resolved.model, SLOT.model);
  assert.equal(r.resolved.size, "1024x1024");
  assert.equal(r.audit.allowed, true);
  assert.equal(r.audit.fieldClass, "prompt");
  assert.equal(r.targetHost, "open.bigmodel.cn");
});

test("IG-3 协议闸：非 http(s) 拒绝", () => {
  for (const u of ["file:///etc/passwd", "javascript:alert(1)", "ftp://x", "not a url"]) {
    const r = ig.authorize({ ...BASE, slot: { ...SLOT, baseUrl: u } });
    assert.equal(r.ok, false);
    assert.equal(r.code, ig.CODE.BAD_SCHEME);
  }
});

test("IG-4 空 prompt / 缺 key / 缺配置", () => {
  assert.equal(ig.authorize({ ...BASE, prompt: "" }).code, ig.CODE.NO_PROMPT);
  assert.equal(ig.authorize({ ...BASE, apiKey: "" }).code, ig.CODE.NO_KEY);
  assert.equal(ig.authorize({ ...BASE, slot: {} }).code, ig.CODE.BAD_CONFIG);
});

test("IG-5 审计不落 prompt 原文", () => {
  const r = ig.authorize(BASE);
  const dump = JSON.stringify(r.audit);
  assert.equal(r.audit.rawOmitted, true);
  assert.ok(!dump.includes("戴帽子"), "审计事件不得含 prompt 原文");
  assert.ok(r.audit.promptLength > 0, "只保留长度");
});

test("IG-6 prompt 长度上限", () => {
  const r = ig.authorize({ ...BASE, prompt: "长".repeat(5000) });
  assert.ok(r.resolved.prompt.length <= 2000);
});

test("IG-7 尺寸白名单回落", () => {
  assert.equal(ig.normalizeSize("1024x1024"), "1024x1024");
  assert.equal(ig.normalizeSize("768x1344"), "768x1344");
  assert.equal(ig.normalizeSize("999x999"), "1024x1024");
  assert.equal(ig.requestBody({ model: "m", prompt: "p", size: "hack" }).size, "1024x1024");
});

test("IG-8 请求体只含模型字段", () => {
  const body = ig.requestBody({ model: "m", prompt: "p", size: "1024x1024", apiKey: "SECRET" });
  assert.deepEqual(Object.keys(body).sort(), ["model", "n", "prompt", "size"]);
  assert.ok(!JSON.stringify(body).includes("SECRET"));
});

test("IG-8b 文字分离：生图 prompt 自动要求不烧字（业界解法）", () => {
  const body = ig.requestBody({ model: "m", prompt: "一只猫，水彩风格", size: "1024x1024" });
  assert.match(body.prompt, /Avoid rendering any text/i);
  assert.match(body.prompt, /一只猫/, "原始画面描述要保留");
  // 已经声明无字的不重复叠加
  const already = ig.separateText("a poster, no text please");
  assert.ok(!/Avoid rendering any text/i.test(already));
  // 明确要中文的也保留原意图（是否烧字由提示词引导，不强行改语义）
  assert.match(ig.separateText("海报上有中文"), /海报上有中文/);
});

test("IG-9 诚实标记：双通道不互相污染", () => {
  assert.equal(ig.IMAGE_FIDELITY.generativeModel, true);
  assert.equal(ig.IMAGE_FIDELITY.outbound, 1);
  assert.equal(ig.IMAGE_FIDELITY.modelCalls, 1);
  assert.equal(ig.IMAGE_FIDELITY.writes, 0, "仍不落盘：只回 base64");
  assert.equal(ig.DRAW_FIDELITY.generativeModel, false);
  assert.equal(ig.DRAW_FIDELITY.outbound, 0);
  assert.equal(ig.DRAW_FIDELITY.modelCalls, 0);
});

test("IG-10 分流：美术走生图，数据走确定性，拿不准走确定性", () => {
  assert.equal(ig.suggestChannel("帮我画一张海报"), ig.CHANNEL.IMAGE);
  assert.equal(ig.suggestChannel("生成一张插画壁纸"), ig.CHANNEL.IMAGE);
  assert.equal(ig.suggestChannel("把这三组数据画个柱状图"), ig.CHANNEL.DRAW);
  assert.equal(ig.suggestChannel("画个流程图"), ig.CHANNEL.DRAW);
  assert.equal(ig.suggestChannel("随便弄个东西"), ig.CHANNEL.DRAW);
});

test("IG-11 selfTest 全过", () => {
  const r = ig.selfTest();
  assert.equal(r.ok, true, JSON.stringify(r.results.filter((x) => !x.ok)));
});

test("IG-12 桥接线：端点真接了双通道判定与诚实契约", () => {
  const bridge = read("bridge.mjs");
  assert.match(bridge, /import \* as imageGen from "\.\/imageGen\.mjs"/);
  assert.match(bridge, /url\.pathname === "\/api\/companion\/image-gen"/, "生图端点存在");
  assert.match(bridge, /imageGen\.authorize\(/, "端点真调用了准入判定");
  assert.match(bridge, /imageGen\.requestBody\(/, "请求体由模块构造（不含 key）");
  assert.match(bridge, /imageGen\.IMAGE_FIDELITY/, "诚实标记来自模块");
  assert.match(bridge, /\/images\/generations/, "走标准生图路径");
  assert.match(bridge, /outbound\.image allowed=/, "外传审计有落痕");
  /* 确定性端点契约不能被生图改动污染 */
  assert.match(bridge, /fidelity: "deterministic-render"/);
  assert.match(bridge, /writes: 0, outbound: 0, modelCalls: 0/);
});
