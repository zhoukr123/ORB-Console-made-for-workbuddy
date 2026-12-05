/* browserReadFallback —— 网页正文抓取失败时的「本机浏览器扩展」兜底（2026-11-22）。
 *
 * 背景：webFetch 只取静态 HTML，纯 JS 渲染页 / 登录后页面会返回「没抓到正文」。
 * 本机已装 ORB 扩展，其 dom.get_page_text 用 TreeWalker 取浏览器渲染后的可见文本，
 * 且是既有只读白名单方法（伙伴态闸门直接放行）。本模块把「下发命令 → 等回执 →
 * 取正文」这段编排封成可注入、可单测的纯逻辑，不含任何 HTTP / 进程依赖。
 *
 * 三条纪律：
 *   ① 只读：只发 dom.get_page_text / tab.list，绝不发 tab.goto / tab.open / dom.click；
 *   ② 如实降级：扩展离线、超时、无正文、正文过短一律返回 ok:false + reason，
 *      由调用方决定是否再退 Jina Reader —— 本模块绝不编造正文；
 *   ③ 不可信：调用方必须把 text 送 textGate.guard(...,"webpage") 才进模型。
 *
 * 入参 inject：
 *   command(method, params) -> Promise<{ok, result?, error?}>
 *     由桥注入：内部完成 browserProvider.command 下发 + command-result 轮询。
 *   maxChars / minChars：正文长度边界，跟随 webFetch 的 MAX_TEXT_CHARS / MIN_TEXT_CHARS。
 */
const DEFAULT_MAX_CHARS = 20_000;
const DEFAULT_MIN_CHARS = 40;
const READ_METHOD = "dom.get_page_text";

function str(v) {
  return typeof v === "string" ? v : (v == null ? "" : String(v));
}

function positiveInt(v, dflt) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : dflt;
}

function reason(code, message, extra = {}) {
  return { ok: false, reason: code, message, ...extra };
}

/**
 * 从当前浏览器活动标签读取渲染后正文。
 * @param {object} opts
 * @param {function} opts.command 注入的命令执行器（见文件头）
 * @param {number} [opts.maxChars]
 * @param {number} [opts.minChars]
 * @returns {Promise<{ok:boolean, text?, title?, url?, chars?, reason?, message?}>}
 */
export async function readRenderedPage(opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  const command = typeof o.command === "function" ? o.command : null;
  if (!command) return reason("no-commander", "缺少命令执行器，无法走浏览器扩展兜底");
  const maxChars = positiveInt(o.maxChars, DEFAULT_MAX_CHARS);
  const minChars = positiveInt(o.minChars, DEFAULT_MIN_CHARS);

  let reply;
  try {
    reply = await command(READ_METHOD, {});
  } catch (err) {
    return reason("command-failed", "浏览器命令异常：" + str(err && err.message || err).slice(0, 80));
  }
  if (!reply || typeof reply !== "object") return reason("no-reply", "浏览器扩展未返回回执");
  if (reply.ok === false) {
    const code = str(reply.error && reply.error.code) || str(reply.reasonCode) || "command-denied";
    const msg = str(reply.error && reply.error.message) || "浏览器扩展拒绝或未能执行命令";
    return reason(code, msg);
  }
  const result = reply.result && typeof reply.result === "object" ? reply.result : {};
  if (result.ok === false) {
    return reason(str(result.reasonCode) || "extension-error",
      str(result.message) || "扩展侧执行失败");
  }

  let text = str(result.text);
  if (!text.trim()) return reason("empty-text", "活动标签没有可读正文（可能是空白页或纯图片）");
  if (text.length > maxChars) text = text.slice(0, maxChars);
  if (text.length < minChars) return reason("text-too-short", "正文过短，判定为没抓到有效内容", { chars: text.length });

  return {
    ok: true,
    text,
    title: str(result.title).slice(0, 200),
    url: str(result.url).slice(0, 300),
    chars: text.length,
    truncated: result.truncated === true || str(result.text).length > maxChars,
    source: "browser-extension",
  };
}

/**
 * 判断一条 webFetch 失败原因是否值得走浏览器兜底。
 * 只放「正文抓不到」类，不放协议/SSRF/安全类 —— 那些兜底也不该绕过。
 */
export function shouldFallback(fetchReason) {
  const s = str(fetchReason);
  return /没抓到正文|纯 JS|需要登录|JS 页面/.test(s);
}

export const BROWSER_READ_METHOD = READ_METHOD;
export default { readRenderedPage, shouldFallback, BROWSER_READ_METHOD };
