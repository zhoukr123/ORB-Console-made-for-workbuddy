/* 屏幕与剪贴板观察层（screen & clipboard awareness）——「看见变化，不是看见你」。
 *
 * 借 dsh-see-now（SAOS-3624，Apache-2.0，584★）的**机制**，不借它的宿主假设：
 *   · 每个画面先在低分辨率网格上算一个 0–255 的**变化分**；
 *   · 只有「画面突然换了一张」或「一直在动、攒够了量」才留下；
 *   · 静止画面用长兜底间隔给一帧，证明「确实没变」；
 *   · 留下来的几帧拼进同一张画布，固定成本摊到多帧上。
 * 见 https://github.com/SAOS-3624/dsh-see-now —— 它解决的是「每 2 秒截全屏烧 token」
 * 和「每 30 秒截一张丢过程」这两个死结，ORB 面对的是同一组死结。
 *
 * ── 与 see-now 的三处刻意不同（ORB 的现实约束，不是取舍偏好） ──────────────
 *
 * ① **这里不产出画面，只产出观察量。**
 *    ORB 的伙伴态对话走的是纯文本模型通道（/api/companion/chat[/stream]），
 *    没有视觉输入位。所以本模块的输出是「变化分 / 帧序号 / 留帧原因 / 前台窗口标题
 *    摘要 / 剪贴板长度与 digest」，**不产出任何 base64 图像**，也绝不假装模型「看到」了画面。
 *    真要看画面里的字，只能走既有的本地 OCR（bridge.mjs 的 ocrPng），由用户显式触发。
 *
 * ② **不做常驻轮询，只做被动喂帧。**
 *    see-now 自己起采集循环；ORB 是「桥 + 面板」两进程结构，桥不该自己去抓屏。
 *    正确分工：面板侧（Electron 渲染进程，已有 desktopCapturer 权限）按需抓帧，
 *    把 BGRA 缓冲交给这里算分。桥只负责判定「这帧值不值得记账」。
 *    这样桥进程零系统副作用，符合 /api/search/to-clipboard 那条既有纪律。
 *
 * ③ **授权是硬前置，默认关闭，且不接受请求体自带授权。**
 *    grant 只能来自宿主（env / 用户显式开关），请求体里的 grant/scope/mode 一律不读。
 *    屏幕与剪贴板是 untrusted 外部输入，即便是「读」也必须显式授权 —— 这与
 *    externalEvents.mjs 的 SOURCES('screen','ocr','clipboard') 是同一套口径。
 *
 * ── 硬边界 ────────────────────────────────────────────────────────────────
 *   · 零模型调用、零外发、零落盘；纯内存，进程退出即消失；
 *   · 剪贴板只存 digest（sha256 前 16 位）与长度，**绝不存原文**；
 *   · 不记录窗口标题原文，只留长度与是否存在；
 *   · 无照片、无录像、无叙述文本；不生成任何第一人称经历。
 */
import { createHash } from 'node:crypto';

const freeze = (v) => Object.freeze(v);
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v) || 0));

/* 网格：64×36 = 2304 格。see-now 在这个尺寸上算一帧约 0.2ms，
   足够分辨「翻页 / 切窗 / 打字」，又便宜到可以每帧都算。 */
export const GRID = freeze({ W: 64, H: 36, CELLS: 64 * 36 });

/* 判定阈值（全部是模拟参数，不是用户可调项 —— 与 affectGate 一样不给数值入口）。 */
export const THRESHOLD = freeze({
  /* 单帧变化分达到这里 → 判定「画面突然换了一张」，立刻留帧。 */
  SUDDEN: 96,
  /* 运动积分：每帧的分数累加，攒够就留一帧（一镜到底的视频靠这条）。 */
  MOTION_BUDGET: 320,
  /* 静止兜底：超过这个间隔一帧都没留过，给一帧证明「确实没变」。 */
  STILL_FALLBACK_MS: 20000,
  /* 最小采帧间隔：防止面板高频喂帧把 CPU 打满。 */
  MIN_INTERVAL_MS: 500,
  /* 观察窗口：超过这个时间的旧记录不再参与统计。 */
  WINDOW_MS: 10 * 60 * 1000,
});

/* 观察项。剪贴板与屏幕分开授权是刻意的 —— 用户可能愿意让伙伴知道在做什么窗口，
   但不愿意让它碰剪贴板里刚复制的密码。 */
export const SCOPE = freeze({
  SCREEN: 'screen.observe',
  CLIPBOARD: 'clipboard.observe',
});
export const SCOPES = freeze([SCOPE.SCREEN, SCOPE.CLIPBOARD]);

/* 授权档位。默认 off —— 与 lifeProactivity 同一口径：不默认开。 */
export const MODE = freeze({ OFF: 'off', OBSERVE: 'observe', AUTO: 'auto' });

export const DENY = freeze({
  NO_GRANT: 'no-grant',
  OFF: 'off',
  BAD_FRAME: 'bad-frame',
  TOO_SOON: 'too-soon',
  FULL: 'full',
});

export const KEEP_REASON = freeze({
  SUDDEN: 'sudden',    // 画面突变
  MOTION: 'motion',    // 运动积分攒够
  STILL: 'still',      // 静止兜底
  FIRST: 'first',      // 首帧
});

/* 留帧上限。到顶**拒绝而非裁剪** —— 裁剪会让「哪一帧被看到过」的账对不上。 */
const MAX_KEPT = 240;
const MAX_CLIP = 240;

/**
 * 把一帧 BGRA 缓冲降采样成 64×36 灰度网格。
 *
 * 输入格式：Electron `nativeImage.toBitmap()` 给的是 BGRA、行优先、无 padding。
 * 这里**不做任何图像解码**，只做盒式降采样 —— 零依赖是本模块的硬要求。
 * 尺寸不合法（不是 4 通道 / 宽高为 0 / 缓冲长度不够）一律返回 null，由调用方 fail-closed。
 */
export function toGrid(bgra, w, h) {
  const W = Number(w) || 0, H = Number(h) || 0;
  if (!bgra || W <= 0 || H <= 0) return null;
  if (typeof bgra.length !== 'number' || bgra.length < W * H * 4) return null;
  if (W * H > 64 * 1024 * 1024) return null;               // 单帧超 64MP 视为异常输入
  const gw = GRID.W, gh = GRID.H;
  const out = new Uint8Array(GRID.CELLS);
  for (let gy = 0; gy < gh; gy += 1) {
    const y0 = Math.floor((gy * H) / gh);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * H) / gh));
    for (let gx = 0; gx < gw; gx += 1) {
      const x0 = Math.floor((gx * W) / gw);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * W) / gw));
      let sum = 0, n = 0;
      /* 步长采样：大图上不必逐像素，按面积开方抽即可，误差对「变化分」无影响。 */
      const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 16)));
      for (let y = y0; y < y1; y += step) {
        let p = y * W * 4;
        for (let x = x0; x < x1; x += step) {
          const i = p + x * 4;
          /* BT.601 亮度，输入是 BGRA 所以 B=i, G=i+1, R=i+2。 */
          sum += (bgra[i] * 0.114 + bgra[i + 1] * 0.587 + bgra[i + 2] * 0.299);
          n += 1;
        }
      }
      out[gy * gw + gx] = n ? Math.round(sum / n) : 0;
    }
  }
  return out;
}

/**
 * 两帧网格之间的变化分，0–255。
 * 归一化到「平均每格差 × 4」再截断 —— 这样一次翻页（整屏换内容）必然打到 96 以上，
 * 而光标闪烁（几百格内一两格变）只有个位数，不会触发留帧。
 */
export function score(prev, next) {
  if (!prev || !next || prev.length !== GRID.CELLS || next.length !== GRID.CELLS) return null;
  let sum = 0;
  for (let i = 0; i < GRID.CELLS; i += 1) sum += Math.abs(next[i] - prev[i]);
  return clamp(Math.round((sum / GRID.CELLS) * 4), 0, 255);
}

const cleanRef = (v) => {
  const s = String(v == null ? '' : v);
  return /^[A-Za-z0-9._:-]{0,64}$/.test(s) ? s : '';
};

/* 剪贴板内容一律只留指纹。长度分桶也是刻意的 —— 精确长度本身就能泄露「密码多长」。 */
function bucketLen(n) {
  const v = Number(n) || 0;
  if (v <= 0) return 0;
  if (v <= 16) return 16;
  if (v <= 64) return 64;
  if (v <= 256) return 256;
  if (v <= 1024) return 1024;
  if (v <= 8192) return 8192;
  return 65536;
}

/**
 * 创建观察器。
 *
 * @param {object} opts
 * @param {(scope:string)=>boolean} opts.granted 宿主授权查询函数。**唯一授权来源**，
 *        请求体无法覆盖。返回 false 时该 scope 一律 deny。
 * @param {()=>number} [opts.clock] 时钟注入（单测用）。
 */
export function createScreenAware(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const granted = typeof o.granted === 'function' ? o.granted : () => false;
  const clock = typeof o.clock === 'function' ? o.clock : () => Date.now();

  let prevGrid = null;
  let accum = 0;
  let lastKeptAt = 0;
  let lastFedAt = 0;
  let seq = 0;
  let clipDigest = '';
  let clipSeq = 0;

  const kept = [];       // 只记「留下过」的帧元信息，不留图像
  const denied = {};     // deny 原因计数
  const clipLog = [];

  const stat = freeze({
    framesFed: 0, framesKept: 0, framesSkipped: 0,
    clipFed: 0, clipChanged: 0,
    modelCalls: 0, outbound: 0, writes: 0,
    imagesStored: 0, textsStored: 0, persistent: false,
  });
  let counters = {
    framesFed: 0, framesKept: 0, framesSkipped: 0,
    clipFed: 0, clipChanged: 0,
  };

  function bump(k, n = 1) {
    counters = Object.assign({}, counters, { [k]: (counters[k] || 0) + n });
  }
  function deny(code) {
    denied[code] = (denied[code] || 0) + 1;
    return freeze({ ok: false, code, kept: false });
  }

  /**
   * 喂一帧。返回「这帧值不值得记」，**不返回画面**。
   *
   * @param {{bgra:Buffer|Uint8Array, w:number, h:number, at?:number, ref?:string}} frame
   * @returns {{ok:boolean, code?:string, kept:boolean, score?:number, reason?:string, seq?:number}}
   */
  function observe(frame) {
    const f = frame && typeof frame === 'object' ? frame : {};
    const at = Number.isFinite(Number(f.at)) ? Number(f.at) : clock();

    if (!granted(SCOPE.SCREEN)) return deny(DENY.NO_GRANT);
    if (lastFedAt && at - lastFedAt < THRESHOLD.MIN_INTERVAL_MS) return deny(DENY.TOO_SOON);
    lastFedAt = at;

    const grid = toGrid(f.bgra, f.w, f.h);
    if (!grid) return deny(DENY.BAD_FRAME);
    /* 感知哈希：160 格缩略图的 sha 前 16 位。它只用于「同一个应用切回来、画面其实没变」
       的判断（前沿桌宠的 per-app 缓存就靠这个），不含像素、不可还原，也不落盘。 */
    const digest = sha(grid.join(',')).slice(0, 16);
    bump('framesFed');

    /* 首帧：没有可比对象，直接留一帧当基线。 */
    if (!prevGrid) {
      prevGrid = grid;
      accum = 0;
      lastKeptAt = at;
      return keep(at, 0, KEEP_REASON.FIRST, f.ref, digest);   // seq 由 keep() 统一递增，别在这里再加
    }

    const s = score(prevGrid, grid);
    if (s === null) return deny(DENY.BAD_FRAME);
    prevGrid = grid;
    accum += s;

    let reason = null;
    if (s >= THRESHOLD.SUDDEN) reason = KEEP_REASON.SUDDEN;
    else if (accum >= THRESHOLD.MOTION_BUDGET) reason = KEEP_REASON.MOTION;
    else if (at - lastKeptAt >= THRESHOLD.STILL_FALLBACK_MS) reason = KEEP_REASON.STILL;

    if (!reason) {
      bump('framesSkipped');
      return freeze({ ok: true, kept: false, score: s, seq, digest });
    }
    accum = 0;
    lastKeptAt = at;
    return keep(at, s, reason, f.ref, digest);
  }

  function keep(at, s, reason, ref, digest) {
    if (kept.length >= MAX_KEPT) return deny(DENY.FULL);
    seq += 1;
    kept.push(freeze({ seq, at, score: s, reason, ref: cleanRef(ref) }));
    bump('framesKept');
    return freeze({ ok: true, kept: true, score: s, reason, seq, digest });
  }

  /**
   * 喂一次剪贴板。**只拿 digest 与分桶长度**，原文在函数出口就已经丢了。
   *
   * @param {{text:string, at?:number}} clip
   * @returns {{ok:boolean, code?:string, changed:boolean, digest?:string, len?:number, seq?:number}}
   */
  function observeClipboard(clip) {
    const c = clip && typeof clip === 'object' ? clip : {};
    const at = Number.isFinite(Number(c.at)) ? Number(c.at) : clock();
    if (!granted(SCOPE.CLIPBOARD)) return deny(DENY.NO_GRANT);
    bump('clipFed');
    /* 超长文本只取前 64KB 算指纹 —— 指纹是为了判「变没变」，不需要全量。 */
    const raw = typeof c.text === 'string' ? c.text.slice(0, 65536) : '';
    const digest = raw ? sha(raw).slice(0, 16) : '';
    const changed = digest !== clipDigest;
    if (changed) {
      clipDigest = digest;
      clipSeq += 1;
      bump('clipChanged');
      if (clipLog.length < MAX_CLIP) {
        clipLog.push(freeze({ seq: clipSeq, at, digest, len: bucketLen(raw.length), empty: !raw }));
      }
    }
    return freeze({ ok: true, changed, digest, len: bucketLen(raw.length), seq: clipSeq });
  }

  /** 只读快照。给桥的 /api/companion/life 用。 */
  function snapshot() {
    const now = clock();
    const win = kept.filter((k) => now - k.at <= THRESHOLD.WINDOW_MS);
    const byReason = {};
    for (const k of win) byReason[k.reason] = (byReason[k.reason] || 0) + 1;
    return freeze({
      ...stat,
      ...counters,
      screenGranted: !!granted(SCOPE.SCREEN),
      clipboardGranted: !!granted(SCOPE.CLIPBOARD),
      keptInWindow: win.length,
      byReason: freeze(byReason),
      lastKeptAt: kept.length ? kept[kept.length - 1].at : 0,
      accum: accum,
      denied: freeze({ ...denied }),
      clipEntries: clipLog.length,
      /* 诚实声明：这三条是这一层存在的理由，不是免责套话。 */
      imagesStored: 0,
      textsStored: 0,
      persistent: false,
      visionChannel: false,     // 伙伴态没有视觉输入位
      feedModel: 'passive-push', // 不自己起采集循环
    });
  }

  /** 最近的留帧元信息（无图像）。 */
  function recentKept(limit = 20) {
    const n = clamp(limit, 1, 100);
    return freeze(kept.slice(-n));
  }

  /** 剪贴板指纹日志（无原文）。 */
  function clipboardLog(limit = 20) {
    const n = clamp(limit, 1, 100);
    return freeze(clipLog.slice(-n));
  }

  /** 清空内存记录。用户随时可抹，不需要额外授权。 */
  function clear() {
    prevGrid = null; accum = 0; lastKeptAt = 0; lastFedAt = 0;
    clipDigest = ''; clipSeq = 0;
    kept.length = 0; clipLog.length = 0;
    for (const k of Object.keys(denied)) delete denied[k];
    counters = { framesFed: 0, framesKept: 0, framesSkipped: 0, clipFed: 0, clipChanged: 0 };
    return freeze({ ok: true, cleared: true });
  }

  return freeze({
    observe, observeClipboard, snapshot, recentKept, clipboardLog, clear,
    GRID, THRESHOLD, SCOPE, MODE, DENY,
  });
}
