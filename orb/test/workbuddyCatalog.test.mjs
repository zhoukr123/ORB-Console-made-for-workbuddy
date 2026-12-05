/* WorkBuddy 当前模型目录解析测试（2026-12-05）。
 * 锁死这条根因修复：模型菜单必须跟随客户端产品配置，而不是旧 CLI 的 --help；
 * CLI 侧自定义模型（custom-local:* / tags:custom / models.json 裸 ID）不能混进内置下拉。 */
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readWorkbuddyCatalog, readCliCustomIds } from "../workbuddyCatalog.mjs";

const product = {
  models: [
    { id: "step-5", name: "Step-5", credits: "x0.33", supportsToolCall: true },
    { id: "glm-5.4", name: "GLM-5.4", credits: "x0.69", supportsToolCall: true },
    { id: "quick-answer", name: "Quick", supportsToolCall: false },
    { id: "custom-local:Qwen3.5", name: "Qwen3.5", supportsToolCall: true, tags: ["custom"] },
    { id: "glm-5.3-flashx", name: "glm-5.3-flashx", supportsToolCall: true, tags: ["custom"] },
    { id: "hunyuan-image-alpha", name: "Image", supportsToolCall: true, tags: ["text-to-image"] },
  ],
  modelTiers: [
    { enabled: true, modelIds: ["glm-5.4"], badge: { labelZh: "订阅优先" } },
  ],
};

function makeFs(files = {}) {
  return {
    readFileSync(p) {
      const key = String(p).replace(/\\/g, "/");
      if (!(key in files)) throw new Error("ENOENT " + key);
      return files[key];
    },
    readdirSync(dir) {
      const d = String(dir).replace(/\\/g, "/");
      return Object.keys(files)
        .filter((k) => k.startsWith(d + "/"))
        .map((k) => path.basename(k));
    },
    statSync(p) {
      return { mtimeMs: files[String(p).replace(/\\/g, "/")] ? 2 : 1 };
    },
  };
}

test("环境变量里的产品配置优先，Step-5 进来、旧模型与自定义模型被排除", () => {
  const env = {
    USERPROFILE: "C:/Users/u",
    ACC_PRODUCT_CONFIG_V3: JSON.stringify(product),
  };
  const files = { "C:/Users/u/.workbuddy/models.json": JSON.stringify([{ id: "glm-5.3-flashx" }]) };
  const cat = readWorkbuddyCatalog({ env, fs: makeFs(files), home: "C:/Users/u" });
  assert.ok(cat, "应解析到产品配置");
  assert.deepEqual(cat.models.map((m) => m.id), ["step-5", "glm-5.4"]);
  assert.equal(cat.models[0].credit, "×0.33");
  assert.equal(cat.models[1].credit, "×0.69 · 订阅优先");
  assert.match(cat.source, /^workbuddy-product-config:env:/);
  assert.equal(cat.models.length, 2, "产品配置没列的旧模型不再由静态表补回");
});

test("CLI models.json 裸 ID 单独可读，用于兜底 CLI --help 的过滤", () => {
  const ids = readCliCustomIds({
    env: { USERPROFILE: "C:/Users/u" },
    fs: makeFs({ "C:/Users/u/.workbuddy/models.json": JSON.stringify([{ id: "Sage-A1.5" }]) }),
    home: "C:/Users/u",
  });
  assert.deepEqual([...ids], ["Sage-A1.5", "custom-local:Sage-A1.5"]);
});

test("没有产品配置时返回 null，调用方回落 CLI --help / 静态表", () => {
  const cat = readWorkbuddyCatalog({
    env: { USERPROFILE: "C:/Users/u" },
    fs: makeFs({}),
    home: "C:/Users/u",
  });
  assert.equal(cat, null);
});

/* ===== 2026-12-05 二次校正：真源必须是 agents[cli] 白名单 ===== */
test("下拉只列 agents[cli].models——Claude 别名 / codewise / 绘图模型不出现", () => {
  const cfg = {
    models: [
      { id: "step-5", name: "Step-5", supportsToolCall: true, credits: "x0.33" },
      { id: "glm-5.4", name: "GLM-5.4", supportsToolCall: true },
      /* 下面这些在 models 里存在，但不在 cli 白名单——UI 不显示，控制台也不能显示 */
      { id: "default-1.1", name: "Claude-3.7-Sonnet", supportsToolCall: true },
      { id: "codewise-completions", name: "补全", supportsToolCall: true },
      { id: "hunyuan-image-alpha", name: "绘图", supportsToolCall: true, tags: ["text-to-image"] },
      { id: "custom-local:Qwen3.5", name: "Qwen", supportsToolCall: true, tags: ["custom"] },
    ],
    agents: [{ name: "cli", models: ["glm-5.4", "step-5"] }],
  };
  const cat = readWorkbuddyCatalog({
    env: { USERPROFILE: "C:/Users/u", ACC_PRODUCT_CONFIG_V3: JSON.stringify(cfg) },
    fs: makeFs({}),
    home: "C:/Users/u",
  });
  assert.deepEqual(cat.models.map((m) => m.id), ["glm-5.4", "step-5"],
    "以 cli 白名单及其顺序为准");
  assert.ok(!cat.models.some((m) => /claude|codewise|image/i.test(m.id + m.name)),
    "Claude 别名 / 内部补全 / 绘图模型绝不进下拉");
});

test("真源目录 product-snapshots 优先于旧的 conversation-product-spill", () => {
  const snap = {
    models: [{ id: "step-5", name: "Step-5", supportsToolCall: true }],
    agents: [{ name: "cli", models: ["step-5"] }],
  };
  const stale = {
    models: [{ id: "hy3", name: "旧模型", supportsToolCall: true }],
    agents: [{ name: "cli", models: ["hy3"] }],
  };
  const files = {
    "C:/Users/u/.workbuddy/product-snapshots/acc-product-config-v3-new.json": JSON.stringify(snap),
    "C:/Users/u/.workbuddy/cache/conversation-product-spill/acc-product-config-v3-old.json": JSON.stringify(stale),
  };
  const cat = readWorkbuddyCatalog({
    env: { USERPROFILE: "C:/Users/u" },
    fs: makeFs(files),
    home: "C:/Users/u",
  });
  assert.ok(cat);
  assert.deepEqual(cat.models.map((m) => m.id), ["step-5"]);
  assert.match(cat.source, /^workbuddy-product-config:snapshot$/);
});
