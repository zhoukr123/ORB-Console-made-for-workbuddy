/* 凭据治理：日志 / 文档 / 回执三处共用一套「只留摘要、不留原值」的口径。
 *
 * 2026-11-17 讲义 P0-3：密码被写进对话和文档，比权限漏洞更难收拾 —— 它会被
 * 复制进工单、日志、截图和别人的脑子里。这里只做确定性文本处理，不做 LLM 法官：
 *   · redactText：给文档/自由文本用，命中的整段只留 redactValue 摘要；
 *   · sanitizeReceipt：给结构化回执用，敏感键名整键替换为摘要；
 *   · findCredentials：验证三处是否还残留原值（只报类型与位置，不回显内容）；
 *   · validateCliArgs：拒绝把 key 拼进命令行参数，环境变量仍是唯一来源。
 *
 * 生产接线（2026-12-05）：logBus.sanitize 用 redactText 兜住日志自由文本；
 * searchOrchestrator.buildSearchDoc 用它兜住产物 markdown；actionKinds.receiptText
 * 用它兜住回执里的动态错误码；bridge.runOrbInput 用 validateCliArgs 拦 argv。
 * 不新增任何读取凭据库、不把 key 写进 argv、不把原值塞进返回值的路径。
 */
import { redactValue } from "./outputProfile.mjs";

export const CODE = Object.freeze({
  OK: "ok",
  LEAK: "credential-leak",
  CLI_ARG: "credential-in-cli-args",
});

export const SENSITIVE_KEYS = Object.freeze([
  "apikey", "api_key", "api-key", "access_token", "accesstoken",
  "authorization", "auth", "token", "password", "passwd", "pwd",
  "secret", "client_secret", "clientsecret", "credential", "credentials",
  "private_key", "privatekey",
]);

/* 键名两侧允许引号，兼容 JSON / YAML / 自然语言三种位置。 */
const ASSIGN = new RegExp(
  /* 负向后视：别把 [redact:credential:...] 自己的 credential: 再认成新泄漏。 */
  "(?<!\\[redact:)[\"']?(?:api[_-]?key|access[_-]?token|auth(?:orization)?|token|password|passwd|pwd|" +
  "secret|credential|credentials|private[_-]?key)[\"']?\\s*[:=]\\s*(?!\\[redact:)" +
  "(?:\"(?!\\[redact:)[^\"\\n]{0,200}\"|'(?!\\[redact:)[^'\\n]{0,200}'|" +
  "[A-Za-z0-9._~+/=-]{1,300})",
  "gi",
);
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/-]{4,}={0,2}/gi;
const SK = /\bsk-[A-Za-z0-9_-]{6,}/gi;
const GH = /\b(?:ghp_|gho_|ghu_|ghs_|ghr_|xox[baprs]-)[A-Za-z0-9_-]{6,}/gi;

const mask = (m) => redactValue(m);
const asText = (v) => (v == null ? "" : String(v));
const isSecretKey = (k) => SENSITIVE_KEYS.includes(String(k || "").toLowerCase());

/** 文档/日志自由文本：命中整段换成摘要，原值绝不回传。 */
export function redactText(value) {
  let s = asText(value);
  s = s.replace(ASSIGN, mask);
  s = s.replace(BEARER, mask);
  s = s.replace(SK, mask);
  s = s.replace(GH, mask);
  return s;
}

/** 结构化回执：敏感键整键脱敏；普通字符串仍过一遍文本脱敏。 */
export function sanitizeReceipt(value, opts = {}) {
  const maxDepth = Number(opts.maxDepth) || 12;
  const maxItems = Number(opts.maxItems) || 200;

  function walk(v, depth, count) {
    if (depth > maxDepth || count > maxItems) return "[truncated]";
    if (v == null || typeof v === "boolean" || typeof v === "number") return v;
    if (typeof v === "string") return redactText(v);
    if (Array.isArray(v)) {
      return v.slice(0, maxItems).map((x) => walk(x, depth + 1, count + 1));
    }
    if (typeof v === "object") {
      const out = {};
      let n = count;
      for (const [k, child] of Object.entries(v)) {
        n += 1;
        if (isSecretKey(k)) out[k] = redactValue(child);
        else out[k] = walk(child, depth + 1, n);
      }
      return out;
    }
    return redactText(asText(v));
  }
  return walk(value, 0, 0);
}

/** 扫描任意文本，只回报命中位置与类型，不回显命中内容。 */
export function findCredentials(values = []) {
  const list = Array.isArray(values) ? values : [values];
  const hits = [];
  const patterns = [
    ["assignment", ASSIGN],
    ["bearer", BEARER],
    ["sk", SK],
    ["provider-token", GH],
  ];
  for (let i = 0; i < list.length; i += 1) {
    const s = asText(list[i]);
    for (const [kind, re] of patterns) {
      re.lastIndex = 0;
      if (re.test(s)) hits.push({ source: i, kind });
    }
  }
  return Object.freeze({ ok: hits.length === 0, code: hits.length ? CODE.LEAK : CODE.OK, hits: Object.freeze(hits) });
}

/** 命令行守卫：key 只能来自环境层，不许成为 argv 的一部分。 */
export function validateCliArgs(args = []) {
  const list = Array.isArray(args) ? args : [args];
  /* 全局正则的 lastIndex 会串味，每次判定前显式归零，避免「有时放行」的随机行为。 */
  const hits = (re, s) => { re.lastIndex = 0; return re.test(s); };
  for (let i = 0; i < list.length; i += 1) {
    const s = asText(list[i]);
    if (/^--(?:api[-_]?key|access[-_]?token|token|password|passwd|secret|credential|authorization)\b/i.test(s) ||
        /(?:api[_-]?key|access[_-]?token|token|password|passwd|secret|credential|authorization)\s*[=:]/i.test(s) ||
        hits(BEARER, s) || hits(SK, s) || hits(GH, s)) {
      return Object.freeze({
        ok: false, code: CODE.CLI_ARG, index: i,
        note: "凭据不许出现在命令行参数；请用环境变量或凭据库，回执不回显参数原值。",
      });
    }
  }
  return Object.freeze({ ok: true, code: CODE.OK, note: "命令行参数中没有凭据字段。" });
}

/** 反例自检：三处样本都必须被遮，安全参数必须放行。 */
export function selfTest() {
  const samples = Object.freeze({
    log: "login apiKey=sk-abcdef123456 token=SECRET123",
    doc: "配置：password: \"hunter2\"，Bearer abcdef123456",
    receipt: { apiKey: "sk-abcdef123456", message: "token=SECRET123", keep: "ok" },
  });
  const redacted = Object.freeze({
    log: redactText(samples.log),
    doc: redactText(samples.doc),
    receipt: sanitizeReceipt(samples.receipt),
  });
  const leaks = findCredentials([redacted.log, redacted.doc, JSON.stringify(redacted.receipt)]);
  const cliBad = validateCliArgs(["-p", "--api-key", "sk-abcdef123456"]).ok === false;
  const cliGood = validateCliArgs(["-p", "--model", "sage-A1.5", "--no-session-persistence"]).ok === true;
  const ok = leaks.ok && cliBad && cliGood &&
    !JSON.stringify(redacted).includes("sk-abcdef123456") &&
    !JSON.stringify(redacted).includes("SECRET123") &&
    !JSON.stringify(redacted).includes("hunter2") &&
    redacted.receipt.keep === "ok";
  return Object.freeze({
    ok, leaks, cliBad, cliGood,
    note: "脱敏守卫必须能证明原值消失且安全参数不被误杀。",
  });
}

export default {
  CODE, SENSITIVE_KEYS, redactText, sanitizeReceipt,
  findCredentials, validateCliArgs, selfTest,
};
