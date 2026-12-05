/* 自定义模型「选哪条就派哪条」的桥侧回归锁（2026-11-18）。
 *
 * 面板现在把每条配置渲染成 __custom__:<id>。桥必须：
 *   ① 把哨兵解析成配置 id（旧 __custom__ 仍兼容 active）；
 *   ② readCustomModel(id) 只读那一条，找不到就 null，绝不静默回落 active；
 *   ③ ensureCliModel(id) 按那一条注册，而不是永远注册 active。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const bridge = fs.readFileSync(path.join(ROOT, "bridge.mjs"), "utf8");

function sliceBetween(src, startMark, endMark) {
  const i = src.indexOf(startMark);
  const j = src.indexOf(endMark, i + startMark.length);
  assert.ok(i > 0 && j > i, `找不到抽取边界 ${startMark}`);
  return src.slice(i, j);
}

/* 解析函数的代码块包含一段注释，末尾在 WB_MODEL_LIST 之前截断。 */
const PARSE = sliceBetween(bridge, 'const CUSTOM_ENGINE = "__custom__";', "const WB_MODEL_LIST = [");
const parseFn = new Function(PARSE + "\nreturn customIdFromModel;")();

test("customIdFromModel：旧哨兵、指定 id、普通模型档三者分得清", () => {
  assert.equal(parseFn("__custom__"), "");
  assert.equal(parseFn("  __custom__  "), "");
  assert.equal(parseFn("__custom__:cm-a"), "cm-a");
  assert.equal(parseFn("__custom__:cm-legacy"), "cm-legacy");
  assert.equal(parseFn("hy4flash"), null);
  assert.equal(parseFn("custom-local:Sage-A1.5"), null);
  assert.equal(parseFn("__custom__:../evil"), null, "非法 id 不能穿进配置文件逻辑");
  assert.equal(parseFn("__custom__:"), null);
});

const READ = sliceBetween(bridge, 'function readCustomModel(wantId = "") {', "/* 翻译模型独立接口");

function makeReader(cfg) {
  return new Function(
    "process", "fsSync",
    READ + "\nreturn readCustomModel;",
  )(
    { env: { ORB_CM_FILE: "C:/fake/custom-model.json" } },
    { readFileSync: () => JSON.stringify(cfg) },
  );
}

const CFG = {
  v: 2,
  activeId: "cm-a",
  models: [
    { id: "cm-a", name: "主力", model: "Model-A", baseUrl: "https://a/v1", key: "k-a", supportsToolCall: true },
    { id: "cm-b", name: "备选", model: "Model-B", baseUrl: "https://b/v1", key: "k-b", supportsToolCall: false },
    { id: "cm-c", name: "缺 Key", model: "Model-C", baseUrl: "https://c/v1" },
  ],
};

test("readCustomModel() 无参数仍取 active —— 老调用点不炸", () => {
  assert.equal(makeReader(CFG)().id, "cm-a");
});

test("readCustomModel(id) 精确取指定条目，包括被标成仅台词的备选", () => {
  const r = makeReader(CFG)("cm-b");
  assert.equal(r.id, "cm-b");
  assert.equal(r.model, "Model-B");
  assert.equal(r.supportsToolCall, false, "仅台词标记要随配置一起带出来，方便派发时明确拒绝");
  assert.equal(r.enableThinking, true, "2026-11-19 平衡策略：默认开思考提升智力；显式 enableThinking:false 才关");
});

test("readCustomModel(id) 找不到 / 没配完整都返回 null，绝不回落 active", () => {
  const read = makeReader(CFG);
  assert.equal(read("cm-missing"), null);
  assert.equal(read("cm-c"), null, "缺 Key 的条目不能偷偷用 active 的 Key 跑");
});

test("ensureCliModel / cli_model_register 把 id 一路传下去", () => {
  assert.match(bridge, /async function ensureCliModel\(wantId = ""\)/);
  assert.match(bridge, /const custom = readCustomModel\(wantId\);/);
  assert.match(bridge, /const conflict = inspectCliModelConflict\(wantId\);/);
  assert.match(bridge, /cli_model_register: async \(a\) => \{[\s\S]{0,240}?ensureCliModel\(String\(a\?\.id \|\| ""\)\)/);
  assert.match(bridge, /下拉里选的自定义配置（" \+ String\(wantId\)/, "指定条目失效要给出可读错误，不能静默换一条");
});

test("只读试算端点也按选中 id 判断，不让状态提示继续只看 active", () => {
  const bg = sliceBetween(bridge, 'url.pathname === "/api/background/model-state"', "/* 积分口径");
  assert.match(bg, /customIdFromModel\(raw\)/);
  assert.match(bg, /readCustomModel\(customId \|\| ""\)/);
  assert.match(bg, /inspectCliModelConflict\(customId \|\| ""\)/);
});
