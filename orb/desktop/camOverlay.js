/* camOverlay.js —— 摄像头画中画合成的**纯逻辑**（2026-11-26）
 *
 * 为什么有这个文件：成片里从未真正合成过摄像头画面（"录屏时会叠加"是空头
 * 宣称）。补这块能力时，几何计算（画中画放哪、多大、什么形状）和"这一轮该
 * 不该合成"的判定必须可单测 —— 真正的 getUserMedia / canvas.drawImage 留在
 * panel.html（浏览器 API，塞进来就测不了）。
 *
 * 与 EV 录屏「嵌入摄像头」同口径：在已有桌面画面上叠加一路摄像头，一起写进
 * 成片，不是后期拼接。camPrefs 的 bx/by/bw/bh 是用户摆位定的相对坐标，
 * 这里原样复用，保证"预览里看到的位置 = 成片里的位置"。
 *
 * UMD（与 attachDirect.js 同款）：module.exports 给 Node 单测，window.OrbCamOverlay
 * 给面板普通 <script>。零 IO / 零 DOM。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else if (root) root.OrbCamOverlay = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /** 相对 0..1 安全数：坏值回退默认，绝不让 NaN 流进 canvas 坐标。 */
  function f01(v, fallback) {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 1 ? n : fallback;
  }
  /** 尺寸 0..1：坏值回退。 */
  function fSize(v, fallback) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 && n <= 1 ? n : fallback;
  }

  /** 形状白名单：circle（圆）/ round（圆角）/ square（方）。 */
  function normalizeShape(shape, fallback) {
    const fb = fallback || 'round';
    return ['circle', 'round', 'square'].indexOf(shape) >= 0 ? shape : fb;
  }

  /** 比例 → 数值（宽/高），用于居中裁切避免拉伸。 */
  function ratioNumber(pref) {
    const p = pref && typeof pref === 'object' ? pref : {};
    if (normalizeShape(p.shape) === 'circle') return 1;
    const ratio = ['16:9', '4:3', '1:1', 'custom', 'free'].indexOf(p.ratio) >= 0 ? p.ratio : '4:3';
    if (ratio === '16:9') return 16 / 9;
    if (ratio === '1:1') return 1;
    if (ratio === 'custom') {
      const m = /^\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)\s*$/.exec(String(p.customRatio || ''));
      if (m) {
        const w = Number(m[1]), h = Number(m[2]);
        if (w > 0 && h > 0) return w / h;
      }
      return 4 / 3;
    }
    // free：摄像头原始宽高比；调用方把 camW/camH 放进 pref。
    const cw = Number(p.camW), ch = Number(p.camH);
    return cw > 0 && ch > 0 ? cw / ch : 4 / 3;
  }

  /**
   * 画中画在画布上的像素矩形（居中摆位，与 camstage 摆位口径一致）。
   * bx/by 是中心点相对画布的比例，bw/bh 是宽高相对画布的比例。
   */
  function overlayRect(pref, canvasW, canvasH) {
    const p = pref && typeof pref === 'object' ? pref : {};
    const W = Math.max(1, Math.floor(Number(canvasW) || 1));
    const H = Math.max(1, Math.floor(Number(canvasH) || 1));
    const bw = fSize(p.bw, 0.115);
    const bh = fSize(p.bh, 0.15);
    let w = Math.max(8, Math.round(bw * W));
    let h = Math.max(8, Math.round(bh * H));
    w = Math.min(w, W); h = Math.min(h, H);
    const cx = f01(p.bx, 0.76) * W;
    const cy = f01(p.by, 0.72) * H;
    let x = Math.round(cx - w / 2);
    let y = Math.round(cy - h / 2);
    x = Math.max(0, Math.min(W - w, x));
    y = Math.max(0, Math.min(H - h, y));
    return { x: x, y: y, w: w, h: h };
  }

  /**
   * 摄像头源视频的居中裁切矩形：按目标宽高比把源裁成 16:9/1:1，
   * 避免画中画被拉伸变形（与 camstage 的 object-fit:cover 一致）。
   */
  function coverCrop(camW, camH, targetRatio) {
    const cw = Math.max(1, Math.floor(Number(camW) || 1));
    const ch = Math.max(1, Math.floor(Number(camH) || 1));
    const r = Number(targetRatio) > 0 ? Number(targetRatio) : 4 / 3;
    let sw = cw, sh = ch;
    const srcRatio = cw / ch;
    if (srcRatio > r) sw = Math.max(1, Math.round(ch * r));
    else if (srcRatio < r) sh = Math.max(1, Math.round(cw / r));
    sw = Math.min(cw, sw); sh = Math.min(ch, sh);
    return {
      sx: Math.round((cw - sw) / 2),
      sy: Math.round((ch - sh) / 2),
      sw: sw, sh: sh,
    };
  }

  /**
   * 这一轮录制该不该做摄像头合成。真源是 camPrefs.enabled（用户开关）。
   * 合成开启时调用方必须改走可合成的 MediaRecorder 链路（原生链路无法插帧）。
   */
  function shouldComposite(pref, caps) {
    const p = pref && typeof pref === 'object' ? pref : {};
    const c = caps && typeof caps === 'object' ? caps : {};
    if (p.enabled !== true) return false;
    if (c.hasCanvasCaptureStream === false) return false;
    if (c.hasGetUserMedia === false) return false;
    return true;
  }

  /** 圆角半径：circle 画圆、round 小圆角、square 方角。 */
  function cornerRadius(shape, w, h) {
    const s = normalizeShape(shape);
    if (s === 'circle') return Math.round(Math.min(w, h) / 2);
    if (s === 'round') return Math.max(2, Math.round(Math.min(w, h) * 0.08));
    return 0;
  }

  return Object.freeze({
    normalizeShape, ratioNumber, overlayRect, coverCrop, shouldComposite, cornerRadius,
  });
});
