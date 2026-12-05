/* 绘图双通道判定与契约（2026-11-17）。
 *
 * 背景：ORB 的「AI 画图」原本只有确定性渲染（LLM 输出 orb-draw JSON DSL →
 * pngDraw 本地光栅化），画得出图表/示意图，画不出美术图/海报。用户反馈能力差。
 * 本模块支撑「双通道并存」：
 *   · orb-draw  → 确定性渲染（秒回 / 零外发 / 可复核）—— 图表、示意图、数据可视化
 *   · orb-image → 文生图模型（数秒 / 外发 prompt / 需显式授权）—— 美术图、插画、海报
 *
 * 硬约束（与 companion 零外发红线一致）：
 *   ① 生图默认关闭：enabled 非 true 一律拒绝，不产生任何外发；
 *   ② 协议闸：baseUrl 只允许 http(s)，防 key 被拼进奇怪 scheme；
 *   ③ 诚实契约：生图端点如实标 generativeModel:true / outbound:1 / modelCalls:1，
 *      确定性端点保持 modelCalls:0 / outbound:0 —— 两者绝不混标；
 *   ④ 审计只记目标域名 + 字段类别 + prompt 长度，绝不记 prompt 原文；
 *   ⑤ 纯逻辑、零 IO、零网络，落盘交给调用方（logBus）。
 */
const freeze = Object.freeze;

export const CODE = freeze({
  OK: "ok",
  DISABLED: "image-disabled",
  BAD_CONFIG: "image-bad-config",
  BAD_SCHEME: "image-bad-scheme",
  NO_PROMPT: "image-no-prompt",
  NO_KEY: "image-no-key",
  BAD_SIZE: "image-bad-size",
});

export const CHANNEL = freeze({ DRAW: "orb-draw", IMAGE: "orb-image" });
export const SIZES = freeze(["1024x1024", "768x1344", "864x1152", "1344x768", "1152x864", "1440x720", "720x1440"]);
const DEFAULT_SIZE = "1024x1024";
const MAX_PROMPT = 2000;

const str = (v, max = 200) => String(v == null ? "" : v).trim().slice(0, max);

/** 协议闸：只有 http/https 放行。返回 null 表示通过。 */
export function schemeError(baseUrl) {
  const s = String(baseUrl || "").trim();
  if (!s) return CODE.BAD_CONFIG;
  try {
    const u = new URL(s);
    if (u.protocol === "http:" || u.protocol === "https:") return null;
    return CODE.BAD_SCHEME;
  } catch {
    return CODE.BAD_SCHEME;
  }
}

/** 从 URL 取域名（审计用，不返回原文）。 */
export function hostOf(baseUrl) {
  const s = String(baseUrl || "").trim();
  try { return str(new URL(s).hostname, 200) || "(unknown)"; } catch { return "(unknown)"; }
}

/** 尺寸白名单：非法尺寸回落到默认，而不是放行任意值。 */
export function normalizeSize(size) {
  return SIZES.includes(String(size || "")) ? String(size) : DEFAULT_SIZE;
}

/**
 * 生图请求准入判定。返回冻结对象：
 *   { ok, code, channel, resolved:{baseUrl,model,size,prompt}, targetHost, audit }
 * 任何拒绝分支都不产生外发，且 audit.allowed=false。
 */
export function authorize(input = {}) {
  const src = input && typeof input === "object" ? input : {};
  const enabled = src.enabled === true;
  const prompt = str(src.prompt, MAX_PROMPT);
  const slot = src.slot && typeof src.slot === "object" ? src.slot : {};
  const baseUrl = str(slot.baseUrl, 500);
  const model = str(slot.model, 200);
  const apiKey = str(src.apiKey, 500);

  const deny = (code) => freeze({
    ok: false, code, channel: CHANNEL.IMAGE,
    resolved: null, targetHost: hostOf(baseUrl),
    audit: freeze({ kind: "outbound.image", allowed: false, reasonCode: code,
      targetHost: hostOf(baseUrl), fieldClass: "prompt", promptLength: prompt.length, rawOmitted: true }),
  });

  if (!enabled) return deny(CODE.DISABLED);
  if (!prompt) return deny(CODE.NO_PROMPT);
  if (!baseUrl || !model) return deny(CODE.BAD_CONFIG);
  const se = schemeError(baseUrl);
  if (se) return deny(se);
  if (!apiKey) return deny(CODE.NO_KEY);

  return freeze({
    ok: true, code: CODE.OK, channel: CHANNEL.IMAGE,
    resolved: freeze({ baseUrl, model, size: normalizeSize(src.size), prompt, hasKey: true }),
    targetHost: hostOf(baseUrl),
    audit: freeze({ kind: "outbound.image", allowed: true, reasonCode: CODE.OK,
      targetHost: hostOf(baseUrl), fieldClass: "prompt", promptLength: prompt.length, rawOmitted: true }),
  });
}

/**
 * 文字分离（2026-11-17 业界共识）：不让 diffusion 模型在图里"烧字"——
 * 生图只负责视觉纹理/构图，精确文字交给确定性矢量层（orb-draw 的 text op）。
 * 这是工业界解决"AI 海报文字鬼画符"的标准做法：无字底图 + 矢量文字层 + OCR 校验。
 * 本函数只做确定性 prompt 增补，不额外调模型、不增加延迟。
 */
const TEXT_HINT = "Avoid rendering any text, letters, words, numbers or logos inside the image. "
  + "Keep clean empty areas where text can be added later. Visuals and texture only.";

export function separateText(prompt) {
  const s = String(prompt || "").trim();
  if (!s) return s;
  // 已明确要求无字就不重复加
  if (/(avoid.*text|no\s+text|without\s+text|无字|不要.*文字|不.*字)/i.test(s)) return s;
  return (s + " " + TEXT_HINT).slice(0, MAX_PROMPT);
}

/** 生成 /images/generations 的请求体。不含任何日志/审计字段。 */
export function requestBody(resolved) {
  const r = resolved && typeof resolved === "object" ? resolved : {};
  return freeze({
    model: str(r.model, 200),
    prompt: separateText(str(r.prompt, MAX_PROMPT)),
    size: normalizeSize(r.size),
    n: 1,
  });
}

/** 诚实契约标记：与确定性渲染端点严格区分。 */
export const IMAGE_FIDELITY = freeze({
  fidelity: "model-generation",
  generativeModel: true,
  textAsciiOnly: false,
  writes: 0,          // 仍不落盘：只回 base64，下载是浏览器行为
  outbound: 1,        // 生图要外发 prompt —— 如实标记，不假装零外发
  modelCalls: 1,
});

/** 确定性端点契约（回归用：确保双通道不互相污染）。 */
export const DRAW_FIDELITY = freeze({
  fidelity: "deterministic-render",
  generativeModel: false,
  textAsciiOnly: true,
  writes: 0, outbound: 0, modelCalls: 0,
});

/**
 * 分流建议（纯确定性兜底，主要分流由主聊 LLM 在能力段里做）。
 * 只在文本明确提到美术/海报类词且没有数据图表词时建议走生图；
 * 拿不准一律返回 DRAW —— 宁可画成示意图，也不擅自外发 prompt。
 */
const ART_WORDS = /(海报|插画|氛围图|壁纸|美术|画一张|画幅|头像|封面图|概念图|生图|illustration|poster|artwork|paint|draw me)/i;
const DATA_WORDS = /(柱状|折线|饼图|图表|坐标轴|数据|统计|流程|示意|架构图|表格|折线图|条形|占比|趋势)/i;

export function suggestChannel(text) {
  const s = String(text || "");
  if (DATA_WORDS.test(s)) return CHANNEL.DRAW;
  if (ART_WORDS.test(s)) return CHANNEL.IMAGE;
  return CHANNEL.DRAW;
}

/** self-test：纯逻辑自检，返回 {ok, results}。 */
export function selfTest() {
  const results = [];
  const t = (name, cond) => results.push({ name, ok: !!cond });

  const drawSlot = { baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "cogview-3-flash" };
  const base = { enabled: true, slot: drawSlot, apiKey: "sk-x", prompt: "一只猫", size: "1024x1024" };

  t("默认关闭时拒绝", authorize({ ...base, enabled: false }).code === CODE.DISABLED);
  t("放行", authorize(base).ok === true);
  t("非 http(s) 被拒", authorize({ ...base, slot: { ...drawSlot, baseUrl: "file:///etc/passwd" } }).code === CODE.BAD_SCHEME);
  t("空 prompt 被拒", authorize({ ...base, prompt: "" }).code === CODE.NO_PROMPT);
  t("缺 key 被拒", authorize({ ...base, apiKey: "" }).code === CODE.NO_KEY);
  t("缺 baseUrl 被拒", authorize({ ...base, slot: {} }).code === CODE.BAD_CONFIG);
  t("审计不记原文", authorize(base).audit.rawOmitted === true && !JSON.stringify(authorize(base).audit).includes("一只猫"));
  t("尺寸回落默认", requestBody({ model: "m", prompt: "p", size: "999x999" }).size === DEFAULT_SIZE);
  t("生图标记诚实", IMAGE_FIDELITY.generativeModel === true && IMAGE_FIDELITY.outbound === 1 && IMAGE_FIDELITY.modelCalls === 1);
  t("确定性标记不被污染", DRAW_FIDELITY.modelCalls === 0 && DRAW_FIDELITY.outbound === 0 && DRAW_FIDELITY.generativeModel === false);
  t("分流-美术走生图", suggestChannel("帮我画一张海报") === CHANNEL.IMAGE);
  t("分流-数据走确定性", suggestChannel("把这三组数据画个柱状图") === CHANNEL.DRAW);
  t("分流-拿不准走确定性", suggestChannel("随便弄个东西") === CHANNEL.DRAW);

  return { ok: results.every((r) => r.ok), results };
}
