/* C-3 角色包存储与生命周期（2026-11-13）。
 *
 * 分工：characterPack.mjs 只判断「这个包能不能装」，本模块负责「装到哪、怎么换、怎么删」。
 * 校验逻辑一行不复写在渲染层 —— 渲染层拿到的是已经过校验的清单。
 *
 * 三条设计取舍：
 *   1. **安装是原子的**：先写 `<root>/.staging/<id>-<ts>/`，校验通过再 rename 到 `<root>/<id>/`。
 *      直接往目标目录写，中途断电或崩溃就会留下半装状态 —— 那种包最难查，
 *      因为列表里有它、点开却缺图。rename 在同一分区内是原子的。
 *   2. **内置包不进存储**：`orb-builtin` 由 builtinManifest() 直接给出，永远可用、不可删。
 *      用户装同名 id 会被拒（不能让用户包顶替内置包，否则删了包球就没了）。
 *   3. **外部渲染器目录由 ORB 定死**：`<root>/<id>/live/`。用户包只能约定文件名通配，
 *      不能指定路径 —— 否则等于给了它一个任意写入点。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import {
  parseManifest, checkPack, checkCompleteness, locateManifest,
  builtinManifest, summaryOf, safeRel, looksLikeVrm, LIMITS, DENY, RENDERER,
} from './characterPack.mjs';

export const BUILTIN_ID = 'orb-builtin';
export const ROOT_DIRNAME = 'characters';
export const ACTIVE_FILE = 'active.json';
export const STAGING_DIR = '.staging';

const MIME = Object.freeze({
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
});

const freeze = (v) => Object.freeze(v);

export function mimeOf(rel) {
  return MIME[path.extname(String(rel || '')).toLowerCase()] || 'application/octet-stream';
}

/* 目录名只允许安全 id：这里再挡一次，防止调用方绕过 parseManifest 直接传 id。 */
const safeId = (raw) => {
  const s = String(raw || '').trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,31}$/.test(s) ? s : '';
};

export function createCharacterStore(opts = {}) {
  const root = String(opts.root || '');
  if (!root) throw new Error('characterStore: 需要 root 目录');
  const clock = typeof opts.clock === 'function' ? opts.clock : () => Date.now();
  const dirOf = (id) => path.join(root, id);
  const liveDirOf = (id) => path.join(root, id, 'live');
  let installed = 0;
  let removed = 0;
  let rejected = 0;

  function ensureRoot() {
    fs.mkdirSync(root, { recursive: true });
  }

  /* ---------------- 读 ---------------- */

  function list() {
    ensureRoot();
    const out = [];
    let ents = [];
    try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch { ents = []; }
    for (const e of ents) {
      if (!e.isDirectory() || e.name === STAGING_DIR || e.name.startsWith('.')) continue;
      const id = safeId(e.name);
      if (!id) continue;
      const m = readManifest(id);
      if (m) out.push(summaryOf(m));
    }
    /* 内置包永远排第一：它是兜底，用户不该看到"一个都没装"的空列表。 */
    return freeze([summaryOf(builtinManifest()), ...out]);
  }

  function readManifest(id) {
    const dir = dirOf(id);
    for (const name of ['orb.character.json', 'character.json']) {
      try {
        const raw = fs.readFileSync(path.join(dir, name), 'utf8');
        const r = parseManifest(raw);
        if (r.ok) return r.manifest;
      } catch { /* 换下一个候选 */ }
    }
    return null;
  }

  function get(id) {
    const s = safeId(id);
    if (!s) return null;
    if (s === BUILTIN_ID) return builtinManifest();
    return readManifest(s);
  }

  function exists(id) {
    const s = safeId(id);
    if (!s) return false;
    if (s === BUILTIN_ID) return true;
    try { return fs.statSync(dirOf(s)).isDirectory(); } catch { return false; }
  }

  /* ---------------- 激活 ---------------- */

  function activeId() {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(root, ACTIVE_FILE), 'utf8'));
      const s = safeId(j && j.id);
      /* 记着的包被删了 → 静默回落到内置，不让球变成空白 */
      if (s && exists(s)) return s;
    } catch { /* 没文件就是没设过 */ }
    return BUILTIN_ID;
  }

  function activate(id) {
    const s = safeId(id);
    if (!s) return freeze({ ok: false, code: DENY.BAD_ID, reason: 'id 不合法' });
    if (!exists(s)) return freeze({ ok: false, code: DENY.MISSING_FILE, reason: '这个角色包没装' });
    ensureRoot();
    try {
      fs.writeFileSync(path.join(root, ACTIVE_FILE), JSON.stringify({ id: s, at: clock() }), 'utf8');
    } catch (e) {
      return freeze({ ok: false, code: 'write-failed', reason: String((e && e.message) || e) });
    }
    return freeze({ ok: true, id: s, active: s });
  }

  /* ---------------- 装 ---------------- */

  /**
   * 只校验、不落盘。给「拖进来先看一眼」用：用户确认之前磁盘上不该有任何变化。
   * @returns {{ok:true, manifest:object, files:Array, totalBytes:number} | {ok:false, code:string, reason:string}}
   */
  function validate(rawFiles, manifestRaw) {
    const files = Array.isArray(rawFiles) ? rawFiles : [];
    if (!files.length) return freeze({ ok: false, code: DENY.BAD_INPUT, reason: '包里没有文件' });

    /* 第一道：体积 / 类型 / 路径（不吃内容，只吃路径与体积） */
    const pre = checkPack(files.map((f) => ({ path: f.path, size: f.data ? f.data.length : 0 })));
    if (!pre.ok) return freeze(pre);

    /* 第二道：清单 */
    let raw = manifestRaw;
    if (raw == null) {
      const mp = locateManifest(pre.files);
      if (!mp) return freeze({ ok: false, code: DENY.NO_ENTRY, reason: '包里没有角色清单（orb.character.json）' });
      const src = files.find((f) => safeRel(f.path) === mp);
      if (!src) return freeze({ ok: false, code: DENY.MISSING_FILE, reason: '清单文件读取不到' });
      raw = src.data.toString('utf8');
    }
    const pm = parseManifest(raw);
    if (!pm.ok) return freeze(pm);
    if (pm.manifest.id === BUILTIN_ID) {
      return freeze({ ok: false, code: DENY.BAD_ID, reason: '不能占用内置角色 id' });
    }

    /* 第三道：清单里提到的图必须真的在包里 */
    const complete = checkCompleteness(pm.manifest, pre.files);
    if (!complete.ok) return freeze(complete);

    /* 第四道：VRM 包要过魔数。**只认前 4 字节，不解析模型内容** ——
       ORB 不渲染 VRM，所以它没有能力也没有资格去判断模型好坏；
       但"把 demo.gif 改名成 avatar.vrm"这种假包必须在这一步拦住，
       否则用户装完只会看到一个空球，然后在错误的地方排查。 */
    if (pm.manifest.model) {
      const src = files.find((f) => safeRel(f.path) === pm.manifest.model);
      if (!src || !looksLikeVrm(src.data)) {
        return freeze({ ok: false, code: DENY.BAD_EXT,
          reason: '这不是一个 VRM 模型文件（按 glTF 魔数判断，不看扩展名）：' + pm.manifest.model });
      }
    }

    return freeze({ ok: true, manifest: pm.manifest, files: freeze(pre.files), totalBytes: pre.totalBytes });
  }

  /**
   * 安装一个角色包。
   * @param {{files: Array<{path:string, data:Buffer}>, manifestRaw?: string}} input
   *   manifestRaw 不给时从包里自动定位清单文件。
   */
  function install(input = {}) {
    const o = input && typeof input === 'object' ? input : {};
    const files = Array.isArray(o.files) ? o.files : [];

    const v = validate(files, o.manifestRaw);
    if (!v.ok) { rejected += 1; return freeze(v); }
    const manifest = v.manifest;

    /* 原子落地：staging 写全 → rename 覆盖 */
    ensureRoot();
    const stage = path.join(root, STAGING_DIR, manifest.id + '-' + clock());
    let replaced = false;
    try {
      fs.mkdirSync(stage, { recursive: true });
      for (const f of files) {
        const rel = safeRel(f.path);
        if (!rel) continue;
        const dest = path.resolve(stage, rel);
        /* 纵深防御：safeRel 已挡上跳，这里再核一次真实路径 */
        if (dest !== stage && !dest.startsWith(stage + path.sep)) continue;
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, f.data);
      }
      const target = dirOf(manifest.id);
      /* 升级：旧的先挪开再删，避免 rename 到已存在目录时在不同平台上行为不一致 */
      if (fs.existsSync(target)) {
        const trash = path.join(root, STAGING_DIR, manifest.id + '-old-' + clock());
        fs.renameSync(target, trash);
        fs.rmSync(trash, { recursive: true, force: true });
        replaced = true;
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.renameSync(stage, target);
    } catch (e) {
      try { fs.rmSync(stage, { recursive: true, force: true }); } catch {}
      rejected += 1;
      return freeze({ ok: false, code: 'write-failed', reason: String((e && e.message) || e) });
    } finally {
      /* staging 里可能还剩空父目录，不清理会越积越多 */
      try { fs.rmdirSync(path.join(root, STAGING_DIR)); } catch {}
    }

    installed += 1;
    return freeze({
      ok: true, id: manifest.id, replaced,
      summary: summaryOf(manifest), active: activeId(),
    });
  }

  function remove(id) {
    const s = safeId(id);
    if (!s) return freeze({ ok: false, code: DENY.BAD_ID, reason: 'id 不合法' });
    if (s === BUILTIN_ID) return freeze({ ok: false, code: 'builtin-protected', reason: '内置角色不能删' });
    if (!exists(s)) return freeze({ ok: false, code: DENY.MISSING_FILE, reason: '这个角色包没装' });
    try {
      fs.rmSync(dirOf(s), { recursive: true, force: true });
    } catch (e) {
      return freeze({ ok: false, code: 'remove-failed', reason: String((e && e.message) || e) });
    }
    removed += 1;
    /* activeId() 内部已经处理「指向不存在的包 → 回落内置」，这里直接读即可。 */
    return freeze({ ok: true, id: s, active: activeId() });
  }

  /* ---------------- 取资源 ---------------- */

  /**
   * 读一张图给渲染层。只认包内相对路径，且必须在角色目录内。
   * @returns {{ok:true, mime:string, data:Buffer, bytes:number} | {ok:false, code:string, reason:string}}
   */
  function asset(id, rel) {
    const s = safeId(id);
    if (!s) return freeze({ ok: false, code: DENY.BAD_ID, reason: 'id 不合法' });
    if (s === BUILTIN_ID) return freeze({ ok: false, code: 'builtin-external', reason: '内置资源由页面自身加载' });
    const r = safeRel(rel);
    if (!r) return freeze({ ok: false, code: DENY.BAD_PATH, reason: '路径不安全' });
    const base = dirOf(s);
    const full = path.resolve(base, r);
    if (full !== base && !full.startsWith(base + path.sep)) {
      return freeze({ ok: false, code: DENY.BAD_PATH, reason: '越出角色目录' });
    }
    let data;
    try { data = fs.readFileSync(full); } catch { return freeze({ ok: false, code: DENY.MISSING_FILE, reason: '文件不存在：' + r }); }
    if (data.length > LIMITS.maxEntryBytes) {
      return freeze({ ok: false, code: DENY.TOO_BIG, reason: '文件超过单张上限' });
    }
    return freeze({
      ok: true, mime: mimeOf(r), data, bytes: data.length,
      /* 用内容哈希做缓存键：用户覆盖同名文件后，页面能立刻看到新图而不是旧缓存。 */
      etag: crypto.createHash('sha256').update(data).digest('hex').slice(0, 16),
    });
  }

  /* 外部渲染器目录：由 ORB 创建，用户程序往里写帧。返回绝对路径供说明文案使用。
     VRM 包同样适用 —— 模型交给外部 host 渲染成帧，这一点就是"只做接口"的落点。
     别的档位不给目录：给了一个永远不会有人写的目录，只会让人以为哪里配错了。 */
  function liveDir(id) {
    const s = safeId(id);
    if (!s || s === BUILTIN_ID) return '';
    const m = readManifest(s);
    if (!m || !m.external) return '';
    if (m.renderer !== RENDERER.EXTERNAL && m.renderer !== RENDERER.VRM) return '';
    const dir = liveDirOf(s);
    try { fs.mkdirSync(dir, { recursive: true }); } catch { return ''; }
    return dir;
  }

  /* 读外部渲染器最新一帧。没有就返回 null —— 由上层决定显示什么兜底。 */
  function latestFrame(id) {
    const s = safeId(id);
    if (!s || s === BUILTIN_ID) return null;
    const m = readManifest(s);
    /* VRM 包借同一条写帧通道：模型由外部 host 渲染，ORB 只负责显示最新一帧。 */
    if (!m || !m.external) return null;
    const frameChannel = m.renderer === RENDERER.EXTERNAL || m.renderer === RENDERER.VRM;
    if (!frameChannel) return null;
    const dir = liveDirOf(s);
    const want = String(m.external.pattern || 'frame.png');
    /* 约定只允许固定文件名或单星号前缀，不做递归匹配 —— 递归匹配等于给了任意读路径。 */
    const star = want.indexOf('*');
    let pick = '';
    if (star < 0) {
      pick = want;
    } else {
      const prefix = want.slice(0, star);
      let ents = [];
      try { ents = fs.readdirSync(dir); } catch { return null; }
      const cand = ents.filter((n) => n.startsWith(prefix) && /\.(png|gif|webp|jpg|jpeg|bmp|avif)$/i.test(n)).sort();
      pick = cand.length ? cand[cand.length - 1] : '';
    }
    if (!pick) return null;
    return asset(s, 'live/' + pick);
  }

  function stats() {
    ensureRoot();
    let dirs = 0;
    let bytes = 0;
    try {
      for (const e of fs.readdirSync(root, { withFileTypes: true })) {
        if (!e.isDirectory() || e.name === STAGING_DIR || e.name.startsWith('.')) continue;
        dirs += 1;
        try { bytes += dirSize(dirOf(e.name)); } catch {}
      }
    } catch {}
    return freeze({
      root, installed, removed, rejected,
      userPacks: dirs, bytes, active: activeId(),
      builtin: BUILTIN_ID,
      limits: freeze({ ...LIMITS }),
    });
  }

  function dirSize(dir) {
    let n = 0;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) n += dirSize(p);
      else { try { n += fs.statSync(p).size; } catch {} }
    }
    return n;
  }

  return freeze({
    list, get, exists, install, validate, remove, activate, activeId, asset, liveDir, latestFrame, stats,
  });
}

export default { createCharacterStore, mimeOf, BUILTIN_ID, ROOT_DIRNAME, ACTIVE_FILE, STAGING_DIR };
