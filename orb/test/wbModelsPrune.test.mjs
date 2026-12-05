/* 「更新模型」后已下线模型残留的回归锁（2026-11-22）。
 *
 * 现象：点「更新」后新模型进得来，但 CLI 已经删掉的旧模型
 * （hy3 / hy3-x / glm-5.1 / glm-5v-turbo / minimax-m3）永远还在下拉里。
 * 根因：wbModelsBuild 把静态表 WB_STATIC_MODELS 里 CLI 没列的项当 extras
 * 并回结果，形成「只增不减」的并集。
 * 修法：CLI 实时清单是唯一真源；只有 CLI 不可用时才回落静态表。
 * 用户自定义项由渲染层按 cmGet() 生成，与这里无关。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const bridge = fs.readFileSync(path.join(ROOT, "bridge.mjs"), "utf8");
const html = fs.readFileSync(path.join(ROOT, "desktop/panel.html"), "utf8");

const FROM = "function wbMetaMap(catalog) {";
const TO = "const WORKBUDDY_TOOL_LIST = Object.keys(WORKBUDDY_TOOLS);";
const a = bridge.indexOf(FROM);
const b = bridge.indexOf(TO);
assert.ok(a > 0 && b > a, "找不到 wbModelsBuild 抽取边界");
const SRC = bridge.slice(a, b);

const LIST = [
  { id: "", label: "默认（跟随 CLI）", credit: "" },
  { id: "glm-5.3", label: "glm-5.3", credit: "×0.69" },
  { id: "hy3", label: "hy3", credit: "限时免费" },
  { id: "glm-5.1", label: "glm-5.1", credit: "×0.79" },
];
const STATIC = LIST.filter((x) => !x.id.startsWith("custom-local:"));

function makeBuild(live) {
  return new Function(
    "WB_MODEL_LIST", "WB_STATIC_MODELS", "fetchLiveWbModels", "wbModelsCache",
    "readWorkbuddyCatalog", "readCliCustomIds",
    SRC + "\nreturn wbModelsBuild;",
  )(LIST, STATIC, () => Promise.resolve(live), { at: 0, value: null },
    () => null, () => new Set());
}

test("CLI 清单为唯一真源：已下线的旧模型不再补回", async () => {
  /* 真机 2026-11-22：CLI --help 已无 hy3 / glm-5.1，但仍出现新模型。 */
  const live = ["glm-5.3", "brand-new-model", "custom-local:我的模型"];
  const out = await makeBuild(live)(Date.now(), true);
  assert.equal(out.source, "cli");
  assert.deepEqual(out.models.map((x) => x.id), ["", "glm-5.3", "brand-new-model"]);
  assert.ok(!out.models.some((x) => x.id === "hy3"), "CLI 已删的 hy3 不能残留");
  assert.ok(!out.models.some((x) => x.id === "glm-5.1"), "CLI 已删的 glm-5.1 不能残留");
  assert.ok(!out.models.some((x) => x.id.startsWith("custom-local:")), "自定义项由 cmGet() 渲染，不能重复");
});

test("默认档钉在首位；live 里混进空串也不产生重复项", async () => {
  const out = await makeBuild(["", "glm-5.3"])(Date.now(), true);
  assert.deepEqual(out.models.map((x) => x.id), ["", "glm-5.3"]);
  assert.equal(out.models[0].label, "默认（跟随 CLI）");
});

test("CLI 不可用时回落静态表（兜底语义不变）", async () => {
  const out = await makeBuild(null)(Date.now(), false);
  assert.equal(out.source, "static");
  assert.deepEqual(out.models.map((x) => x.id), STATIC.map((x) => x.id));
});

test("静态契约：去掉 extras 并集，保留静态兜底与面板说明", () => {
  assert.match(SRC, /实时清单是\*\*唯一真源\*\*/);
  assert.doesNotMatch(SRC, /const extras = WB_STATIC_MODELS/);
  assert.doesNotMatch(SRC, /!seen\.has\(x\.id\)/);
  assert.match(SRC, /models = def \? \[\{ \.\.\.def \}, \.\.\.rows\] : rows;/);
  assert.match(SRC, /id !== "" && !id\.startsWith\("custom-local:"\)/);
  assert.match(SRC, /WB_STATIC_MODELS\.map\(\(x\) => \(\{ \.\.\.x \}\)\)/, "CLI 不可用时仍要有静态兜底");
  assert.match(html, /以 CLI 为准，已下线的模型自动移除/);
  assert.match(html, /CLI 暂不可用，显示内置清单 \+ 你的自定义模型/);
});
