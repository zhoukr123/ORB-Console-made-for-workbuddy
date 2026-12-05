/* 共享规则文件治理：源只读、挂载副本可写、测试后强制 diff。
 *
 * 2026-11-17 讲义 P0-3：共用规则文件被测试静默改写，是所有「我这没问题」事故的温床。
 * 这里不碰真实用户目录、不替谁改文件，只做三件可证伪的事：
 *   ① 声明哪些路径是共用源、哪些目录只是运行时挂载副本；
 *   ② 写入目标判定：源目录一律拒绝，只有挂载副本可写；
 *   ③ 快照 diff：内容变了、被 touch 过、丢失、多出文件，全部判失败。
 *
 * `checkTouched` 默认打开：只改 mtime 不改内容也算「写过共用源」。
 * 持久化基线只存内容哈希/大小，不存 mtime（换机器/重新 checkout 会误报）；
 * 进程内测试前后快照则连 mtime 一起比，正是为了抓住「测试写了又还原」。
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";

export const CODE = Object.freeze({
  OK: "ok",
  BAD_MANIFEST: "bad-manifest",
  SOURCE_WRITE_DENIED: "source-write-denied",
  MOUNT_OUTSIDE: "mount-outside",
  CHANGED: "rule-file-changed",
  TOUCHED: "rule-file-touched",
  MISSING: "rule-file-missing",
  ADDED: "rule-file-added",
});

const norm = (p) => String(p == null ? "" : p).replace(/\\/g, "/").replace(/\/+$/, "");
const key = (p) => norm(p).toLowerCase();
const isAbs = (p) => /^[A-Za-z]:/.test(norm(p)) || norm(p).startsWith("/");
const hasTraversal = (p) => norm(p).split("/").includes("..");
const arr = (v) => (Array.isArray(v) ? v : []);

/** 目录包含关系判定：root="." 表示清单所在根；大小写与分隔符无关。 */
export function isUnder(root, target) {
  const r = key(root) || ".";
  const t = key(target);
  if (!t) return false;
  if (r === ".") return !isAbs(t) && !hasTraversal(t);
  return t === r || t.startsWith(r + "/");
}

/** 清单自检：路径必须是相对路径、不含 ..、挂载根不能覆盖共用源。 */
export function validateManifest(manifest = {}) {
  const m = manifest && typeof manifest === "object" ? manifest : {};
  const reasons = [];
  const sources = arr(m.sourcePaths).map(norm);
  const mounts = arr(m.mountRoots).map(norm);
  if (!sources.length) reasons.push("sourcePaths 不能为空");
  if (!mounts.length) reasons.push("mountRoots 不能为空");
  for (const p of [...sources, ...mounts]) {
    if (isAbs(p)) reasons.push("路径必须是相对路径: " + p);
    if (hasTraversal(p)) reasons.push("路径不许含 ..: " + p);
  }
  if (new Set(sources.map(key)).size !== sources.length) reasons.push("sourcePaths 有重复");
  if (new Set(mounts.map(key)).size !== mounts.length) reasons.push("mountRoots 有重复");
  for (const s of sources) {
    if (mounts.some((r) => isUnder(r, s))) reasons.push("挂载根覆盖了共用源: " + s);
  }
  return Object.freeze({
    ok: reasons.length === 0,
    code: reasons.length ? CODE.BAD_MANIFEST : CODE.OK,
    reasons: Object.freeze(reasons),
    manifest: Object.freeze({
      version: Number(m.version) || 1,
      root: norm(m.root) || ".",
      sourcePaths: Object.freeze(sources),
      mountRoots: Object.freeze(mounts),
      baseline: norm(m.baseline) || "governance/rule-file-baseline.json",
    }),
  });
}

/** 路径分类：源 / 挂载副本 / 越界。源优先，避免挂载根写宽了误伤。 */
export function classifyPath(pathInput, manifest = {}) {
  const p = norm(pathInput);
  const cfg = validateManifest(manifest).manifest;
  if (cfg.sourcePaths.some((s) => key(s) === key(p))) return "source";
  if (cfg.mountRoots.some((r) => isUnder(r, p))) return "mount";
  return "outside";
}

/** 写入闸门：共用源永远拒；挂载副本放行；越界路径拒。 */
export function assertWritableTarget(input = {}, manifest = {}) {
  const o = input && typeof input === "object" ? input : {};
  const target = norm(o.path ?? o.target);
  const kind = classifyPath(target, manifest);
  if (kind === "source") {
    return Object.freeze({
      ok: false, code: CODE.SOURCE_WRITE_DENIED, kind, target,
      note: "共用规则源文件只读；要改就改版本库里的源并重建基线，测试不许写这里。",
    });
  }
  if (kind === "mount") {
    return Object.freeze({ ok: true, code: CODE.OK, kind, target, note: "运行时挂载副本允许写入。" });
  }
  return Object.freeze({
    ok: false, code: CODE.MOUNT_OUTSIDE, kind, target,
    note: "目标既不是已声明的共用源，也不在挂载副本目录内；fail-closed 拒绝。",
  });
}

export function hashBytes(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

/** 取单文件事实。读失败（除 ENOENT）一律抛出，绝不当成「没变化」。 */
export async function fileFacts(absPath, adapters = {}) {
  const readFile = adapters.readFile || fs.readFile;
  const stat = adapters.stat || fs.stat;
  const p = String(absPath ?? "");
  try {
    const [buf, st] = await Promise.all([readFile(p), stat(p)]);
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf));
    return Object.freeze({
      path: p,
      size: b.length,
      sha256: hashBytes(b),
      mtimeMs: Number.isFinite(Number(st && st.mtimeMs)) ? Number(st.mtimeMs) : null,
      missing: false,
    });
  } catch (e) {
    if (e && (e.code === "ENOENT" || e.code === "ENOTDIR")) {
      return Object.freeze({ path: p, size: 0, sha256: "", mtimeMs: null, missing: true });
    }
    throw e;
  }
}

/** 快照一组文件；fs 适配器可注入，测试全程不碰真实共用源。 */
export async function snapshotFiles(paths, adapters = {}) {
  const list = arr(paths).map((p) => String(p ?? "")).filter(Boolean).sort();
  const files = await Promise.all(list.map((p) => fileFacts(p, adapters)));
  const now = typeof (adapters && adapters.now) === "function" ? adapters.now() : Date.now();
  return Object.freeze({ at: Number(now) || 0, files: Object.freeze(files) });
}

/** 持久化基线不带 mtime；换机器/重新 checkout 不该误报。 */
export function stripVolatile(snapshot = {}) {
  return Object.freeze({
    at: Number(snapshot && snapshot.at) || 0,
    files: Object.freeze(arr(snapshot && snapshot.files).map((f) => Object.freeze({
      path: String(f && f.path || ""),
      size: Number(f && f.size) || 0,
      sha256: String(f && f.sha256 || ""),
      missing: Boolean(f && f.missing),
    }))),
  });
}

/** 前后快照比对：内容变 / 被 touch / 丢失 / 多出，任一条都判失败。 */
export function diffSnapshots(before = {}, after = {}, opts = {}) {
  const checkTouched = opts.checkTouched !== false;
  const b = new Map(arr(before.files).map((f) => [key(f.path), f]));
  const a = new Map(arr(after.files).map((f) => [key(f.path), f]));
  const changed = [];
  const touched = [];
  const missing = [];
  const added = [];
  const codes = new Set();

  for (const [k, old] of b.entries()) {
    const cur = a.get(k);
    const p = String(old.path || k);
    if (!cur || cur.missing) {
      missing.push(p); codes.add(CODE.MISSING); continue;
    }
    if (String(old.sha256 || "") !== String(cur.sha256 || "") ||
        Number(old.size) !== Number(cur.size) ||
        Boolean(old.missing) !== Boolean(cur.missing)) {
      changed.push(p); codes.add(CODE.CHANGED); continue;
    }
    if (checkTouched && old.mtimeMs != null && cur.mtimeMs != null && old.mtimeMs !== cur.mtimeMs) {
      touched.push(p); codes.add(CODE.TOUCHED);
    }
  }
  for (const [k, cur] of a.entries()) {
    if (!b.has(k) && !cur.missing) {
      added.push(String(cur.path || k)); codes.add(CODE.ADDED);
    }
  }
  const ok = codes.size === 0;
  return Object.freeze({
    ok,
    code: ok ? CODE.OK : [...codes].sort().join(","),
    changed: Object.freeze(changed),
    touched: Object.freeze(touched),
    missing: Object.freeze(missing),
    added: Object.freeze(added),
    note: ok
      ? "共用规则源无内容改动、无 touch、无增删。"
      : "检测到共用规则源被写入或替换；视为测试缺陷，阻断提交。",
  });
}

/** 反例自检：必须证明「该失败时会失败」，否则审计不可信。 */
export function selfTest() {
  const base = { at: 1, files: [{ path: "rules/a.md", size: 3, sha256: "aaa", mtimeMs: 1, missing: false }] };
  const clean = { at: 2, files: [{ path: "rules/a.md", size: 3, sha256: "aaa", mtimeMs: 1, missing: false }] };
  const cases = [
    ["clean", diffSnapshots(base, clean).ok === true],
    ["changed", diffSnapshots(base, { files: [{ ...base.files[0], sha256: "bbb" }] }).ok === false],
    ["touched", diffSnapshots(base, { files: [{ ...base.files[0], mtimeMs: 2 }] }).ok === false],
    ["missing", diffSnapshots(base, { files: [] }).ok === false],
    ["added", diffSnapshots(base, { files: [...base.files, { path: "rules/b.md", size: 1, sha256: "ccc", mtimeMs: 1 }] }).ok === false],
    ["source-denied", assertWritableTarget({ path: "ruleCompliance.mjs" }, {
      sourcePaths: ["ruleCompliance.mjs"], mountRoots: ["governance/mounts"], root: ".",
    }).code === CODE.SOURCE_WRITE_DENIED],
    ["mount-allowed", assertWritableTarget({ path: "governance/mounts/ruleCompliance.mjs" }, {
      sourcePaths: ["ruleCompliance.mjs"], mountRoots: ["governance/mounts"], root: ".",
    }).ok === true],
  ];
  const failed = cases.filter(([, ok]) => !ok).map(([name]) => name);
  return Object.freeze({
    ok: failed.length === 0,
    failed: Object.freeze(failed),
    note: "规则守卫自身必须能抓到故意违规；自检不过时 diff 结果不可信。",
  });
}

export default {
  CODE, isUnder, validateManifest, classifyPath, assertWritableTarget,
  hashBytes, fileFacts, snapshotFiles, stripVolatile, diffSnapshots, selfTest,
};
