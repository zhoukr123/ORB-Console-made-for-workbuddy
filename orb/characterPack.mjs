/* C-3 characterPack —— 可安装角色包的契约与校验（2026-11-13）。
 *
 * 由来：用户问「插件系统能否让用户自行安装 Live2D 角色包」。
 * 查清后结论是「技术上能，但 Live2D 不能碰」——
 *   Live2D 官方把「用户自装形象 + 宿主渲染」定义为 Expandable Application（avatar system），
 *   即使个人零营收也需逐作品审核签约，小规模豁免不适用；而 ORB 会对外开源分发。
 *   所以这条路改走**零第三方 SDK**：把 ORB 已有的角色表情系统开放成包。
 *
 * 关键发现（决定了本模块的形态）：
 *   ball.html 早就有完整的角色系统 —— GIF_SRC 七张内置动图、IDLE_POOL 待机抽签袋、
 *   AFFINITY 六种人格的偏好映射、onAvatar 换底图、onCharacter 传开关与时长表。
 *   缺的不是渲染能力，是**这张表写死在代码里、用户换不了整套**。
 *   于是本模块只做两件事：定义包长什么样、判断一个包能不能装。
 *   播放逻辑一行不重写 —— 用户装的包和内置包走完全同一条路径，行为天然一致。
 *
 * 安全边界（比功能重要）：
 *   包内**只允许图片与清单**，任何脚本/可执行文件一律整包拒绝。
 *   渲染层用 data: URL 收图，插件永远拿不到执行权 ——
 *   pluginHost「不做动态 import」那条边界在这里继续保持。
 */
import path from 'node:path';

export const SCHEMA = 'orb-character/1';

/** 三个渲染档 + 一个只做契约的 VRM 档。刻意只有这几档：
 *  static / anim 全部能用 <img src> 实现，不引入 canvas / WebGL / 第三方 JS；
 *  external 把渲染权交给用户程序，ORB 一行第三方代码都不执行。
 *
 *  VRM（2026-11-14 用户口径「vrm 也只做接口，不自己做」）：
 *  这一档**不内嵌任何 3D 引擎**，也不解析模型。它只负责三件事 ——
 *    ① 认得出这是一个 VRM 包（清单里 model 字段 + 魔数校验）；
 *    ② 给它单独的体积档（模型连带贴图常 20~60MB，图片的 8MB 卡死这条路）；
 *    ③ 把它接到已经存在的两条显示通道上：base 占位图 / external 写帧目录。
 *  真正的渲染必须由外部 host 完成（往 live/ 写帧，ORB 照 old 显示）。
 *  这样做的好处是 VRM 崩了不会带崩 ORB，也不用为了一个模型去背 three.js。 */
export const RENDERER = Object.freeze({
  /* 一张静态图。最省，也最像"换了个皮肤"。 */
  STATIC: 'static',
  /* 动图（GIF / APNG / 动态 WebP），浏览器自己播，零 JS 逻辑。 */
  ANIM: 'anim',
  /* 外部渲染器：用户自己的程序往约定目录写帧，ORB 只负责显示。
     这条路让用户能用任意技术栈（Live2D / Unity / 自绘），而 ORB 一行第三方代码都不执行。 */
  EXTERNAL: 'external',
  /* VRM 模型包：契约先行，渲染外置。不装 three.js，不跑 WebGL。 */
  VRM: 'vrm',
});

/* 受支持的全部模型扩展名，与 checkEntry 的 MODEL_EXT 同源。 */
export const MODEL_KEYS = Object.freeze(['.vrm']);

/** 表情键。前七个与 ball.html 内置的完全同名，这样用户包可以只覆盖其中几张。 */
export const EXPR = Object.freeze([
  'greet', 'idle', 'loading', 'think', 'nod', 'shy', 'sleep', 'done',
]);
export const EXPR_IDS = Object.freeze([...EXPR]);
/* 内置那套里没有 idle，待机是从 IDLE_POOL 抽的；这里把 idle 单列，允许包直接给一张常驻。 */
export const EXPR_OPTIONAL = Object.freeze(['idle']);

export const LIMITS = Object.freeze({
  maxFiles: 400,
  /* 单文件上限与插件包（pluginPack.PACK_LIMITS.maxFileBytes）对齐到 8MB：
     全屏待机 GIF 压实后常在 4~6MB，卡 4MB 会让正经的包装不上。 */
  maxEntryBytes: 8 * 1024 * 1024,
  maxTotalBytes: 24 * 1024 * 1024,
  /* VRM 单独一档：一个 .vrm 连带内嵌贴图常在 20~60MB，塞进 8MB 等于把这条路封死。
     整包上限也随之抬高 —— 但只在这个包里真有 .vrm 时才用高的一档，
     纯图片包仍然受 24MB 约束，不给它顺带放宽的机会。 */
  maxModelBytes: 64 * 1024 * 1024,
  maxTotalBytesWithModel: 96 * 1024 * 1024,
  maxManifestBytes: 64 * 1024,
  idMaxLen: 32,
  nameMaxLen: 40,
});

export const DENY = Object.freeze({
  BAD_INPUT: 'bad-input',
  BAD_SCHEMA: 'bad-schema',
  BAD_ID: 'bad-id',
  BAD_PATH: 'bad-path',
  BAD_EXT: 'bad-extension',
  SCRIPT: 'script-not-allowed',
  TOO_BIG: 'too-big',
  TOO_MANY: 'too-many-files',
  NO_ENTRY: 'missing-entry',
  MISSING_FILE: 'missing-file',
  BAD_FIELD: 'bad-field',
});

/* 只认这些图片扩展名。APNG 就是 png，动态 webp 就是 webp，都不例外。 */
const IMG_EXT = new Set(['.png', '.gif', '.webp', '.jpg', '.jpeg', '.bmp', '.avif']);
/* 3D 模型：目前只认 VRM（glTF 2.0 的扩展容器）。不做别的格式 ——
   多一种格式就多一套解析器，而我们连 VRM 自己都不解析，只校验魔数。 */
const MODEL_EXT = new Set(['.vrm']);
const MANIFEST_NAMES = ['orb.character.json', 'character.json'];

/* 一旦出现就直接判整包不可装：不是"忽略这个文件"，是"这个包不可信"。
   理由：一个正经角色包没有理由携带可执行内容，出现了就不是手滑。 */
const FORBIDDEN_EXT = new Set([
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx',
  '.exe', '.dll', '.so', '.dylib', '.bat', '.cmd', '.ps1', '.psm1', '.vbs', '.vbe',
  '.scr', '.msi', '.jar', '.py', '.pyc', '.sh', '.app', '.dmg', '.pkg', '.wasm',
  '.html', '.htm', '.svg', '.xhtml', '.swf',
]);
/* svg 被算进禁止项是有意的：SVG 可以内嵌 <script> 与外部引用，
   在 img 上下文里虽然多数浏览器不执行脚本，但它还能做 SSRF 与像素级信息泄露，
   而"角色包需要矢量图"这个需求本身不成立 —— 图标是位图绘制的。 */

const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

const str = (v) => (typeof v === 'string' ? v.trim() : '');
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/**
 * 包内相对路径归一化。这一层是**唯一**决定「能写到哪」的地方，所以规则写得硬。
 * 与 pluginPack.safeRelPath 同源，但多一条：拒绝以 . 开头的隐藏路径段。
 * @returns {string} 安全路径；不安全返回空串
 */
export function safeRel(raw) {
  let s = String(raw == null ? '' : raw).replace(/\\/g, '/').trim();
  if (!s) return '';
  if (s.startsWith('/')) return '';
  /* 统一去掉开头的 ./，但保留 .. 让下面的检查抓到它 */
  s = s.replace(/^(\.\/)+/, '');
  const segs = s.split('/').filter((x) => x !== '');
  if (!segs.length) return '';
  const out = [];
  for (const seg of segs) {
    if (seg === '.' || seg === '..') return '';        // 上跳一律拒绝，不做"能解析就放行"
    if (/[\x00-\x1f<>:"|?*]/.test(seg)) return '';     // 控制字符与 Windows 非法字符
    if (seg.startsWith('.')) return '';                // .git / .env / .DS_Store 之类
    out.push(seg);
  }
  if (out.length > 8) return '';                       // 过深的目录不是角色包
  return out.join('/');
}

/** 单个文件是否可入包。 */
export function checkEntry(rel, bytes) {
  const p = safeRel(rel);
  if (!p) return { ok: false, code: DENY.BAD_PATH, reason: '路径不安全：' + String(rel).slice(0, 60) };
  const ext = path.extname(p).toLowerCase();
  if (FORBIDDEN_EXT.has(ext)) {
    return { ok: false, code: DENY.SCRIPT, reason: '角色包不允许携带可执行内容（' + ext + '）：' + p };
  }
  const size = num(bytes);
  /* VRM 是 glTF 二进制容器，本身是数据不是可执行体，但一个模型连带内嵌贴图
     轻松 20~60MB —— 拿图片的 8MB 卡它就是"正经包一律装不上"。所以单独一档。 */
  const isModel = MODEL_EXT.has(ext);
  const cap = isModel ? LIMITS.maxModelBytes : LIMITS.maxEntryBytes;
  if (size > cap) {
    return { ok: false, code: DENY.TOO_BIG, reason: p + ' 超过单文件上限 ' + Math.round(cap / 1048576) + 'MB' };
  }
  /* 清单是 json；模型是 vrm；其余必须落在图片白名单里。
     放行"未知小文件"会让白名单形同虚设。 */
  if (p.endsWith('.json')) return { ok: true, code: '', path: p, kind: 'manifest' };
  if (isModel) return { ok: true, code: '', path: p, kind: 'model' };
  if (!IMG_EXT.has(ext)) {
    return { ok: false, code: DENY.BAD_EXT, reason: '不支持的文件类型（' + (ext || '无扩展名') + '）：' + p };
  }
  return { ok: true, code: '', path: p, kind: 'image' };
}

/**
 * 整包预检。纯逻辑：只吃「路径 + 体积」列表，不碰磁盘。
 * @param {Array<{path:string,size:number}>} entries
 */
export function checkPack(entries) {
  const list = Array.isArray(entries) ? entries : [];
  if (list.length > LIMITS.maxFiles) {
    return { ok: false, code: DENY.TOO_MANY, reason: '文件数 ' + list.length + ' 超过上限 ' + LIMITS.maxFiles };
  }
  let total = 0;
  const files = [];
  let hasModel = false;
  for (const e of list) {
    const r = checkEntry(e && e.path, e && e.size);
    /* 出现可执行内容 = 整包拒绝，不是跳过该文件。
       如果只跳过，用户会看到"装成功了"但缺了什么，反而更难排查。 */
    if (!r.ok && r.code === DENY.SCRIPT) return r;
    if (!r.ok) return r;
    if (r.kind === 'model') hasModel = true;
    total += num(e.size);
    files.push(r);
  }
  /* 高的一档只为真有模型的包开门：纯图片包照旧 24MB，不顺带放宽。 */
  const totalCap = hasModel ? LIMITS.maxTotalBytesWithModel : LIMITS.maxTotalBytes;
  if (total > totalCap) {
    return { ok: false, code: DENY.TOO_BIG, reason: '整包 ' + (total / 1048576).toFixed(1) + 'MB 超过上限 ' + (totalCap / 1048576) + 'MB' };
  }
  const manifestFile = files.find((f) => f.kind === 'manifest' && MANIFEST_NAMES.includes(f.path));
  return { ok: true, files, manifestPath: manifestFile ? manifestFile.path : '', totalBytes: total, hasModel };
}

/**
 * 名字列表里有没有角色清单 —— 用来回答「这个压缩包到底是角色包还是插件包」。
 * 只看中央目录里的文件名，不解压一个字节；判错也只是一次多余的分岔，不会吞包。
 * @param {string[]} names
 */
export function namesHaveManifest(names) {
  const list = Array.isArray(names) ? names : [];
  for (const n of list) {
    const base = String(n).split(/[\\/]/).pop();
    if (MANIFEST_NAMES.includes(base)) return true;
  }
  return false;
}

/** 从包里挑清单：优先约定的两个名字，否则取第一个 json。 */
export function locateManifest(files) {
  const list = Array.isArray(files) ? files : [];
  for (const name of MANIFEST_NAMES) {
    const hit = list.find((f) => (typeof f === 'string' ? f : f.path) === name);
    if (hit) return name;
  }
  for (const f of list) {
    const p = typeof f === 'string' ? f : f.path;
    if (p.endsWith('.json')) return p;
  }
  return '';
}

/**
 * 清单校验 + 归一化。纯逻辑，不读盘。
 * @returns {{ok:true, manifest:object} | {ok:false, code:string, reason:string}}
 */
export function parseManifest(raw) {
  let m = raw;
  if (typeof raw === 'string') {
    try { m = JSON.parse(raw); } catch { return { ok: false, code: DENY.BAD_INPUT, reason: '清单不是合法 JSON' }; }
  }
  if (!m || typeof m !== 'object' || Array.isArray(m)) {
    return { ok: false, code: DENY.BAD_INPUT, reason: '清单必须是对象' };
  }
  if (str(m.schema) !== SCHEMA) {
    return { ok: false, code: DENY.BAD_SCHEMA, reason: '清单 schema 必须是 ' + SCHEMA };
  }
  const id = str(m.id).toLowerCase();
  if (!ID_RE.test(id) || id.length > LIMITS.idMaxLen) {
    return { ok: false, code: DENY.BAD_ID, reason: 'id 只能是小写字母/数字/连字符，且以字母数字开头，不超过 ' + LIMITS.idMaxLen + ' 字' };
  }
  const name = str(m.name).slice(0, LIMITS.nameMaxLen);
  if (!name) return { ok: false, code: DENY.BAD_FIELD, reason: 'name 不能为空' };

  /* renderer 缺省按 static 处理：一个只给了底图的包也该能装，不该因为没写字段就失败。
     注意这里必须按「值」判断而不是 RENDERER[m.renderer] —— 后者是拿值当键去索引，
     永远取到 undefined，会把所有包静默降级成 static。 */
  const renderer = Object.values(RENDERER).includes(m.renderer) ? m.renderer : RENDERER.STATIC;

  /* 空串 = 显式声明「没有底图」（external 包就是这种），不能当成路径不安全。
     只有"写了非空内容但不是安全路径"才拒。 */
  const baseRaw = m.base == null ? '' : String(m.base).trim();
  const base = baseRaw ? safeRel(baseRaw) : '';
  if (baseRaw && !base) return { ok: false, code: DENY.BAD_PATH, reason: 'base 路径不安全' };

  /* expressions：只留认识的键，值必须是安全路径。未知键直接拒绝 ——
     悄悄忽略会让用户以为某张图生效了，实际从来没播过。 */
  const expressions = {};
  const exIn = m.expressions && typeof m.expressions === 'object' ? m.expressions : {};
  for (const k of Object.keys(exIn)) {
    if (!EXPR_IDS.includes(k)) {
      return { ok: false, code: DENY.BAD_FIELD, reason: '不认识的表情键：' + k + '（可用：' + EXPR_IDS.join('/') + '）' };
    }
    const p = safeRel(exIn[k]);
    if (!p) return { ok: false, code: DENY.BAD_PATH, reason: '表情 ' + k + ' 的路径不安全' };
    expressions[k] = p;
  }

  /* model：VRM 包必填，其余档位不许写 —— 写了就是"说着是图片包却带了 3D 模型"，
     这种含糊状态会让渲染分支判不清到底听谁的。 */
  const modelRaw = m.model == null ? '' : String(m.model).trim();
  const model = modelRaw ? safeRel(modelRaw) : '';
  if (modelRaw && !model) return { ok: false, code: DENY.BAD_PATH, reason: 'model 路径不安全' };
  if (model && !MODEL_EXT.has(path.extname(model).toLowerCase())) {
    return { ok: false, code: DENY.BAD_EXT, reason: 'model 只支持 ' + MODEL_KEYS.join('/') + '，收到：' + model };
  }
  if (renderer === RENDERER.VRM && !model) {
    return { ok: false, code: DENY.BAD_FIELD, reason: 'renderer 是 vrm 就必须给 model（.vrm 文件）' };
  }
  if (model && renderer !== RENDERER.VRM) {
    return { ok: false, code: DENY.BAD_FIELD, reason: '包里带了 .vrm，renderer 必须写成 "vrm"' };
  }

  /* 至少要有一个能显示的东西，否则装上去是个空壳。
     external 例外：内容由外部渲染器现写，包里本来就可以什么都没有。
     vrm 同样例外，但要求更明确 —— ORB 不渲染模型，所以必须给出**看得见的东西**：
     要么一张 base 占位图，要么声明 external 让它接受外部写帧。两者都没有就拒，
     理由写清楚，别让用户装完盯着一个空白的球猜。 */
  const wantsExternalChannel = renderer === RENDERER.EXTERNAL
    || (renderer === RENDERER.VRM && m.external && typeof m.external === 'object');
  const hasSomething = !!base || Object.keys(expressions).length > 0 || wantsExternalChannel;
  if (!hasSomething) {
    if (renderer === RENDERER.VRM) {
      return { ok: false, code: DENY.NO_ENTRY,
        reason: 'VRM 包要给出显示方式：要么一张 base 占位图，要么声明 external 接受外部渲染器写帧（ORB 不自带 3D 引擎）' };
    }
    return { ok: false, code: DENY.NO_ENTRY, reason: '包内既没有 base 也没有 expressions，装上会是一个空壳' };
  }

  const idlePool = Array.isArray(m.idlePool)
    ? m.idlePool.filter((k) => EXPR_IDS.includes(k) && expressions[k])
    : [];

  /* affinity：人格 → 偏好表情。只保留包内真实存在的那几张，
     否则会把内置图的名字混进来，播放时静默失败。 */
  const affinity = {};
  const afIn = m.affinity && typeof m.affinity === 'object' ? m.affinity : {};
  for (const persona of Object.keys(afIn)) {
    const arr = Array.isArray(afIn[persona]) ? afIn[persona] : [];
    const kept = arr.filter((k) => EXPR_IDS.includes(k) && expressions[k]);
    if (kept.length) affinity[persona] = kept;
  }

  const loopMs = {};
  const lmIn = m.loopMs && typeof m.loopMs === 'object' ? m.loopMs : {};
  for (const k of Object.keys(lmIn)) {
    if (!EXPR_IDS.includes(k)) continue;
    const v = num(lmIn[k]);
    if (v > 0 && v <= 60000) loopMs[k] = Math.round(v);   // 单张超过 60s 不是表情，是视频
  }

  /* external：用户自己的渲染器。这里只存"约定"，不执行任何东西。
     VRM 包可以借这条通道 —— 这正是"只做接口"的落点：模型交给外部 host 渲染成帧。 */
  const extIn = m.external && typeof m.external === 'object' ? m.external : {};
  const external = wantsExternalChannel
    ? {
      pattern: str(extIn.pattern) || 'frame.png',
      /* 只允许文件名通配，不允许路径 —— 目录由 ORB 定死在 characters/<id>/live/。 */
      fps: Math.min(60, Math.max(1, num(extIn.fps) || 12)),
      maxBytes: Math.min(LIMITS.maxEntryBytes, num(extIn.maxBytes) || 2 * 1024 * 1024),
    }
    : null;

  return {
    ok: true,
    manifest: Object.freeze({
      schema: SCHEMA,
      id, name, renderer, base, model,
      version: str(m.version).slice(0, 20),
      author: str(m.author).slice(0, 40),
      note: str(m.note).slice(0, 120),
      expressions: Object.freeze(expressions),
      idlePool: Object.freeze(idlePool),
      affinity: Object.freeze(affinity),
      loopMs: Object.freeze(loopMs),
      external: external ? Object.freeze(external) : null,
      /* 装进来的包一律标 user：以后要区分"内置"与"用户装的"，靠这个字段。 */
      origin: 'user',
    }),
  };
}

/**
 * 把「清单 + 包内文件列表」对账：清单里提到的每个路径都必须在包里真实存在。
 * 少了任何一张就整包拒绝 —— 装上去才发现某张表情是空的，比装不上更难查。
 */
export function checkCompleteness(manifest, files) {
  const set = new Set((Array.isArray(files) ? files : []).map((f) => (typeof f === 'string' ? f : f.path)));
  const missing = [];
  if (manifest.base && !set.has(manifest.base)) missing.push(manifest.base);
  if (manifest.model && !set.has(manifest.model)) missing.push(manifest.model);
  for (const k of Object.keys(manifest.expressions || {})) {
    const p = manifest.expressions[k];
    if (!set.has(p)) missing.push(p);
  }
  if (missing.length) {
    return { ok: false, code: DENY.MISSING_FILE, reason: '清单里有 ' + missing.length + ' 个文件不在包内：' + missing.slice(0, 3).join(', ') };
  }
  return { ok: true };
}

/**
 * 内置角色包的等价描述。让内置与用户包走同一条渲染路径 ——
 * 播放逻辑只有一份，不会出现「内置正常、装了包就怪」的分裂。
 */
export function builtinManifest() {
  return Object.freeze({
    schema: SCHEMA,
    id: 'orb-builtin',
    name: 'ORB 原生',
    renderer: RENDERER.ANIM,
    base: 'icon.png',
    version: '1',
    author: 'ORB',
    note: '',
    expressions: Object.freeze({
      done: 'anim/logo_anim_done_v8.gif',
      greet: 'anim/logo_anim_greet_v8.gif',
      loading: 'anim/logo_anim_loading_v9.gif',
      nod: 'anim/logo_anim_nod_v8.gif',
      shy: 'anim/logo_anim_shy_v8.gif',
      sleep: 'anim/logo_anim_sleep_v8.gif',
      think: 'anim/logo_anim_think_sym_v8.gif',
    }),
    idlePool: Object.freeze(['greet', 'loading', 'shy', 'sleep']),
    affinity: Object.freeze({
      gentle: Object.freeze(['sleep', 'shy']),
      genki: Object.freeze(['greet', 'greet']),
      joker: Object.freeze(['greet', 'shy']),
      comrade: Object.freeze(['loading', 'greet']),
      guide: Object.freeze(['sleep', 'loading']),
      tsundere: Object.freeze(['shy', 'sleep']),
    }),
    loopMs: Object.freeze({}),
    external: null,
    origin: 'builtin',
  });
}

/** 供端点 / 快照用的只读视图：不带资源内容，只带结构。 */
export function summaryOf(m) {
  if (!m || typeof m !== 'object') return null;
  return Object.freeze({
    id: m.id, name: m.name, renderer: m.renderer, origin: m.origin,
    version: m.version, author: m.author,
    base: m.base ? true : false,
    model: m.model ? true : false,
    expressions: Object.keys(m.expressions || {}).length,
    idlePool: (m.idlePool || []).length,
    hasExternal: !!m.external,
  });
}

/**
 * VRM 魔数校验：glTF 二进制容器前 4 字节是 ASCII "glTF"（0x676C5446）。
 * **只查这一个字段，不解析任何内容** —— "只做接口"在这里的具体含义就是：
 * 认得出它是模型、拦得住伪装成模型的垃圾，但不理解、不执行、不渲染。
 * 真正的 VRM 版本、骨骼、表情、许可证都在文件内部，交给外部 host 去读。
 */
export function looksLikeVrm(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 12
    && buf.readUInt32LE(0) === 0x46546c67   // "glTF" little-endian
    && buf.readUInt32LE(4) === 2;          // glTF 版本 2（VRM 0.x / 1.0 都基于它）
}

export default {
  SCHEMA, RENDERER, EXPR, EXPR_IDS, EXPR_OPTIONAL, LIMITS, DENY, MODEL_KEYS,
  safeRel, checkEntry, checkPack, locateManifest, namesHaveManifest, parseManifest,
  checkCompleteness, builtinManifest, summaryOf, looksLikeVrm,
};
