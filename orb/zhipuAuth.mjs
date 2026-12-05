/* zhipuAuth —— 智谱 BigModel v4 端点的 JWT 鉴权适配（2026-11-20）。
 *
 * 由来与反转：伙伴态读图失败，日志显示 key 读到、请求到达 open.bigmodel.cn 却回
 * 401/code 1000「身份验证失败」。最初判断「智谱只认 JWT」并据此签名，但实测打脸：
 *   · 自制 JWT 请求 → 稳定 401/1000（智谱拒收）
 *   · 原始 id.secret 请求 → 429 限流（穿过鉴权层，说明 key 被认）
 * 结论：智谱 v4 的 OpenAI 兼容端点认**原始 API Key 直接 Bearer**（官方也明确支持）。
 * 因此 bridge 侧改为 **raw 优先、JWT 仅作兜底候选**；本模块保留签名能力，供某些
 * 只认 JWT 的智谱网关兜底，但不再是首选。切勿再把它当「必须」——那是走偏的方向。
 *
 * JWT 规范（兜底用；官方，2026-11 核对）：
 *   header  = {"alg":"HS256","sign_type":"SIGN","typ":"JWT"}
 *   payload = {"api_key":<id>,"exp":<ms+ttl>,"timestamp":<ms>}   时间戳单位是**毫秒**
 *   签名    = HMAC-SHA256(header.b64 + "." + payload.b64, key=<secret>)
 *   Auth    = Bearer <header.payload.signature>
 * 常见坑：exp/timestamp 用秒会签出「看起来对但过期」的 token（同样回 1000）。
 *
 * 三条纪律：
 *   ① **窄适配**：只有 baseUrl 是 bigmodel.cn 且 apiKey 是两段 `id.secret` 才签；
 *      已是三段 JWT（用户自己签好）或任何其它厂商，一律原样返回，零影响。
 *   ② **不落盘、不写日志**：key 明文只在本模块内存里过一遍，缓存的也是签好的 JWT。
 *   ③ **纯逻辑、可注入**：nowMs / randomUUID 无需注入（无随机源），fetch 不在这里，
 *      签名只依赖 node:crypto，测试可直接断言 token 结构与过期边界。
 */
import { createHmac } from "node:crypto";

/** JWT 有效期（毫秒）。智谱要求 <= 30 天，1 小时足够一批调用，且降低泄露窗口。 */
export const JWT_TTL_MS = 60 * 60 * 1000;
/** 提前刷新余量：过期前 5 分钟就重签，避免边界上用到刚过期的 token。 */
export const REFRESH_SKEW_MS = 5 * 60 * 1000;

/** 智谱 API Key 形态：id.secret，两段，各非空。id 常见 16 位十六进制，但别卡死长度。 */
export function isZhipuKey(key) {
  if (typeof key !== "string") return false;
  const parts = key.trim().split(".");
  return parts.length === 2 && parts[0].length > 0 && parts[1].length > 0;
}

/**
 * 是否智谱官方端点：解析 hostname 精确匹配 bigmodel.cn / *.bigmodel.cn。
 * 刻意不用字符串包含匹配 —— `https://bigmodel.cn.evil.com` 含 "bigmodel.cn" 子串，
 * 用 includes 会把它误认成智谱而错误签 JWT。
 * 也刻意不匹配「host 里提到 bigmodel 的转发代理」：走第三方中转时鉴权应由中转处理，
 * 我们签了 JWT 反而可能让中转不认。窄适配 = 兼容性的前提。
 */
export function isZhipuUrl(baseUrl) {
  if (typeof baseUrl !== "string") return false;
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "bigmodel.cn" || host.endsWith(".bigmodel.cn");
  } catch { return false; }
}

function b64url(buf) {
  return Buffer.from(buf).toString("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/** 用原始 id.secret 签一个智谱 JWT。nowMs 可注入以便测试过期边界。 */
export function signZhipuJwt(rawKey, nowMs = Date.now()) {
  if (!isZhipuKey(rawKey)) return "";
  const [id, secret] = rawKey.trim().split(".");
  /* header 必须与官方 PyJWT 2.x 的输出字节级一致（alg → sign_type → typ 顺序固定）。
     PyJWT 会自动补 typ:JWT；早期实现漏了这个字段，智谱网关可能据此判定 token 结构非法。
     顺序不能乱：HMAC 是对 header 原文签名，字段顺序一变签名就变。 */
  const header = b64url(JSON.stringify({ alg: "HS256", sign_type: "SIGN", typ: "JWT" }));
  const payload = b64url(JSON.stringify({
    api_key: id,
    exp: nowMs + JWT_TTL_MS,
    timestamp: nowMs,
  }));
  const sig = createHmac("sha256", secret).update(header + "." + payload).digest();
  return header + "." + payload + "." + b64url(sig);
}

/** 从 JWT payload 里取 exp（毫秒），失败返回 0。仅用于缓存刷新判断，不做安全校验。 */
export function jwtExpMs(token) {
  try {
    const part = String(token || "").split(".")[1];
    if (!part) return 0;
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8")).exp || 0;
  } catch { return 0; }
}

/**
 * 把要放进 Authorization 的凭证按端点归一化。
 * 返回 { token, signed }：signed 表示是否改签过（诊断日志用，不记明文）。
 * 智谱端点 + 两段 key → 签 JWT（带短期缓存）；其它一律原样。
 */
export function bearerFor(baseUrl, apiKey, cache, nowMs = Date.now()) {
  const key = String(apiKey || "").trim();
  if (!key) return { token: "", signed: false };
  if (!isZhipuUrl(baseUrl) || !isZhipuKey(key)) return { token: key, signed: false };

  const c = cache && typeof cache === "object" ? cache : {};
  const cached = c.token;
  if (cached && jwtExpMs(cached) - REFRESH_SKEW_MS > nowMs) {
    return { token: cached, signed: true };
  }
  const token = signZhipuJwt(key, nowMs);
  if (c && typeof c === "object") c.token = token;
  return { token, signed: true };
}
