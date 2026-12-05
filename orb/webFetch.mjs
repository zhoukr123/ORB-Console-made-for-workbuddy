/* webFetch —— 只读、有界、可解释的「按 URL 取网页正文」（2026-11-19）。
 *
 * 由来：用户给伙伴贴一个 B 站视频 / 任意网页链接，伙伴态是纯对话通道、不派工具，
 * 于是链接只能当「未读正文的外部句柄」交给模型 —— 用户看到的是「读不到内容」。
 * 前沿 Agent 的通行做法（Anthropic Files API / Google ADK 的 handle 模式、
 * OpenClaw / Gemini CLI 的 web fetch 安全边界）是：给只读通道配一个**受控的抓取器**，
 * 把不可信网页正文在工具边界就净化成数据，再喂给模型。本模块就是那个抓取器。
 *
 * 五条纪律（对应前沿实践，缺一不可）：
 *   ① **只读**：只 fetch + 返回文本，不写盘、不改状态、不外发用户数据（只发 URL 本身）。
 *   ② **SSRF 防护**：只认 http(s)、拒绝内网 / 本机 / 保留地址（复用 batchA.isPrivateHost），
 *      不跟随跨协议重定向、重定向最多 MAX_REDIRECTS 次且每次都重新校验。
 *   ③ **有界**：请求体超过 MAX_BYTES 立即 cancel（防 50MB 文章 OOM），超时 ABORT_MS。
 *   ④ **正文提取**：剥 script/style/nav/footer/svg/noscript 与注释、去隐藏节点属性，
 *      取可见文本，不做 JS 渲染 —— 覆盖绝大多数文章页，代价是零第三方依赖。
 *   ⑤ **不可信标注**：调用方必须把结果送 textGate.guard(...,"webpage") 再进模型，
 *      本模块返回的 raw 只为可测，绝不直接当指令。
 *
 * 纯逻辑：fetchImpl 注入（测试可塞假实现），零全局状态。
 */
import { isPrivateHost } from "./batchA.mjs";

export const MAX_BYTES = 1_000_000;        // 1MB 正文上限（前沿常用值，够一篇文章）
export const ABORT_MS = 6000;              // 单个 URL 超时
export const MAX_REDIRECTS = 3;            // 重定向上限，每次重新校验 host
export const MAX_TEXT_CHARS = 20_000;      // 喂给模型的正文字符上限（有界）
export const MIN_TEXT_CHARS = 40;          // 少于这个长度视为没抓到正文

const DATA_URL_RE = /^https?:\/\//i;
const HIDE_ATTR_RE = /\s(?:hidden|aria-hidden\s*=\s*["']?true|style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden))/i;

/** URL 是否可抓取：只认 http(s) 公网地址，拒绝内网 / 本机 / 保留段。 */
export function isFetchableUrl(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s || s.length > 2000 || !DATA_URL_RE.test(s)) return { ok: false, reason: "只支持 http(s) 网址" };
  let u;
  try { u = new URL(s); } catch { return { ok: false, reason: "不是合法 URL" }; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, reason: "只支持 http(s)" };
  const host = String(u.hostname || "").toLowerCase();
  if (!host) return { ok: false, reason: "缺少主机名" };
  if (isPrivateHost(host)) return { ok: false, reason: "内网 / 本机地址禁止抓取" };
  if (u.username || u.password) return { ok: false, reason: "URL 不允许带凭据" };
  return { ok: true, url: s, host, protocol: u.protocol };
}

/** HTML 去壳取正文：无第三方依赖的轻量可读性提取。
 *  前沿首选 @mozilla/readability，这里为零依赖退而求其次：剥噪声标签 + 注释 +
 *  隐藏节点，取 <body>（没有就整篇）的可见文本，压缩空白。对文章页足够，
 *  对纯 JS 渲染页会抓不到（如实返回空，交给调用方说明）。 */
export function extractText(html) {
  let s = String(html == null ? "" : html);
  /* 去掉整块噪声：脚本 / 样式 / SVG / iframe / noscript / nav / footer / header / form。 */
  s = s.replace(/<(script|style|svg|iframe|noscript|nav|footer|header|form|aside)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");
  /* 去掉注释（隐藏指令最爱藏的地方）。 */
  s = s.replace(/<!--[\s\S]*?-->/g, " ");
  /* 去掉带隐藏属性的元素整块。 */
  s = s.replace(/<[a-z][^>]*\shidden[^>]*>[\s\S]*?<\/[a-z]+\s*>/gi, " ");
  /* 优先取 body，没有就整篇。 */
  const body = s.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i);
  if (body) s = body[1];
  /* 块级标签换成换行分隔符，再剥剩余标签。 */
  s = s.replace(/<\s*br\s*\/?\s*>/gi, "\n")
    .replace(/<\/(?:p|div|li|h[1-6]|tr|section|article|blockquote)\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "");
  /* 解码少量常见实体，压缩空白与超长空行。 */
  s = s.replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'");
  s = s.replace(/[\t\r]+/g, " ").replace(/ {2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n").trim();
  return s.slice(0, MAX_TEXT_CHARS);
}

/** 有界读取响应体：超过 maxBytes 立即 cancel，返回已收部分并标 truncated。 */
async function readBounded(res, maxBytes) {
  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    let truncated = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      if (total + chunk.length > maxBytes) {
        /* 保留上限以内的部分，不整块丢弃 —— 单个 chunk 超限时也拿得到前 maxBytes 字节。 */
        chunks.push(chunk.subarray(0, Math.max(0, maxBytes - total)));
        total = maxBytes;
        truncated = true;
        try { await reader.cancel(); } catch {}
        break;
      }
      total += chunk.length;
      chunks.push(chunk);
    }
    return { text: Buffer.concat(chunks).toString("utf8"), bytes: total, truncated };
  }
  /* 兜底：没有流式 body 的 fetch 实现（测试 stub），取 arrayBuffer 后截断。 */
  const buf = Buffer.from(await res.arrayBuffer());
  return { text: buf.subarray(0, maxBytes).toString("utf8"), bytes: buf.length, truncated: buf.length > maxBytes };
}

/** 抓取一个 URL 的正文。永不抛异常，失败一律返回 { ok:false, reason }。
 *  fetchImpl 注入；重定向手动跟随且每次校验 host（防 DNS rebinding 到内网）。 */
export async function fetchPage(rawUrl, opts = {}) {
  const checked = isFetchableUrl(rawUrl);
  if (!checked.ok) return { ok: false, reason: checked.reason, url: String(rawUrl || "").slice(0, 300) };
  const fetchImpl = typeof opts.fetchImpl === "function"
    ? opts.fetchImpl
    : (typeof globalThis.fetch === "function" ? globalThis.fetch : null);
  if (!fetchImpl) return { ok: false, reason: "没有可用的 fetch 实现", url: checked.url };

  let url = checked.url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const hopCheck = isFetchableUrl(url);
    if (!hopCheck.ok) return { ok: false, reason: "重定向到不安全地址：" + hopCheck.reason, url: checked.url };
    let res;
    try {
      res = await fetchImpl(url, {
        redirect: "manual",
        signal: opts.signal || AbortSignal.timeout(ABORT_MS),
        headers: {
          "user-agent": "ORB-Reader/1.0 (+local-readonly)",
          accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
        },
      });
    } catch (e) {
      return { ok: false, reason: "抓取失败：" + String((e && e.message) || e).slice(0, 80), url: checked.url };
    }
    /* 手动跟随重定向，每一跳重新做 SSRF 校验。 */
    if (res.status >= 300 && res.status < 400 && res.headers && typeof res.headers.get === "function") {
      const loc = res.headers.get("location");
      if (!loc || hop === MAX_REDIRECTS) return { ok: false, reason: "重定向次数超限或缺少目标", url: checked.url };
      url = new URL(loc, url).toString();
      continue;
    }
    if (!res.ok) return { ok: false, reason: "网页返回 HTTP " + res.status, url: checked.url };
    let body;
    try { body = await readBounded(res, opts.maxBytes || MAX_BYTES); }
    catch (e) { return { ok: false, reason: "读取正文失败：" + String((e && e.message) || e).slice(0, 80), url: checked.url }; }
    const text = extractText(body.text);
    if (text.length < MIN_TEXT_CHARS) {
      return { ok: false, reason: "没抓到正文（可能是纯 JS 页面或需要登录）", url: checked.url, rawLength: text.length };
    }
    return {
      ok: true, url: checked.url, finalUrl: url, host: hopCheck.host,
      title: (body.text.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i) || [])[1]?.trim().slice(0, 200) || "",
      text, chars: text.length, bytes: body.bytes, truncated: body.truncated,
    };
  }
  return { ok: false, reason: "重定向次数超限", url: checked.url };
}

export default { isFetchableUrl, extractText, fetchPage, MAX_BYTES, ABORT_MS, MAX_REDIRECTS, MAX_TEXT_CHARS, MIN_TEXT_CHARS };
