/* CLI 模型清单「更新」行为测试（2026-12-05）。
 *
 * 背景：这个问题反复修了多遍都落不到实处，根因之一是测试全是
 * `assert.match(bridge, /正则/)` —— 验证的是「代码里有没有这行字」，
 * 不是「用户点一次更新，清单到底有没有真拉」。于是每次修复测试全绿、
 * verify-all 全绿，用户侧照旧失效。
 *
 * 本套件改为行为测试：从 bridge.mjs 抽出真实的
 * fetchLiveWbModels / wbModelsPayload / wbModelsBuild 执行，
 * 注入 execFile 桩模拟 CLI 的 --help 输出，断言真实行为：
 *   ① 显式更新 point-once-run-once（10 秒节流已拆）
 *   ② 连点合并只跑一次（防 spawn 多个 CLI）
 *   ③ CLI 升级后新模型进来、旧模型出去
 *   ④ CLI 侧 custom-local 自定义模型不引入（控制台自定义模型保留）
 *   ⑤ 非 force 仍走 5 分钟缓存，不重复跑 CLI
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const bridge = fs.readFileSync(path.join(ROOT, "bridge.mjs"), "utf8");
const html = fs.readFileSync(path.join(ROOT, "desktop/panel.html"), "utf8");

const FROM = "const WB_MODELS_CACHE_MS = 5 * 60 * 1000;";
const TO = "const WORKBUDDY_TOOL_LIST = Object.keys(WORKBUDDY_TOOLS);";
const a = bridge.indexOf(FROM);
const b = bridge.indexOf(TO);
assert.ok(a > 0 && b > a, "找不到模型清单刷新逻辑的抽取边界");
const SRC = bridge.slice(a, b);

const META = [
  { id: "", label: "默认（跟随 CLI）", credit: "" },
  { id: "hy3", label: "hy3", credit: "限时免费" },
  { id: "glm-5.3", label: "glm-5.3", credit: "×0.69" },
];
const STATIC = META.filter((x) => !x.id.startsWith("custom-local:"));
const help = (ids) => "--model <model>  Currently supported: (" + ids.join(", ") + ")";

function makeHarness(initialHelp, catalog = null) {
  const state = {
    calls: 0,
    help: initialHelp || help(["hy3", "glm-5.3", "custom-local:我的模型"]),
    found: true,
  };
  const execFile = (_bin, _args, _cfg, cb) => {
    state.calls++;
    cb(null, state.help);
  };
  const resolveWbCli = () => Promise.resolve({
    found: state.found, path: "C:\\fake\\codebuddy.exe",
  });
  const api = new Function(
    "execFile", "execFileCli", "resolveWbCli", "WB_MODEL_LIST", "WB_STATIC_MODELS",
    "readWorkbuddyCatalog", "readCliCustomIds",
    SRC + "\nreturn { wbModelsPayload, wbModelsBuild, getInflight: () => !!wbModelsInflight };",
  )(execFile, execFile, resolveWbCli, META, STATIC,
    () => catalog,
    () => new Set(["glm-5.3-flashx", "custom-local:glm-5.3-flashx"]));
  return { state, api };
}

test("显式「更新」point-once-run-once：连续两次 force 各跑一次 --help", async () => {
  const h = makeHarness();
  const p1 = await h.api.wbModelsPayload(true);
  assert.equal(h.state.calls, 1, "第一次更新必须真跑 CLI");
  const p2 = await h.api.wbModelsPayload(true);
  assert.equal(h.state.calls, 2, "第二次更新也必须真跑——旧的 10 秒节流会把它吞掉");
  assert.equal(p2.refreshed, true, "不能再标 refreshed:false 假装更新完成");
  assert.notEqual(p2.throttled, true, "不能再产生 throttled 信号");
});

test("连点合并：同一个在途刷新只跑一次，防 spawn 多个 CLI", async () => {
  const h = makeHarness();
  const [x, y] = await Promise.all([
    h.api.wbModelsPayload(true),
    h.api.wbModelsPayload(true),
  ]);
  assert.equal(h.state.calls, 1, "在途合并保留；连点不该起多个 147MB 进程");
  assert.strictEqual(x, y, "两次连点应拿到同一个结果对象");
});

test("CLI 版本升级后：新模型进来、已下线旧模型出去", async () => {
  const h = makeHarness(help(["hy3", "glm-5.3"]));
  const p1 = await h.api.wbModelsPayload(true);
  assert.ok(p1.models.some((m) => m.id === "hy3"));
  assert.ok(!p1.models.some((m) => m.id === "hy4-preview"));

  /* 模拟 CLI 升级：hy3 下线、hy4-preview 新增。只有真重拉 --help 才会变。 */
  h.state.help = help(["hy4-preview", "glm-5.3"]);
  const p2 = await h.api.wbModelsPayload(true);
  assert.ok(!p2.models.some((m) => m.id === "hy3"), "CLI 已删的旧模型不能残留");
  assert.ok(p2.models.some((m) => m.id === "hy4-preview"), "新模型必须进来");
  assert.equal(p2.source, "cli");
});

test("CLI 侧 custom-local 自定义模型不引入下拉（控制台自定义模型保留）", async () => {
  const h = makeHarness(help(["hy3", "custom-local:我的模型", "glm-5.3"]));
  const p = await h.api.wbModelsPayload(true);
  const ids = p.models.map((m) => m.id);
  assert.ok(!ids.some((x) => x.startsWith("custom-local:")), "CLI 自定义模型不能混进内置清单");
  assert.deepEqual(ids, ["", "hy3", "glm-5.3"], "默认档钉首位，其余按 CLI 顺序");
});

test("WorkBuddy 当前产品配置优先于旧 CLI：Step5 进来、旧模型消失、CLI 自定义不混入", async () => {
  const catalog = {
    models: [
      { id: "step-5", name: "Step-5", credit: "×0.33" },
      { id: "glm-5.4", name: "GLM-5.4", credit: "×0.69" },
      { id: "custom-local:glm-5.3-flashx", name: "glm-5.3-flashx", credit: "" },
      { id: "glm-5.3-flashx", name: "glm-5.3-flashx（裸 ID）", credit: "" },
    ],
    source: "workbuddy-product-config:cache",
    at: Date.now(),
  };
  /* 旧 CLI 的 --help 仍列着 hy3 / glm-5.1：它不能再压过当前产品配置。 */
  const h = makeHarness(help(["hy3", "glm-5.1", "glm-5.3-flashx"]), catalog);
  const p = await h.api.wbModelsPayload(true);
  assert.deepEqual(p.models.map((m) => m.id), ["", "step-5", "glm-5.4"]);
  assert.equal(p.models[1].label, "Step-5", "label 取产品配置的 name，不取静态元数据");
  assert.equal(p.via, "workbuddy-product-config:cache");
  assert.equal(h.state.calls, 0, "产品配置命中时不该再 spawn 旧 CLI");
});

test("非 force 仍走 5 分钟缓存：不重复跑 CLI，标 refreshed:false", async () => {
  const h = makeHarness();
  await h.api.wbModelsPayload(true);
  const afterForce = h.state.calls;
  const p = await h.api.wbModelsPayload(false);
  assert.equal(p.refreshed, false, "缓存命中要如实说明用的是缓存");
  assert.equal(h.state.calls, afterForce, "非 force 命中缓存不该再 spawn CLI");
});

test("CLI 不可用时回落静态表，且过滤掉静态里的历史 custom-local 假项", async () => {
  const h = makeHarness();
  h.state.found = false;
  const p = await h.api.wbModelsPayload(true);
  assert.equal(p.source, "static");
  assert.ok(!p.models.some((m) => m.id.startsWith("custom-local:")));
});

test("源码契约：节流常量与 throttled 信号已移除，面板不再包装成「刚更新过」", () => {
  assert.doesNotMatch(bridge, /WB_MODELS_MIN_REFRESH_MS/, "10 秒节流常量必须删除");
  assert.doesNotMatch(bridge, /throttled: true/, "不能再产生 throttled 信号");
  assert.doesNotMatch(html, /刚更新过，10 秒内不重复拉 CLI/, "面板不能再把没拉说成更新完成");
  assert.match(html, /重启 ORB 控制台后生效/, "旧桥节流时要提示重启");
});
