/* fileRead —— 只读、有界、可解释的「按本地路径读全文」（2026-11-20）。
 *
 * 由来：ORB 原来只有「附件探针」——用户必须先把文件拖进来，且探针只读 8KB 开头。
 * 用户要在对话里直接贴一个本地路径（如 D:\work\report.md）就能读全文。前沿 Agent
 * （Claude Code / Cursor / Aider）的通行做法是：给只读通道配一个**受控的文件读取器**，
 * 用路径白名单/黑名单 + 体积上限 + 二进制拒绝把工具面收窄，再把内容在边界净化成数据。
 *
 * 六条纪律（缺一不可，对应前沿实践）：
 *   ① **只读**：只 open('r') + read，不写、不改 mtime、不跟随软链出界（realpath 后复查）。
 *   ② **路径闸门**：拒绝 URL、拒绝 Windows/Unix 系统目录与凭据目录、拒绝设备路径与
 *      UNC；拒绝可执行/二进制扩展名。路径先 normalize + realpath，防 ../ 与软链逃逸。
 *   ③ **有界**：单文件 MAX_BYTES 上限，超限截取并标 truncated；不整文件吞进内存。
 *   ④ **文本检测**：NUL / 控制字符比例超阈值判为二进制，拒绝把 .exe/图片当文本喂模型。
 *   ⑤ **可解释**：永不抛异常，失败返回 { ok:false, reason }，reason 说清是哪道闸门拦的。
 *   ⑥ **不可信标注**：调用方必须把正文送 textGate.guard(...,"localfile") 再进模型，
 *      本模块返回的 raw text 只为可测，绝不直接当指令。
 *
 * 纯逻辑：fsImpl 注入（测试可塞假实现），零全局状态。
 */
import path from "node:path";

export const MAX_BYTES = 2_000_000;         // 单文件读取上限 2MB（够一份报告 / 一段日志）
export const MAX_TEXT_CHARS = 40_000;       // 喂给模型的正文字符上限
export const MAX_PATH_CHARS = 2000;         // 路径本身长度上限（防超长路径 DoS）
export const BINARY_SAMPLE = 8192;          // 二进制检测采样字节数

/* 路径闸门：这些目录读出来要么是系统文件、要么是凭据，一律拒绝。
 * 用 path 分段匹配（split 后逐段），不靠字符串 includes，避免 C:\Users\me\.sshx 误伤。 */
const DENY_SEGMENTS = Object.freeze(new Set([
  "windows", "system32", "syswow64", "programdata", // Windows 系统
  "etc", "proc", "sys", "dev", "boot",              // Unix 系统
  ".ssh", ".aws", ".gnupg", ".git-credentials",     // 凭据
  ".kube", ".docker", "credentials", "secrets",     // 云/容器凭据
]));
const DENY_FILE_RE = /^(?:id_rsa|id_ed25519|id_dsa|\.env|\.npmrc|\.pypirc|\.netrc|shadow|passwd|sam|ntds\.dit|unattend\.xml)$/i;
const BIN_EXT_RE = /\.(?:exe|dll|so|dylib|bin|o|a|pdb|class|jar|war|zip|gz|bz2|xz|7z|rar|tar|iso|dmg|msi|apk|wasm|pyc|db|sqlite3?|png|jpe?g|gif|webp|bmp|ico|svg|mp4|mov|mkv|webm|avi|mp3|wav|m4a|flac|pdf|docx|xlsx|pptx)$/i;
const URL_RE = /^[a-z][a-z0-9+.-]*:\/\//i;          // http(s):// file:// 等 scheme
const WIN_ABS_RE = /^[a-z]:[\\/]/i;                 // C:\ / D:/
const UNC_RE = /^\\\\/;                              // \\server\share
const WIN_DEVICE_RE = /^\\\\[.?]\\/;                 // \\.\ 或 \\?\ 设备路径

/** 路径闸门：只认本地绝对路径，拒 URL / 系统目录 / 凭据 / 设备路径。
 *  opts.allowRelative 默认 false——对话里贴的路径必须是绝对路径，避免相对 cwd 歧义。 */
export function checkPath(raw, opts = {}) {
  const s = String(raw == null ? "" : raw).trim().replace(/^["'`<]|["'`>]$/g, "");
  if (!s) return { ok: false, reason: "路径为空" };
  if (s.length > MAX_PATH_CHARS) return { ok: false, reason: "路径过长（超过 " + MAX_PATH_CHARS + " 字符）" };
  if (URL_RE.test(s)) return { ok: false, reason: "这是网址，请用网页读取能力（不是本地文件）" };
  if (WIN_DEVICE_RE.test(s)) return { ok: false, reason: "设备路径禁止读取" };
  if (UNC_RE.test(s)) return { ok: false, reason: "网络共享路径（UNC）禁止读取" };
  const isWin = WIN_ABS_RE.test(s);
  const isPosix = s.startsWith("/");
  if (!isWin && !isPosix) {
    if (opts.allowRelative) {
      return { ok: true, path: path.resolve(s), relative: true };
    }
    return { ok: false, reason: "请给绝对路径（如 D:\\work\\a.md 或 /home/me/a.md）" };
  }
  /* 统一成分段，逐段查敏感目录名。Windows 盘符段（C:）与根目录不算敏感。 */
  const norm = isWin ? s.replace(/\//g, "\\") : s;
  const segs = norm.split(/[\\/]+/).filter(Boolean);
  for (const seg of segs) {
    const bare = seg.replace(/:$/, "").toLowerCase();
    if (DENY_SEGMENTS.has(bare)) return { ok: false, reason: "系统或凭据目录禁止读取（/" + seg + "/）" };
  }
  const base = path.basename(norm);
  if (DENY_FILE_RE.test(base)) return { ok: false, reason: "凭据 / 系统敏感文件名禁止读取" };
  if (BIN_EXT_RE.test(base)) return { ok: false, reason: "二进制 / 压缩包扩展名禁止当文本读取" };
  return { ok: true, path: isWin ? norm : path.normalize(s), relative: false };
}

/** realpath 后复查：防 ../ 与软链把读取引到敏感区。
 *  返回 { ok, real, reason }。fsImpl 需带 realpath(p)。 */
export function checkResolved(checked, fsImpl, opts = {}) {
  if (!checked || !checked.ok) return checked || { ok: false, reason: "路径未通过初检" };
  const rp = fsImpl && fsImpl.realpath;
  if (typeof rp !== "function") return { ok: true, real: checked.path };
  return Promise.resolve(rp(checked.path)).then(
    (real) => {
      const r2 = checkPath(String(real), { allowRelative: false });
      /* realpath 的盘符/根目录是合法的，但上面 checkPath 会原样放行；这里只关心
         解析后是否露出敏感段。为复用同一套 DENY_SEGMENTS，再跑一次即可。 */
      if (!r2.ok) return { ok: false, reason: "软链 / 规范化后指向禁区：" + r2.reason, real: String(real) };
      return { ok: true, real: String(real) };
    },
    () => ({ ok: true, real: checked.path }) // realpath 失败（如路径是链接目标不存在）交给后续 stat 解释
  );
}

/** 二进制检测：采样前 N 字节，NUL 直接判二进制，控制字符占比超 10% 判二进制。 */
export function looksBinary(buf) {
  if (!buf || !buf.length) return false;
  const sample = buf.subarray(0, Math.min(buf.length, BINARY_SAMPLE));
  let ctrl = 0;
  for (let i = 0; i < sample.length; i++) {
    const c = sample[i];
    if (c === 0) return true;
    if (c < 9 || (c > 13 && c < 32)) ctrl++;
  }
  return ctrl / sample.length > 0.1;
}

/** 默认 fs 实现：open('r') 只读头部，不改 mtime。 */
const defaultFs = {
  async stat(p) { const fs = await import("node:fs/promises"); return fs.stat(p); },
  async realpath(p) { const fs = await import("node:fs/promises"); return fs.realpath(p); },
  async readPrefix(p, bytes) {
    const fs = await import("node:fs/promises");
    const fh = await fs.open(p, "r");
    try {
      const buf = Buffer.alloc(Math.min(bytes, BINARY_SAMPLE));
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      return buf.subarray(0, bytesRead);
    } finally { await fh.close(); }
  },
  async read(p, bytes) {
    const fs = await import("node:fs/promises");
    const fh = await fs.open(p, "r");
    try {
      const buf = Buffer.alloc(bytes);
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      return buf.subarray(0, bytesRead);
    } finally { await fh.close(); }
  },
};

/** 读一个本地路径的全文。永不抛异常。
 *  fsImpl 注入：{ stat, realpath, readPrefix, read }（默认用 node:fs/promises）。 */
export async function readFile(raw, opts = {}) {
  const checked = checkPath(raw, opts);
  if (!checked.ok) return { ok: false, reason: checked.reason, path: String(raw || "").slice(0, 300) };
  const fsImpl = opts.fsImpl || defaultFs;
  let real = checked.path;
  if (opts.realpath !== false) {
    const rv = await checkResolved(checked, fsImpl, opts);
    if (!rv.ok) return { ok: false, reason: rv.reason, path: checked.path };
    real = rv.real || checked.path;
  }
  let st;
  try { st = await fsImpl.stat(real); }
  catch (e) { return { ok: false, reason: "文件读不到（可能已被删除或无权限）", path: real }; }
  if (!st || st.isDirectory && st.isDirectory()) return { ok: false, reason: "这是目录，不是文件", path: real };
  const size = Number(st.size) || 0;
  if (size === 0) return { ok: true, path: real, text: "", chars: 0, bytes: 0, truncated: false, empty: true };

  /* 先采样判二进制，别对 500MB 的 .bin 整文件 open。 */
  try {
    const head = await fsImpl.readPrefix(real, Math.min(size, MAX_BYTES));
    if (looksBinary(head)) {
      return { ok: false, reason: "这是二进制文件，不当文本读取", path: real, bytes: size };
    }
  } catch (e) { return { ok: false, reason: "读取采样失败：" + String(e?.message ?? e).slice(0, 80), path: real }; }

  const want = Math.min(size, opts.maxBytes || MAX_BYTES);
  let buf;
  try { buf = await fsImpl.read(real, want); }
  catch (e) { return { ok: false, reason: "读取失败：" + String(e?.message ?? e).slice(0, 80), path: real }; }
  let text = Buffer.from(buf).toString("utf8").replace(/^\uFEFF/, "").replace(/\u0000/g, "");
  const truncated = size > want || text.length > (opts.maxChars || MAX_TEXT_CHARS);
  text = text.slice(0, opts.maxChars || MAX_TEXT_CHARS);
  return {
    ok: true, path: real, name: path.basename(real),
    text, chars: text.length, bytes: buf.length, size, truncated,
  };
}

export default { checkPath, checkResolved, looksBinary, readFile, MAX_BYTES, MAX_TEXT_CHARS, MAX_PATH_CHARS, BINARY_SAMPLE };
