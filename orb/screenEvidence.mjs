/* screenEvidence.mjs — 屏幕证据层：「提问那一刻手上已经有什么」
 * （2026-11-13，用户要求「用户提出要求 / 判定可以主动说话时能立刻回答」）
 *
 * ── 为什么现在的链路答不快 ────────────────────────────────────────────────
 * 旧链路是「后台按节拍截帧 → 调视觉模型写一句描述 → 存进环形 → 对话时引用」。
 * 它有两个天生的延迟：
 *   ① 描述是**事先**写好的，提问那一刻屏幕上可能已经换了；
 *   ② 为了让描述新鲜，后台必须反复调模型 —— 又贵又慢，还被预算逼着拉长间隔。
 * 所以「实时感」靠加频率是加不出来的：越加越贵，而且永远慢半拍。
 *
 * ── 前沿插件（bili-vision 那一路「三件套」）的做法 ─────────────────────────
 * 它们不预写摘要，而是**在要用的时候现取三路证据，能本地拿的绝不调模型**：
 *   画面帧（带时间戳，按变化分选，拼图降 token）+ 字幕/ASR + 画面 OCR，
 *   并且**按内容哈希分别缓存**（同一张图不重复 OCR / 不重复识别）。
 *   另一条关键纪律：默认走 inspect（把证据交给当前模型，0 次额外 API 调用），
 *   只有明确要「独立视觉模型回答」时才走 run。
 *
 * ── 本模块落到 ORB 上的形态 ───────────────────────────────────────────────
 *  · 一张**内容哈希 → 证据**的缓存表（digest 就是 screenAware 算的感知哈希）；
 *  · 三路证据分级：uiaText（UIA，~40ms，最便宜）→ ocrText（本地 OCR）→ vlmText（最贵）；
 *  · `resolveForChat()` 在**提问那一刻**回答三件事：手上有哪一路、有多旧、还缺什么；
 *  · 明确的新鲜度语义（hot / warm / stale / gone），旧了就如实标「N 秒前」；
 *  · 需要视觉时才 needVision（图标 / 图表 / 报错弹窗这类 UIA 与 OCR 都读不出的东西）。
 *
 * 纪律：零 IO、零模型、零像素。它只**管证据**，不采帧、不描述、不外发。
 * 所有 probe 都由宿主注入（同一份实现既能单测，也能跑真机）。
 */
const freeze = (v) => Object.freeze(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v) || 0));

const SEC = 1000;
const MIN = 60 * SEC;

/* 新鲜度分档。数字按「人眼能容忍多久的错位」定，不是按模型能力定：
   3 秒内用户感觉不到差别；20 秒内还算「刚才」；90 秒后必须说清是旧的。 */
export const FRESHNESS = freeze({
  hot: 3 * SEC,
  warm: 20 * SEC,
  stale: 90 * SEC,
});

/* 「这件事得看一眼图」的判据：UIA 与 OCR 都是文本，读不出图标、颜色、布局、图表形状。
   命中这些词就标 needVision —— 让主模型知道「要不要那张缩略图」。 */
const VISUAL_HINTS = freeze([
  '图标', '那个按钮', '长什么样', '什么颜色', '配色', '布局', '排版', '界面',
  '图表', '曲线', '折线', '柱状', '饼图', '截图', '这张图', '这个图', '画的',
  '报错框', '弹窗', '长啥样', '样子', '贴图', '画面',
]);

export const CACHE_MAX = 24;

/** exe 归一：小写、去路径、去 .exe。缓存「同一应用」那一层要靠它对齐。 */
export function normExe(exe) {
  return String(exe == null ? '' : exe).toLowerCase().replace(/^.*[\\/]/, '').replace(/\.exe$/, '').slice(0, 40);
}

/** 内容哈希的规整：digest 来自 screenAware（16 位十六进制），其它来源按字符串截断。 */
export function keyOf(digest, exe) {
  const d = String(digest == null ? '' : digest).trim().slice(0, 40);
  if (d) return d;
  return 'app:' + String(exe == null ? '' : exe).toLowerCase().slice(0, 32);
}

/** 用户这句话是不是在问「画面上长什么样」这一类视觉问题。 */
export function wantsVisual(query) {
  const q = String(query == null ? '' : query);
  if (!q) return false;
  return VISUAL_HINTS.some((k) => q.includes(k));
}

/* 「这句话在指屏幕」的判据：比 VISUAL_HINTS 更宽 —— 只要明确指向「你看到的 / 我这屏幕上」，
   就该去看一眼。刻意不做语义理解，只做确定性的指代命中，可审计、可单测。 */
const SCREEN_HINTS = freeze([
  '你看到', '你看见', '你看到了', '屏幕上', '屏幕里', '这个页面', '当前窗口', '这个窗口',
  '我在干嘛', '我在做什么', '我在干什么', '你看一眼', '你看一下', '你看看我', '帮我看看这个',
  '我这边显示', '这个报错', '这个弹窗', '这个界面', '你现在看到', '我开着', '这张图',
]);

/** 用户是不是在明确让「看一眼屏幕」。 */
export function wantsScreen(query) {
  const q = String(query == null ? '' : query);
  if (!q) return false;
  return SCREEN_HINTS.some((k) => q.includes(k)) || wantsVisual(q);
}

/**
 * 选择性触发的闸门（2026-11-13 用户口径）：**不是每轮都看**，只在两种情况下用屏幕证据——
 *   ① 用户这句话明确指向屏幕（「你看到什么」「我这个报错」…）；
 *   ② 伙伴自己判定这一轮要靠看到的内容说话（策略层选出「见证具体」，或主动开口时手里有新鲜观察）。
 * 其余情况一律不注入：既省 token，也避免「我一直在看你屏幕」那种监视感。
 *
 * @param {{query?:string, strategyId?:string, proactive?:boolean, hasFreshObservation?:boolean,
 *          observeGranted?:boolean}} s
 */
export function gate(s = {}) {
  const o = s && typeof s === 'object' ? s : {};
  if (o.observeGranted === false) {
    return freeze({ use: false, why: 'no-grant', wantVision: false });
  }
  const q = String(o.query || '');
  if (q && wantsScreen(q)) {
    return freeze({ use: true, why: 'user-asked-screen', wantVision: wantsVisual(q) });
  }
  /* 策略层选了「见证具体」：这条策略的正文要求引用一个具体观察，没证据就无从见证。 */
  if (String(o.strategyId || '') === 'witness') {
    return freeze({ use: true, why: 'strategy-witness', wantVision: false });
  }
  /* 主动开口：只有在手里已经有新鲜观察时才用它；没有就不为了开口去现看（那是监视）。 */
  if (o.proactive === true) {
    return o.hasFreshObservation === true
      ? freeze({ use: true, why: 'proactive-with-observation', wantVision: false })
      : freeze({ use: false, why: 'proactive-without-observation', wantVision: false });
  }
  return freeze({ use: false, why: 'not-needed', wantVision: false });
}

export function freshnessOf(ageMs) {
  const a = Math.max(0, Number(ageMs) || 0);
  if (a <= FRESHNESS.hot) return 'hot';
  if (a <= FRESHNESS.warm) return 'warm';
  if (a <= FRESHNESS.stale) return 'stale';
  return 'gone';
}

export function createScreenEvidence(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const max = Math.max(4, Number(o.max) || CACHE_MAX);

  /** key → { key, exe, title, uiaText, ocrText, vlmText, at, layer, seen } */
  const map = new Map();
  let ingested = 0;
  let hits = 0;
  let misses = 0;

  function prune() {
    if (map.size <= max) return 0;
    const keep = [...map.entries()].sort((a, b) => (b[1].seen || 0) - (a[1].seen || 0)).slice(0, max);
    map.clear();
    for (const [k, v] of keep) map.set(k, v);
    return 1;
  }

  /** 记一路证据。同一 key 有则合并（不同层各自更新，互不覆盖）。 */
  function ingest(input = {}) {
    const s = input && typeof input === 'object' ? input : {};
    const at = Number.isFinite(Number(s.at)) ? Number(s.at) : now();
    const key = keyOf(s.digest, s.exe);
    const cur = map.get(key) || {};
    const next = {
      key,
      /* exe 统一成「小写、去路径」：不同调用方给的形式不一样，不归一会互相认不出。 */
      exe: normExe(s.exe || cur.exe || ''),
      title: String(s.title || cur.title || '').slice(0, 120),
      uiaText: typeof s.uiaText === 'string' && s.uiaText ? s.uiaText.slice(0, 900) : (cur.uiaText || ''),
      ocrText: typeof s.ocrText === 'string' && s.ocrText ? s.ocrText.slice(0, 900) : (cur.ocrText || ''),
      vlmText: typeof s.vlmText === 'string' && s.vlmText ? s.vlmText.slice(0, 400) : (cur.vlmText || ''),
      layer: String(s.layer || cur.layer || 'uia'),
      at: at,
      seen: at,
    };
    if (!next.uiaText && !next.ocrText && !next.vlmText) {
      return freeze({ ok: false, code: 'empty', key });
    }
    map.set(key, next);
    prune();
    ingested += 1;
    return freeze({ ok: true, key, layers: freeze({
      uia: !!next.uiaText, ocr: !!next.ocrText, vlm: !!next.vlmText,
    }) });
  }

  /** 现在的画面有没有对应证据。优先按 digest，退到按应用。 */
  function latest(input = {}) {
    const s = input && typeof input === 'object' ? input : {};
    const at = Number.isFinite(Number(s.at)) ? Number(s.at) : now();
    const byDigest = s.digest ? map.get(keyOf(s.digest, s.exe)) : null;
    /* 指纹没对上时退一层：同一应用最近那一份（标 exact=false，让调用方知道不是这一屏）。 */
    let cand = byDigest;
    if (!cand && s.exe) {
      const e = normExe(s.exe);
      for (const v of map.values()) {
        if (v.exe === e && (!cand || (v.at || 0) > (cand.at || 0))) cand = v;
      }
    }
    if (!cand) { misses += 1; return freeze({ ok: true, hit: false, at }); }
    hits += 1;
    const ageMs = Math.max(0, at - (cand.at || 0));
    return freeze({
      ok: true, hit: true, key: cand.key, exe: cand.exe, title: cand.title,
      uiaText: cand.uiaText, ocrText: cand.ocrText, vlmText: cand.vlmText,
      layer: cand.layer, at: cand.at, ageMs, freshness: freshnessOf(ageMs),
      /* 命中同 digest = 画面没变，这一份就是「当前」的；只按应用命中要打折，标出来。 */
      exact: !!byDigest,
    });
  }

  /**
   * 提问那一刻的决策：给什么、缺什么、还要不要等。
   * @param {object} input
   * @param {string} input.query      用户这句话（只用来判「要不要看图」，不存）
   * @param {string} input.exe        当前前台应用
   * @param {string} input.digest     当前帧的感知哈希（面板手上就有）
   * @param {number} input.deadlineMs 还能等多久（默认 900ms：UIA 够，OCR 勉强，VLM 不够）
   */
  function resolveForChat(input = {}) {
    const s = input && typeof input === 'object' ? input : {};
    const at = Number.isFinite(Number(s.at)) ? Number(s.at) : now();
    const deadlineMs = Math.max(0, Number(s.deadlineMs) || 900);
    const wantVision = wantsVisual(s.query);
    const hit = latest({ digest: s.digest, exe: s.exe, at });

    if (!hit.hit) {
      return freeze({
        ok: true, ready: false, exact: false, freshness: 'none', ageMs: null,
        text: '', layer: 'none',
        needUia: true, needOcr: true, needVision: wantVision,
        deadlineMs,
        /* 什么都没有时，先要 UIA（40ms 量级），OCR 可并行但不必等满。 */
        plan: freeze(['uia', wantVision ? 'digest' : 'ocr']),
        hint: '还没有任何画面证据：先取 UIA 文本；需要视觉时才截一张缩略图。',
      });
    }

    /* 证据拼装顺序：UIA 最结构化 → OCR 补充（自绘界面）→ VLM 只在没有前两路时当摘要用。
       三路都有时不全塞：UIA 已经覆盖主体内容，OCR 只补它没读到的。 */
    const bits = [];
    if (hit.uiaText) bits.push(hit.uiaText);
    if (hit.ocrText && hit.ocrText !== hit.uiaText) {
      bits.push((hit.uiaText ? '画面文字（补充）：' : '画面文字：') + hit.ocrText);
    }
    if (!bits.length && hit.vlmText) bits.push('画面：' + hit.vlmText);

    const ageSec = Math.round((hit.ageMs || 0) / 1000);
    const staleTag = hit.freshness === 'hot' ? ''
      : hit.freshness === 'warm' ? '（约 ' + ageSec + ' 秒前）'
        : '（' + ageSec + ' 秒前的画面，可能已经变了）';

    return freeze({
      ok: true,
      ready: bits.length > 0,
      exact: hit.exact,
      freshness: hit.freshness,
      ageMs: hit.ageMs,
      layer: hit.uiaText ? 'uia' : hit.ocrText ? 'ocr' : 'vlm',
      text: bits.length ? bits.join('\n') + (staleTag ? '\n' + staleTag : '') : '',
      /* 该补哪一路：stale/gone 才补；hot 且 exact 就完全不用动。 */
      needUia: hit.freshness === 'stale' || hit.freshness === 'gone' || !hit.uiaText,
      needOcr: hit.freshness === 'gone' && !hit.ocrText,
      needVision: wantVision && !hit.vlmText,
      deadlineMs,
      plan: freeze(hit.freshness === 'hot' && hit.exact ? [] : hit.uiaText ? ['uia'] : ['uia', 'ocr']),
      hint: hit.freshness === 'hot' && hit.exact
        ? '证据是当前的，直接用，不用再等。'
        : '手上的证据偏旧：先补一次 UIA（快），赶不上 deadline 就用手上的并说明是几秒前。',
    });
  }

  function snapshot() {
    return freeze({
      ok: true,
      entries: map.size, max, ingested, hits, misses,
      hitRate: ingested ? Number((hits / Math.max(1, hits + misses)).toFixed(3)) : 0,
      freshness: FRESHNESS,
      /* 明确：只存文本证据与感知哈希，不存像素、不落盘。 */
      imagesStored: 0, persistent: false, modelCalls: 0, writes: 0,
    });
  }

  function clear(why) {
    const n = map.size;
    map.clear();
    return freeze({ ok: true, cleared: n, why: String(why || 'manual') });
  }

  return freeze({ ingest, latest, resolveForChat, snapshot, clear, keyOf, wantsVisual, wantsScreen, gate });
}

export default {
  createScreenEvidence, wantsVisual, wantsScreen, gate, freshnessOf, keyOf, normExe,
  FRESHNESS, CACHE_MAX,
};
