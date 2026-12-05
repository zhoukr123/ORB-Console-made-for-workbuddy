/* models.json 同名条目处理回归锁（2026-11-17 用户授权「覆盖旧条目」）。
 *
 * 背景：~/.workbuddy/models.json 里有一条 id=Sage-A1.5、vendor=Custom、
 * URL 与 ORB 配置相同、Key 却是旧的条目。CLI 按 id 取第一条 → 用旧 Key，
 * 表现就是「自定义模型选了却没生效」。model 字段就是接口要的真实模型名，
 * 不能改名；唯一正确解法是用当前 Key 覆盖那条旧记录。
 *
 * 安全边界（必须锁死）：
 *   · 同名 + 同 URL → fixable，只替换那一条的 apiKey，其它字段/其它条目一律不动；
 *   · 同名 + 不同 URL → blocking，绝不覆盖（那会跑错服务）；
 *   · 检查函数只读，不写盘、不泄漏 Key。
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

const INSPECT = sliceBetween(bridge, "function inspectCliModelConflict(wantId = \"\")", "/** 保证 CLI 的模型清单里有当前这条自定义模型");

const CUSTOM = {
  baseUrl: "https://discovery-api.intern-ai.org.cn/v1",
  model: "Sage-A1.5", key: "sk-NEWKEY0f8a", supportsToolCall: true,
};
/* 真实数据：老客户端 useCustomProtocol:false，models.json 里存的是 base `.../v1`，
   没有 /chat/completions 后缀 —— 归一化比较必须认出它是同一接口。 */
const STALE = { id: "Sage-A1.5", name: "Sage-A1.5", vendor: "Custom",
  url: "https://discovery-api.intern-ai.org.cn/v1",
  apiKey: "sk-OLDKEY57b0", useCustomProtocol: false, extraField: "保留我" };
const OTHER = { id: "别的模型", vendor: "别的客户端", url: "https://x/v1", apiKey: "k-other" };

/* 用 mock 依赖跑真实的 normalize + inspectCliModelConflict 源码 */
const NORM = sliceBetween(bridge, "function sameCompletionEndpoint(a, b) {", "/** 只读检查");
const sameEndpointFn = new Function(NORM + "\nreturn sameCompletionEndpoint;")();
function makeInspect(arr) {
  return new Function(
    "readCustomModel", "cliModelIdFor", "customModelUrl", "sameCompletionEndpoint", "readCliModels", "ORB_CONTROL_VENDOR",
    INSPECT + "\nreturn inspectCliModelConflict;",
  )(
    () => CUSTOM,
    (c) => String(c.model || c.name || ""),
    (b) => { const x = String(b || "").replace(/\/+$/, ""); return /\/chat\/completions$/i.test(x) ? x : x + "/chat/completions"; },
    sameEndpointFn,
    () => ({ arr, missing: false, corrupt: false, wrap: null }),
    "ORB 控制台",
  );
}

test("地址归一：base 与 full completions 视为同一接口，别处地址不误认", () => {
  const base = "https://discovery-api.intern-ai.org.cn/v1";
  const full = base + "/chat/completions";
  assert.equal(sameEndpointFn(base, full), true, "老客户端 base 写法必须认出");
  assert.equal(sameEndpointFn(base + "/", full), true);
  assert.equal(sameEndpointFn("HTTPS://Discovery-API.intern-ai.org.cn/v1", full), true);
  assert.equal(sameEndpointFn("https://evil.example.com/v1", full), false, "指向别处不能放行");
});

test("同名 + 同接口地址（base 写法）= fixable，不 blocking，文案不泄漏 Key", () => {
  const r = makeInspect([STALE, OTHER])();
  assert.ok(r, "应识别到同名条目");
  assert.equal(r.code, "SAME_ID_STALE_KEY");
  assert.equal(r.fixable, true);
  assert.equal(r.blocking, false);
  assert.match(r.message, /旧 Key/);
  assert.doesNotMatch(r.message, /sk-OLDKEY|sk-NEWKEY/, "错误文案不许带 Key");
});

test("同名 + 不同接口地址 = blocking，绝不覆盖", () => {
  const wrongUrl = { ...STALE, url: "https://evil.example.com/v1/chat/completions" };
  const r = makeInspect([wrongUrl, OTHER])();
  assert.equal(r.code, "SAME_ID_DIFFERENT_TARGET");
  assert.equal(r.blocking, true);
  assert.equal(r.fixable, undefined);
});

test("URL 完全相同且 Key 已一致 = 无需修复", () => {
  const fresh = { ...STALE, apiKey: CUSTOM.key };
  assert.equal(makeInspect([fresh])() , null);
});

test("检查函数只读：源码里没有写盘调用", () => {
  assert.doesNotMatch(INSPECT, /writeJsonAtomic|copyFileSync|writeFileSync|unlink/);
});

/* ---- ensureCliModel 覆盖逻辑：静态契约 + 隔离执行 ---- */
const ENSURE = sliceBetween(bridge, "async function ensureCliModel(wantId = \"\")", "/** CLI 侧对自定义模型的报错太技术");

test("ensureCliModel：fixable 时只替换该条 apiKey，保留其它字段与其它条目", () => {
  assert.match(ENSURE, /conflict && conflict\.fixable/);
  assert.match(ENSURE, /Object\.assign\(\{\}, alien, \{ apiKey: custom\.key \}\)/);
  assert.match(ENSURE, /cur\.arr\.map\(\(m\) => \(m === alien \? fixed : m\)\)/);
  assert.match(ENSURE, /copyFileSync\(CLI_MODELS_FILE, CLI_MODELS_FILE \+ "\.orb-bak"\)/);
  /* 真正危险的不同 URL 仍旧 blocking 抛错，没被这次改动绕过 */
  assert.match(ENSURE, /conflict && conflict\.blocking/);
  assert.match(ENSURE, /e\.code = "ORB_MODEL_CONFLICT"/);
});

test("覆盖只换 Key：原条目的 extra 字段和 vendor 不会丢", () => {
  const fixed = Object.assign({}, STALE, { apiKey: CUSTOM.key });
  assert.equal(fixed.vendor, STALE.vendor, "vendor 必须原样保留");
  assert.equal(fixed.extraField, "保留我", "未知字段必须原样保留");
  assert.equal(fixed.id, STALE.id, "id（就是接口 model 名）绝不能改");
  assert.equal(fixed.url, STALE.url, "地址绝不能改");
});
