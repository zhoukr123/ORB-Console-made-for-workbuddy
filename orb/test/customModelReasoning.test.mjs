/* 推理型自定义模型的稳定性回归锁（2026-11-18）。
 *
 * 真机现象：当前使用 Sage-A1.5 时频繁「这轮没接上话」，首字 4~27 秒。
 * 根因：上游先流 reasoning_content，再流 content；桥只认 content。
 *   · 思考阶段没有 delta → 面板看着像掉线；
 *   · 短回复额度被思考吃光 → content 为空 → 判「自定义模型返回空内容」。
 *
 * 修法：默认带 chat_template_kwargs.enable_thinking=false；接口不认就自动重试原请求。
 * reasoning_content 只记耗时，绝不作为回答推给用户。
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

const HELPERS = sliceBetween(bridge, "function customCompletionsUrl(custom) {", "/** 调用户自己填的 OpenAI 兼容接口。");
/* customChatBody 现在会读运行期思考档位；片段抽取时补一份隔离的档位变量，
   免得 eval 出来的函数摸不到 bridge 顶层作用域。 */
const api = new Function(`
  let thinkingLevel = "auto";
  ${HELPERS}
  return { THINK_OFF_PROFILES, customChatBody, unsupportedThinkingParameter, customCompletionsUrl, thinkCacheKey, rotateThinkProfile, setThinkingLevel: (v) => { thinkingLevel = v; } };
`)();

test("默认开思考 + 抗重复参数：不注入关思考字段，但带 penalty", () => {
  const body = api.customChatBody(
    { model: "Sage-A1.5", baseUrl: "https://x/v1", enableThinking: true },
    { model: "Sage-A1.5", messages: [{ role: "user", content: "hi" }], max_tokens: 700, stream: true },
  );
  assert.equal(body.model, "Sage-A1.5");
  assert.equal(Object.prototype.hasOwnProperty.call(body, "chat_template_kwargs"), false, "开思考不注入关思考");
  assert.equal(body.frequency_penalty, 0.3, "抗重复参数从源头降退化概率");
  assert.equal(body.presence_penalty, 0.2);
  assert.equal(body.stream, true);
  assert.equal(body.max_tokens, 700);
});

test("快速档：压过单条模型的开思考偏好，强制直出正文", () => {
  api.setThinkingLevel("fast");
  try {
    const body = api.customChatBody(
      { model: "Sage-A1.5", baseUrl: "https://x/v1", enableThinking: true },
      { model: "Sage-A1.5", messages: [] },
    );
    assert.equal(body.chat_template_kwargs.enable_thinking, false);
  } finally { api.setThinkingLevel("auto"); }
});

test("空内容重发：forceNoThink 时强制直出正文（按 profile 选写法）", () => {
  const body = api.customChatBody(
    { model: "GLM-4.7-flash", enableThinking: true },
    { model: "M", messages: [] },
    { profileId: "zhipu", forceNoThink: true },
  );
  assert.equal(body.thinking.type, "disabled", "重发时强制关思考，用该接口认的写法");
});

test("多写法协商：覆盖 Qwen / 智谱 / OpenAI / Gemini 各家关思考旋钮", () => {
  const ids = api.THINK_OFF_PROFILES.map((p) => p.id);
  assert.deepEqual(ids, ["qwen", "zhipu", "openai", "gemini"]);
  const qwen = api.THINK_OFF_PROFILES.find((p) => p.id === "qwen").make();
  const zhipu = api.THINK_OFF_PROFILES.find((p) => p.id === "zhipu").make();
  assert.equal(qwen.chat_template_kwargs.enable_thinking, false);
  assert.equal(zhipu.thinking.type, "disabled");
  /* 智谱实测：chat_template_kwargs 无效（仍吐思考），thinking.type=disabled 才直出正文。
     关思考写法只在 enableThinking:false（显式关）或 forceNoThink（重发）时注入。 */
  assert.equal(api.customChatBody({ model: "GLM-4.7-flash", enableThinking: false },
    { model: "M" }, "zhipu").thinking.type, "disabled");
  assert.equal(api.customChatBody({ model: "GLM-4.7-flash", enableThinking: false },
    { model: "M" }, "qwen").chat_template_kwargs.enable_thinking, false);
});

test("思考泄漏时轮换到下一写法，几轮内收敛而非一直卡在同一种", () => {
  const c = { baseUrl: "https://x/v1", model: "GLM-4.7-flash" };
  const seen = [];
  let id = "qwen";
  for (let i = 0; i < 4; i++) {
    seen.push(id);
    id = api.rotateThinkProfile(c, id);
  }
  assert.deepEqual(seen, ["qwen", "zhipu", "openai", "gemini"], "按序轮换四种写法");
  assert.equal(api.thinkCacheKey(c), "https://x/v1|GLM-4.7-flash");
});

test("用户显式关思考时才注入关闭字段", () => {
  const body = api.customChatBody(
    { model: "M", enableThinking: false },
    { model: "M", messages: [] },
    "qwen",
  );
  assert.equal(body.chat_template_kwargs.enable_thinking, false);
});

test("接口不认扩展字段时只对明确的 400 参数错误回退", () => {
  assert.equal(api.unsupportedThinkingParameter(400, 'Unknown field "chat_template_kwargs"'), true);
  assert.equal(api.unsupportedThinkingParameter(400, 'unrecognized request argument: enable_thinking'), true);
  assert.equal(api.unsupportedThinkingParameter(400, "invalid api key"), false);
  assert.equal(api.unsupportedThinkingParameter(401, "Unknown field chat_template_kwargs"), false);
});

test("completions 地址兼容 base 与完整地址两种写法", () => {
  assert.equal(api.customCompletionsUrl({ baseUrl: "https://x/v1" }), "https://x/v1/chat/completions");
  assert.equal(api.customCompletionsUrl({ baseUrl: "https://x/v1/chat/completions" }), "https://x/v1/chat/completions");
});

/* ---- 流式行为：思考内容不进 delta，正文照常逐块推 ---- */
const STREAM = sliceBetween(bridge, "async function callCustomChatStream(custom, messages, opts = {}) {", "/** 读主进程写入的自定义模型配置");

function sseBody(lines) {
  let i = 0;
  return {
    getReader() {
      return {
        async read() {
          if (i >= lines.length) return { done: true };
          return { done: false, value: Buffer.from(lines[i++] + "\n", "utf8") };
        },
      };
    },
  };
}

test("流式：先思考后回答也不算掉线，思考内容不泄漏给用户", async () => {
  let captured = null;
  let thinkingBeats = 0;
  const lines = [
    'data: ' + JSON.stringify({ choices: [{ delta: { role: "assistant", reasoning_content: "内部思考" } }] }),
    'data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: "…继续思考" } }] }),
    'data: ' + JSON.stringify({ choices: [{ delta: { content: "真正的" } }] }),
    'data: ' + JSON.stringify({ choices: [{ delta: { content: "回答" } }] }),
    "data: [DONE]",
  ];
  const fakeFetch = async (_custom, payload) => {
    /* 生产里是 customChatFetch 负责注入字段，测试在这里套同一份真实逻辑。 */
    captured = api.customChatBody(_custom, payload);
    return {
      ok: true,
      status: 200,
      headers: { get: () => "text/event-stream" },
      body: sseBody(lines),
    };
  };
  const noRepeat = () => ({ repeated: false });
  const fn = new Function(
    "customChatFetch", "log", "TextDecoder", "currentThinkProfile", "rotateThinkProfile", "detectRepetition",
    STREAM + "\nreturn callCustomChatStream;",
  )(fakeFetch, () => {}, TextDecoder, () => "qwen", (c, id) => id, noRepeat);

  const deltas = [];
  const r = await fn(
    { baseUrl: "https://x/v1", key: "k", model: "Sage-A1.5", enableThinking: false },
    [{ role: "user", content: "你是谁" }],
    { maxTokens: 700, onDelta: (d) => deltas.push(d), onThinking: () => { thinkingBeats++; } },
  );

  assert.equal(captured.chat_template_kwargs.enable_thinking, false, "关思考时按 qwen 写法直出正文");
  assert.equal(captured.model, "Sage-A1.5", "模型名不能丢");
  assert.deepEqual(deltas, ["真正的", "回答"], "思考内容绝不能作为用户可见 delta");
  assert.equal(r.text, "真正的回答");
  assert.ok(r.reasoningChars > 0, "思考量仍要记下来供排障");
  assert.equal(thinkingBeats, 1, "思考首帧只发一次心跳，不刷屏、不泄漏文本");
});

test("失败文案要带可排障细节，便于区分空内容与接口报错", () => {
  const start = "function companionFailure(resultOrError, fallback) {";
  const end = "function scrubCompanionOutput";
  const seg = sliceBetween(bridge, start, end);
  assert.match(seg, /resultOrError\.message/);
});

test("退化重复熔断接线：流式两条出口 + 非流式都接了检测与截断", () => {
  /* 自定义流式：每块正文落地前检测，命中即停、不刷屏、不烧满 token。 */
  const stream = sliceBetween(bridge, "async function callCustomChatStream(custom, messages, opts = {}) {", "/** 读主进程写入的自定义模型配置");
  assert.match(stream, /detectRepetition\(next\)/, "自定义流式要逐块检测重复");
  assert.match(stream, /truncated = true/, "命中要置熔断标记");
  assert.match(stream, /forceNoThink/, "空内容要能强制关思考重发");
  /* CLI 流式：同样接了重复检测。 */
  const cli = sliceBetween(bridge, "async function callBuiltinCompanionChat(", "async function spawnOnce(");
  assert.match(cli, /detectRepetition\(text \+ preview \+ r\.chunk\)/, "CLI 流式也要检测重复");
  /* 非流式出口：整段返回时兜底截断。 */
  assert.match(bridge, /const deg = trimDegenerate\(r\.text\);[\s\S]{0,200}truncated/, "非流式出口要兜底截断重复");
  /* done 帧带 truncated 标记，前端映射成"卡住了"态。 */
  assert.match(bridge, /truncated: r\.truncated \? "repetition" : null/);
});

test("平衡策略参数：effort 默认 medium、对话额度 2400 给思考留余量", () => {
  assert.match(bridge, /const THINK_EFFORT = \{ auto: "medium"/, "自动档投影为 medium");
  assert.match(bridge, /ORB_WB_EFFORT \|\| THINK_EFFORT\[thinkingLevel\] \|\| "medium"/, "CLI 默认取档位投影，兜底 medium");
  assert.match(bridge, /const COMPANION_CHAT_MAX_TOKENS = 2400/, "额度要给思考+正文留余量");
  /* enableThinking 默认 true（显式 false 才关）。 */
  assert.match(bridge, /enableThinking: hit\.enableThinking !== false/);
});
