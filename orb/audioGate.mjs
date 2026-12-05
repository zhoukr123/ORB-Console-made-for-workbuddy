/* audioGate.mjs — 声学门 + ASR 幻觉证伪（V-03）
 *
 * 纯逻辑判定层：不加载模型、不下载权重。输入是本地 ASR 服务的可选 probe 输出，
 * 判据照抄 video-watch-plus/scripts/asr_hallucination_check.py：
 *   对照组（开 VAD） / 实验组（关 VAD 强制出字）→
 *   幻觉签名 = 「时间窗互不重叠、文本却完全一致」的模板句重复 + no_speech 均值。
 * 铁律：转写文本非空 ≠ 有语音。
 */
const freeze = Object.freeze;
const textOf = (v) => String(v == null ? '' : v).trim();

export const NOSPEECH_THRESHOLD = 0.4;
export const UNIQUE_RATIO_MIN = 0.5;
export const CODE = freeze({
  OK: 'speech-likely',
  BOTH_EMPTY: 'hallucination-both-empty',
  VAD_EMPTY: 'hallucination-vad-empty',
  NOSPEECH: 'hallucination-no-speech',
  TEMPLATE: 'hallucination-template-repeat',
  DEGRADED: 'probe-unavailable',
});

export const VERDICT = freeze({ LIKELY: 'likely', HALLUCINATION: 'hallucination', UNKNOWN: 'unknown' });

function uniqueRatio(segs = []) {
  const list = Array.isArray(segs) ? segs : [];
  if (!list.length) return 0;
  const texts = list.map((s) => textOf(s && s.text)).filter(Boolean);
  if (!texts.length) return 0;
  return new Set(texts).size / texts.length;
}

/**
 * @param {{vadSegments?:Array, forcedSegments?:Array, noSpeechAvg?:number,
 *          probeAvailable?:boolean, acousticKind?:string}} input
 * @returns {{speechLikely:boolean, verdict:string, code:string, reasons:string[], uniqueRatio:number}}
 */
export function judgeSpeech(input = {}) {
  const i = input && typeof input === 'object' ? input : {};
  if (i.probeAvailable === false) {
    return freeze({ speechLikely: false, verdict: VERDICT.UNKNOWN, code: CODE.DEGRADED,
      reasons: ['声学 probe 不可用；不能把「转写文本非空」当有人声'], uniqueRatio: 0 });
  }
  const vad = Array.isArray(i.vadSegments) ? i.vadSegments : [];
  const forced = Array.isArray(i.forcedSegments) ? i.forcedSegments : [];
  const avg = Number.isFinite(Number(i.noSpeechAvg)) ? Number(i.noSpeechAvg) : 0;
  const ratio = uniqueRatio(forced);
  const reasons = [];
  let code = CODE.OK;
  let verdict = VERDICT.LIKELY;

  if (!vad.length && !forced.length) {
    code = CODE.BOTH_EMPTY; verdict = VERDICT.HALLUCINATION;
    reasons.push('VAD 与强制模式均未产出文本');
  } else if (!vad.length && avg >= NOSPEECH_THRESHOLD) {
    code = CODE.VAD_EMPTY; verdict = VERDICT.HALLUCINATION;
    reasons.push('VAD（与语言模型无关）无输出，且模型自报 no_speech 均值偏高');
  } else if (avg >= NOSPEECH_THRESHOLD && ratio < UNIQUE_RATIO_MIN) {
    code = CODE.NOSPEECH; verdict = VERDICT.HALLUCINATION;
    reasons.push('no_speech 均值高且强制输出集中在少数模板句');
  } else if (forced.length >= 2 && ratio < UNIQUE_RATIO_MIN) {
    code = CODE.TEMPLATE; verdict = VERDICT.HALLUCINATION;
    reasons.push('时间窗不重叠但文本重复，是幻觉签名');
  } else {
    reasons.push('VAD 有输出且强制模式文本多样，判为可信');
  }
  if (i.acousticKind && /music|silence|instrumental|音乐|静音|器乐/i.test(String(i.acousticKind)) && !vad.length) {
    verdict = VERDICT.HALLUCINATION;
    code = CODE.VAD_EMPTY;
    reasons.push('声学侦察判定为音乐/静音/器乐，且 VAD 无输出');
  }
  return freeze({ speechLikely: verdict === VERDICT.LIKELY, verdict, code,
    reasons: freeze(reasons), uniqueRatio: +ratio.toFixed(3), noSpeechAvg: +avg.toFixed(3) });
}

/** 声学门必须排在台词复核之前；顺序错了直接拒，不静默放行。 */
export function checkOrder(steps = []) {
  const list = Array.isArray(steps) ? steps.map(String) : [];
  const gate = list.indexOf('audio-probe');
  const review = list.indexOf('transcript-review');
  const ok = gate !== -1 && (review === -1 || gate < review);
  return freeze({ ok, code: ok ? 'ok' : 'probe-after-review', gate, review });
}

export function createAudioGate() {
  let judged = 0, hallucinations = 0, unknowns = 0;
  return freeze({
    judge: (i) => {
      judged += 1;
      const r = judgeSpeech(i);
      if (r.verdict === VERDICT.HALLUCINATION) hallucinations += 1;
      if (r.verdict === VERDICT.UNKNOWN) unknowns += 1;
      return r;
    },
    checkOrder,
    stats: () => freeze({ judged, hallucinations, unknowns }),
  });
}

export default { NOSPEECH_THRESHOLD, UNIQUE_RATIO_MIN, CODE, VERDICT, judgeSpeech, checkOrder, createAudioGate };
