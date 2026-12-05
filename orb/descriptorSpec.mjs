/* Skill descriptor「书脊」规范（2026-11-17 P2-2）。
 *
 * 名字让人找到，用途决定翻不翻；反例决定什么时候别翻。这里把这两条从口号
 * 变成可校验的注册前置：缺 whenToUse / counterExample、用途写得泛、版本链缺失、
 * SKILL.md 形态不对，一律拒绝注册（调用方显式开启 strict 时）。
 *
 * 纯逻辑、零 IO。不读插件目录、不改任何共享规则文件；版本差异用内容指纹比较。
 */
import { createHash } from "node:crypto";

const freeze = Object.freeze;
const ID_RE = /^[a-z][a-z0-9._-]{1,63}$/i;
const VERSION_RE = /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export const CODE = freeze({
  OK: "ok",
  BAD_DESCRIPTOR: "bad-descriptor",
  MISSING_WHEN: "missing-when-to-use",
  VAGUE_WHEN: "vague-when-to-use",
  MISSING_COUNTER: "missing-counter-example",
  BAD_VERSION: "bad-version",
  BAD_VERSION_CHAIN: "bad-version-chain",
  BAD_SKILL_MD: "bad-skill-md",
});

/* 泛用途：写了等于没写，模型看到就会「什么都觉得能用」。 */
const VAGUE = /(?:通用|万能|各种任务|所有场景|任意情况|看情况|提高效率|帮我干活|常用工具|写作助手|万能助手)/;
const TRIGGER = /(?:当|遇到|用于|适合|只在|仅在|需要|用户说|用户要|场景|如果)/;
const NO_COUNTER = /^(?:无|没有|不适用|略|n\/a|none|null)$/i;
const MAX_TEXT = 600;
const MAX_SKILL_MD = 20_000;

const str = (v, n = MAX_TEXT) => String(v == null ? "" : v).slice(0, n);

function fingerprintOf(obj) {
  return createHash("sha256").update(JSON.stringify(obj), "utf8").digest("hex").slice(0, 16);
}

/** SKILL.md 形态：YAML frontmatter（name/description）+ 非空正文 + 无脚本注入。 */
export function validateSkillMd(raw, opts = {}) {
  const md = String(raw == null ? "" : raw);
  if (!md || md.length > MAX_SKILL_MD) {
    return freeze({ ok: false, code: CODE.BAD_SKILL_MD, reason: "SKILL.md 不能为空且不得超过 20000 字" });
  }
  const open = /^---\r?\n/.exec(md);
  if (!open) return freeze({ ok: false, code: CODE.BAD_SKILL_MD, reason: "SKILL.md 缺少 YAML frontmatter 起始 ---" });
  const rest = md.slice(open[0].length);
  const endMatch = /\r?\n---\r?\n/.exec(rest);
  if (!endMatch) return freeze({ ok: false, code: CODE.BAD_SKILL_MD, reason: "SKILL.md frontmatter 没有闭合 ---" });
  const front = rest.slice(0, endMatch.index);
  const body = rest.slice(endMatch.index + endMatch[0].length).trim();
  if (!/^name:\s*\S+/m.test(front) || !/^description:\s*\S+/m.test(front)) {
    return freeze({ ok: false, code: CODE.BAD_SKILL_MD, reason: "frontmatter 必须有 name 与 description" });
  }
  if (!body) return freeze({ ok: false, code: CODE.BAD_SKILL_MD, reason: "SKILL.md 正文为空" });
  if (/<script\b/i.test(body) || /```(?:js|javascript|powershell|cmd)\b/i.test(body)) {
    return freeze({ ok: false, code: CODE.BAD_SKILL_MD, reason: "SKILL.md 不得夹带可执行脚本块" });
  }
  return freeze({
    ok: true,
    code: CODE.OK,
    fingerprint: fingerprintOf({ front: front.trim(), body: body.slice(0, 4000) }),
    bodyChars: body.length,
  });
}

/** descriptor 规范校验。strict=false 时只校验已声明的字段，便于存量平滑升级。 */
export function validateDescriptor(input = {}, opts = {}) {
  const d = input && typeof input === "object" ? input : {};
  const o = opts && typeof opts === "object" ? opts : {};
  const strict = o.strict !== false;
  const errors = [];
  const id = str(d.id || d.name, 64).trim();
  if (!ID_RE.test(id)) errors.push(CODE.BAD_DESCRIPTOR);

  const when = str(d.whenToUse).trim();
  if (!when) errors.push(CODE.MISSING_WHEN);
  else if (when.length < 10 || VAGUE.test(when) || !TRIGGER.test(when)) errors.push(CODE.VAGUE_WHEN);

  const counter = str(d.counterExample).trim();
  if (!counter || NO_COUNTER.test(counter)) errors.push(CODE.MISSING_COUNTER);

  const version = str(d.version, 40).trim();
  if (!VERSION_RE.test(version)) errors.push(CODE.BAD_VERSION);
  const supersedes = d.supersedes;
  if (!Array.isArray(supersedes) || supersedes.some((v) => !VERSION_RE.test(String(v).trim()))) {
    errors.push(CODE.BAD_VERSION_CHAIN);
  }

  let skill = null;
  if (d.skillMd != null || d.kind === "skill" || d.fidelity === "declarative") {
    skill = validateSkillMd(d.skillMd);
    if (!skill.ok) errors.push(CODE.BAD_SKILL_MD);
  }

  const ok = errors.length === 0;
  return freeze({
    ok,
    code: ok ? CODE.OK : errors[0],
    errors: freeze([...new Set(errors)]),
    id,
    version: version || "",
    whenToUse: when.slice(0, MAX_TEXT),
    counterExample: counter.slice(0, MAX_TEXT),
    skillFingerprint: skill && skill.ok ? skill.fingerprint : "",
    fingerprint: fingerprintOf({
      id, version, supersedes: Array.isArray(supersedes) ? supersedes : [],
      when, counter, skillFingerprint: skill && skill.ok ? skill.fingerprint : "",
    }),
    strict,
  });
}

/** 版本差异：共用 descriptor 被静默改写时，能说出「哪一段变了」。 */
export function versionDiff(before = {}, after = {}) {
  const a = validateDescriptor(before, { strict: false });
  const b = validateDescriptor(after, { strict: false });
  const changed = [];
  for (const k of ["id", "version", "whenToUse", "counterExample", "skillFingerprint", "fingerprint"]) {
    if (a[k] !== b[k]) changed.push(k);
  }
  if (JSON.stringify(before.supersedes || []) !== JSON.stringify(after.supersedes || [])) changed.push("supersedes");
  return freeze({
    ok: changed.length === 0,
    changed: freeze(changed),
    from: a.version || "(unknown)",
    to: b.version || "(unknown)",
    note: changed.length ? "descriptor 已变化；请走版本链与人工复核" : "descriptor 无变化",
  });
}

/** 反例自检：坏样本必须被拒，好样本必须通过。 */
export function selfTest() {
  const good = {
    id: "pdf.summary",
    whenToUse: "当用户提供本地 PDF 且要求逐页摘要时使用",
    counterExample: "用户只是问 PDF 是什么格式，不要打开或摘要文件",
    version: "1.0.0",
    supersedes: [],
  };
  const cases = [
    ["good", validateDescriptor(good).ok === true],
    ["missing-when", validateDescriptor({ ...good, whenToUse: "" }).code === CODE.MISSING_WHEN],
    ["vague-when", validateDescriptor({ ...good, whenToUse: "通用写作助手，处理各种任务" }).code === CODE.VAGUE_WHEN],
    ["missing-counter", validateDescriptor({ ...good, counterExample: "无" }).code === CODE.MISSING_COUNTER],
    ["bad-version", validateDescriptor({ ...good, version: "latest" }).code === CODE.BAD_VERSION],
    ["version-chain", validateDescriptor({ ...good, supersedes: "1.0.0" }).code === CODE.BAD_VERSION_CHAIN],
    ["skill-md", validateDescriptor({ ...good, skillMd: "hello" }, { strict: true }).code === CODE.BAD_SKILL_MD],
    ["diff", versionDiff(good, { ...good, version: "1.0.1" }).changed.includes("version")],
  ];
  const failed = cases.filter(([, ok]) => !ok).map(([name]) => name);
  return freeze({
    ok: failed.length === 0,
    failed: freeze(failed),
    note: "descriptor 校验必须能证明该拒绝时会拒绝。",
  });
}

export default {
  CODE, validateSkillMd, validateDescriptor, versionDiff, selfTest,
};
