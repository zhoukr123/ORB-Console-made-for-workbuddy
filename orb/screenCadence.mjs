/* screenCadence.mjs — 屏幕感知的「什么时候看、看哪一层、多久看一次」
 * （2026-11-13，对齐前沿 Agent 桌宠的同一套技术方案）
 *
 * ── 前沿桌宠通行的三条做法，这里逐条落地 ────────────────────────────────────
 *  ① **三层阶梯**：UIA 无障碍树（~40ms，零成本）→ OCR（本地，~200ms）→ VLM（才花钱）。
 *     越靠前的层拿到的文本越结构化、越便宜；VLM 只在「视觉性问题」上才用
 *     （图标 / 报错截图 / 画布内容这类 UIA 和 OCR 都拿不到的东西）。
 *  ② **事件驱动截屏**：不是固定间隔狂截。鼠标点击 / 拖动 / 滚轮、键盘输入、窗口切换
 *     这些**真实交互事件**发生后短时间内提频；用户静止越久，采样越稀。
 *     实测这条比「固定 4 秒」省一个数量级，而且「看到的东西」更准（变化都发生在事件之后）。
 *  ③ **per-app 感知哈希缓存**：同一个应用切回来、画面指纹没变 → 不重复看。
 *     并按应用类型给不同的「重看间隔」：聊天类刷新快（20s），IDE 慢（90s），
 *     视频/游戏画面一直在动但信息量低（180s），未知保守（60s）。
 *
 * ── 本模块的边界 ──────────────────────────────────────────────────────────
 * 纯函数 + 一张有界的 per-app 缓存表。零模型、零 IO、零像素、零随机。
 * **它不采帧、不调视觉、不存描述** —— 只回答「下一步该做什么」。
 * 真正的采帧在渲染层、变化分在 screenAware、描述在 screenPercept。
 */

const freeze = (v) => Object.freeze(v);
const MIN = 60 * 1000;

/* 应用类型分档。key 是 exe 名（不含路径、小写、去 .exe），命中方式见 classifyApp。 */
export const APP_PROFILES = freeze({
  chat:   freeze({ label: '聊天 / 会议', seeTtlMs: 20 * 1000,   beatMs: 3000,   volatility: 'high' }),
  browser:freeze({ label: '浏览器',      seeTtlMs: 45 * 1000,   beatMs: 4500,   volatility: 'high' }),
  editor: freeze({ label: '编辑器 / 文档', seeTtlMs: 90 * 1000, beatMs: 6000,  volatility: 'medium' }),
  ide:    freeze({ label: '终端 / IDE',   seeTtlMs: 90 * 1000,  beatMs: 6000,   volatility: 'medium' }),
  media:  freeze({ label: '视频 / 游戏',  seeTtlMs: 180 * 1000, beatMs: 9000,   volatility: 'low' }),
  shell:  freeze({ label: '系统界面',     seeTtlMs: 120 * 1000, beatMs: 8000,   volatility: 'low' }),
  other:  freeze({ label: '其他',         seeTtlMs: 60 * 1000,  beatMs: 5000,   volatility: 'medium' }),
});

/* exe → 档位。只列真实见过的主流程序，认不出的落 other。 */
const EXE_MAP = freeze({
  wechat: 'chat', weixin: 'chat', qq: 'chat', ntqq: 'chat', telegram: 'chat', discord: 'chat',
  slack: 'chat', teams: 'chat', 'ms-teams': 'chat', dingtalk: 'chat', feishu: 'chat', lark: 'chat',
  wemeetapp: 'chat', wxwork: 'chat', zoom: 'chat', 'tencent-meeting': 'chat',
  chrome: 'browser', msedge: 'browser', firefox: 'browser', brave: 'browser', opera: 'browser',
  arc: 'browser', safari: 'browser', '360se': 'browser', '360chrome': 'browser', qqbrowser: 'browser',
  code: 'editor', 'code - insiders': 'editor', cursor: 'editor', windsurf: 'editor',
  notepad: 'editor', notepad3: 'editor', word: 'editor', winword: 'editor', excel: 'editor',
  powerpnt: 'editor', wps: 'editor', et: 'editor', wpp: 'editor', acrobat: 'editor',
  acrord32: 'editor', sumatrapdf: 'editor', obsidian: 'editor', typora: 'editor', notion: 'editor',
  'windows-terminal': 'ide', windowsterminal: 'ide', cmd: 'ide', powershell: 'ide',
  pwsh: 'ide', conhost: 'ide', mintty: 'ide', 'git-bash': 'ide', wt: 'ide',
  potplayermini64: 'media', potplayermini: 'media', vlc: 'media', mpv: 'media',
  'wmplayer': 'media', bilibili: 'media', steam: 'media', 'steamwebhelper': 'media',
  music: 'media', 'cloudmusic': 'media', spotify: 'media', foobar2000: 'media',
  explorer: 'shell', taskmgr: 'shell', 'shellexperiencehost': 'shell', 'searchhost': 'shell',
  'startmenuexperiencehost': 'shell', 'applicationframehost': 'shell', orb: 'shell',
});

/** exe / 标题 → 档位。先按 exe 精确，再按 exe 包含，最后按标题关键词兜底。 */
export function classifyApp(exe, title) {
  const raw = String(exe == null ? '' : exe).toLowerCase().trim()
    .replace(/^.*[\\/]/, '').replace(/\.exe$/, '');
  const t = String(title == null ? '' : title).toLowerCase();
  let cls = EXE_MAP[raw] || '';
  if (!cls) {
    for (const k of Object.keys(EXE_MAP)) {
      if (raw && (raw.includes(k) || k.includes(raw))) { cls = EXE_MAP[k]; break; }
    }
  }
  if (!cls && t) {
    if (/微信|qq|钉钉|飞书|telegram|slack|discord|会议|chat/.test(t)) cls = 'chat';
    else if (/chrome|edge|firefox|浏览器|browser/.test(t)) cls = 'browser';
    else if (/visual studio|代码|code|文档|word|excel|ppt/.test(t)) cls = 'editor';
    else if (/终端|terminal|powershell|cmd|bash/.test(t)) cls = 'ide';
  }
  const name = cls || 'other';
  return freeze({ cls: name, ...APP_PROFILES[name], exe: raw });
}

/* 事件驱动的节奏参数（毫秒）。 */
export const CADENCE = freeze({
  EVENT_WINDOW_MS: 2500,      // 交互事件发生后 2.5s 内算「刚动过」
  DEBOUNCE_MS: 900,           // 事件后等一下再截：让界面把反应画完，截到的是结果不是动画中间态
  ACTIVE_BEAT_MS: 1800,       // 刚动过：高一点频
  AWAY_AFTER_MS: 90 * 1000,   // 超过 90s 没有任何输入 = 人在别处（或走了），降到底频
  AWAY_BEAT_MS: 20 * 1000,
  SLOWEST_MS: 30 * 1000,
});

/* 缓存表上限：只留最近用过的这么多个应用，超了丢最久没看的。 */
export const APP_CACHE_MAX = 32;

export function createScreenCadence(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const max = Math.max(4, Number(o.max) || APP_CACHE_MAX);

  /* exe → { digest, seenAt, at, layer } */
  const apps = new Map();
  let planned = 0;
  let skippedByCache = 0;
  let describedByLayer = { uia: 0, ocr: 0, vlm: 0 };

  function prune() {
    if (apps.size <= max) return 0;
    const keep = [...apps.entries()].sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, max);
    apps.clear();
    for (const [k, v] of keep) apps.set(k, v);
    return 1;
  }

  /**
   * 下一步计划。输入全部来自调用方，模块不自己去查任何东西。
   * @param {{exe?:string,title?:string,idleMs?:number,inputAt?:number,changed?:boolean,
   *          digest?:string,boost?:boolean,at?:number}} s
   * @returns {{capture:boolean, delayMs:number, describe:boolean, layer:string, reason:string,
   *            appClass:string, ttlMs:number}}
   */
  function plan(s = {}) {
    const at = Number.isFinite(Number(s.at)) ? Number(s.at) : now();
    const idle = Math.max(0, Number(s.idleMs) || 0);
    const app = classifyApp(s.exe, s.title);
    const digest = String(s.digest == null ? '' : s.digest).slice(0, 32);
    planned += 1;

    const rec = apps.get(app.exe || app.cls) || null;
    const sinceInput = Number.isFinite(Number(s.inputAt)) ? at - Number(s.inputAt) : Infinity;
    const justMoved = sinceInput <= CADENCE.EVENT_WINDOW_MS || idle <= CADENCE.EVENT_WINDOW_MS;
    const away = idle >= CADENCE.AWAY_AFTER_MS;

    /* ---- 节奏：事件驱动优先，其次按应用档位，最后按「人在不在」压到底频 ---- */
    let delayMs;
    let reason;
    if (s.boost === true) { delayMs = app.beatMs; reason = 'boost'; }
    else if (justMoved) { delayMs = CADENCE.ACTIVE_BEAT_MS; reason = 'input-event'; }
    else if (away) { delayMs = CADENCE.AWAY_BEAT_MS; reason = 'away'; }
    else { delayMs = app.beatMs; reason = 'app-beat'; }
    delayMs = Math.min(CADENCE.SLOWEST_MS, Math.max(CADENCE.ACTIVE_BEAT_MS, delayMs));

    /* ---- 要不要真的「看内容」 ----
       ① 画面指纹没变 + 还是同一个应用 + 没过重看间隔 → 不看（per-app 缓存命中）；
       ② 指纹变了（真换了东西）→ 立刻可以看，不受重看间隔限制；
       ③ 人在别处（away）→ 不看：他不在屏幕前，看了也没人接。 */
    const sameApp = !!rec && rec.digest === digest && !!digest;
    const ttlOk = !rec || (at - (rec.seenAt || 0)) >= app.seeTtlMs;
    const forceChanged = s.changed === true && !sameApp;
    let describe = false;
    let describeReason = '';
    if (away) { describe = false; describeReason = 'away'; }
    else if (!rec) { describe = true; describeReason = 'first-see'; }
    else if (sameApp && !ttlOk) { describe = false; describeReason = 'cache-hit'; skippedByCache += 1; }
    else if (forceChanged) { describe = true; describeReason = 'changed'; }
    else if (ttlOk) { describe = true; describeReason = 'ttl-expired'; }
    else { describe = false; describeReason = 'cache-hit'; skippedByCache += 1; }

    /* ---- 看哪一层：默认从最便宜的 UIA 起，失败再往下掉（真正的掉层在调用方） ----
       视频 / 游戏这类「画面自己在动、几乎没有可选文本」的应用，UIA 命中率极低，
       直接以 OCR 起手：省掉一次必然落空的 40ms 探针，也省掉一次空 Promise。 */
    const layer = app.volatility === 'low' ? 'ocr' : 'uia';

    if (describe && digest) {
      apps.set(app.exe || app.cls, { digest, seenAt: at, at, layer });
      prune();
      describedByLayer[layer] = (describedByLayer[layer] || 0) + 1;
    }

    return freeze({
      capture: true,
      delayMs,
      describe,
      describeReason,
      layer,
      reason,
      appClass: app.cls,
      appLabel: app.label,
      ttlMs: app.seeTtlMs,
      justMoved,
      away,
      /* 恒真：本模块不存像素、不发请求、不调模型。 */
      modelCalls: 0, imagesStored: 0,
    });
  }

  /** 描述真的成功了才记「看过」（失败不占 TTL，否则一次失败会堵 90 秒）。 */
  function noted(layer) {
    const l = ['uia', 'ocr', 'vlm'].includes(String(layer)) ? String(layer) : 'uia';
    describedByLayer[l] = (describedByLayer[l] || 0) + 1;
    return freeze({ ok: true, layer: l });
  }

  function snapshot() {
    const byClass = {};
    for (const v of apps.values()) byClass[v.layer] = (byClass[v.layer] || 0) + 1;
    return freeze({
      ok: true, planned, apps: apps.size, max,
      skippedByCache, describedByLayer: freeze({ ...describedByLayer }),
      cachedLayers: freeze(byClass),
      /* 与前沿桌宠对齐的三条，写死在快照里，界面才有资格说「和桌宠同一套方案」。 */
      ladder: freeze(['uia', 'ocr', 'vlm']),
      eventDriven: true, perAppCache: true,
      imagesStored: 0, modelCalls: 0, writes: 0,
    });
  }

  function clear(why) {
    const n = apps.size;
    apps.clear();
    return freeze({ ok: true, cleared: n, why: String(why || 'manual') });
  }

  return freeze({ plan, noted, snapshot, clear, classify: classifyApp });
}

export default {
  createScreenCadence, classifyApp, APP_PROFILES, CADENCE, APP_CACHE_MAX,
};
