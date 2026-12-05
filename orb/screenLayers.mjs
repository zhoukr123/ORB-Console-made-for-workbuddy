/* screenLayers.mjs — 「看得到屏幕，却读不出文字」时，哪一层断了（2026-11-16）
 *
 * 用户原话：「他人说当前看到我的屏幕，读不出可用文字，这是为什么？」
 * 在这之前，桥只能注入一句笼统的「当前这一屏没读出可用文字」。可实际上读屏是
 * **三层阶梯**，每一层的失败原因完全不重叠，可采取的行动也完全不同：
 *
 *   L0 UIA   —— 前台窗口的 DocumentRange。本机实测多数 Electron / 自绘界面直接回
 *               `no-text-pattern`：不是故障，是这类窗口**根本没有**可读的文本结构。
 *   L1 OCR   —— 本地 Windows.Media.Ocr，零外发。受两条硬约束：UIA 空了才轮到它；
 *               8 秒最小间隔（别把 CPU 摁死），所以常常是「这次没到窗口」而不是失败。
 *   L2 视觉  —— 唯一要花外部额度的那层，依赖「设置 › 视觉」的槽位。没配就永远空。
 *
 * 三层同时空的概率不低（自绘界面 + OCR 没到点 + 没配视觉模型），而这句话到了模型
 * 嘴里很容易被编成「我没有权限 / 我的眼睛被锁在代码里」—— 那是假的：既没被锁，
 * 授权也是开着的。所以本模块的产出有两件事必须确定：
 *   ① 每一层**具体**为什么没出字（可核对，不是形容词）；
 *   ② 一句钉死事实的边界说明，禁止把「读不到文字」讲成「没有能力」。
 *
 * 纪律：零 IO、零模型、零像素。只吃「面板报上来的层结果」，只吐判定。
 */
const freeze = (v) => Object.freeze(v);

/** 三层阶梯，顺序即尝试顺序。 */
export const LAYERS = freeze(['uia', 'ocr', 'vlm']);

export const LAYER_INFO = freeze({
  uia: freeze({ name: 'L0 UIA 无障碍文本', nature: '本地读取 / 零外发', needsConfig: false }),
  ocr: freeze({ name: 'L1 本地 OCR', nature: '本地读取 / 零外发', needsConfig: false }),
  vlm: freeze({ name: 'L2 视觉模型', nature: '调用外部视觉接口 / 计费', needsConfig: true }),
});

/** 失败归因码。给测试与统计用；文案另出。 */
export const CODE = freeze({
  WON: 'won',              // 这一层出字了
  SKIPPED: 'skipped',      // 这一层没试（节奏直接从下一层开始）
  NO_STRUCTURE: 'no-structure', // 窗口根本没有可读文本结构（UIA 专属）
  BLANK: 'blank',          // 通道在，但这一屏就是没有字
  THROTTLED: 'throttled',  // 没到最小间隔，这次主动放弃
  UNCONFIGURED: 'unconfigured', // 需要配置才能用（视觉槽）
  BUDGET: 'budget',        // 预算用尽（视觉 12s / 10min 8 次）
  CAPTURE: 'capture',      // 抓帧 / 编码失败
  ERROR: 'error',          // 通道自身报错
  UNKNOWN: 'unknown',
});

/* 已知原因的精确文案。键是小写原样匹配（各层自己的 reason 字符串）。 */
const REASON_TABLE = freeze({
  /* —— L0 UIA —— */
  'no-text-pattern': freeze({ code: CODE.NO_STRUCTURE, text: '这个窗口不提供可读的文本结构（自绘界面 / 画布 / 游戏），UIA 天然读不出' }),
  'uia-empty': freeze({ code: CODE.BLANK, text: 'UIA 结构在，但这一屏没有文字节点' }),
  'script-missing': freeze({ code: CODE.ERROR, text: '本机缺少 UIA 读取脚本（安装包不完整）' }),
  'spawn-error': freeze({ code: CODE.ERROR, text: 'UIA 读取进程起不来' }),
  'no-output': freeze({ code: CODE.ERROR, text: 'UIA 脚本没有输出' }),
  'parse-error': freeze({ code: CODE.ERROR, text: 'UIA 输出不是预期结构' }),
  /* —— L1 OCR —— */
  'no-ocr': freeze({ code: CODE.ERROR, text: '本地 OCR 引擎没接上（系统未装 OCR 语言包）' }),
  'no-source': freeze({ code: CODE.CAPTURE, text: '抓不到屏幕源' }),
  'empty-frame': freeze({ code: CODE.CAPTURE, text: '抓到的这一帧是空的' }),
  'encode-failed': freeze({ code: CODE.CAPTURE, text: '帧编码失败，OCR 没拿到图' }),
  'no-text': freeze({ code: CODE.BLANK, text: 'OCR 跑过了，这一屏它一个字也没认出来' }),
  /* —— L2 视觉 —— */
  'no-slot': freeze({ code: CODE.UNCONFIGURED, text: '没配置视觉模型（设置 › 视觉 里配一个就能读图）' }),
  budget: freeze({ code: CODE.BUDGET, text: '视觉预算用尽（12 秒最小间隔 / 10 分钟最多 8 次）' }),
  'capture-fail': freeze({ code: CODE.CAPTURE, text: '重抓高清帧失败' }),
  'encode-fail': freeze({ code: CODE.CAPTURE, text: '高清帧编码失败' }),
  empty: freeze({ code: CODE.BLANK, text: '视觉模型返回了空内容' }),
  /* —— 通用 —— */
  unavailable: freeze({ code: CODE.ERROR, text: '这条通道在当前版本没接上' }),
  timeout: freeze({ code: CODE.ERROR, text: '读取超时' }),
  throttled: freeze({ code: CODE.THROTTLED, text: '没到最小间隔，这次主动没试' }),
});

/** 单个原因 → { code, text }。未知原因按 ERROR 处理并把原文带出来（便于排查，不吞）。 */
export function reasonOf(reason) {
  const raw = String(reason == null ? '' : reason).trim();
  const key = raw.toLowerCase();
  const hit = REASON_TABLE[key];
  if (hit) return freeze({ code: hit.code, text: hit.text });
  if (!raw) return freeze({ code: CODE.UNKNOWN, text: '没有给出原因' });
  /* 形如 "error: HTTP 401" 的透传：保留原文，截短。 */
  return freeze({ code: CODE.ERROR, text: raw.replace(/\s+/g, ' ').slice(0, 90) });
}

/** 一次尝试 → 归一后的记录。ok 由调用方给（层拿到非空文本才算 ok）。 */
export function classifyAttempt(a) {
  const src = a && typeof a === 'object' ? a : {};
  const layer = LAYERS.includes(src.layer) ? src.layer : 'uia';
  if (src.ok === true) {
    return freeze({ layer, ok: true, code: CODE.WON, reason: '', text: '' });
  }
  if (String(src.reason || '').toLowerCase() === 'skipped') {
    return freeze({ layer, ok: false, code: CODE.SKIPPED, reason: 'skipped', text: '这一层没试（按节奏直接从下一层开始）' });
  }
  const r = reasonOf(src.reason);
  return freeze({ layer, ok: false, code: r.code, reason: String(src.reason || ''), text: r.text });
}

/* 「最该先动哪一层」：只从**用户能动手**的角度挑，不是从技术难度挑。 */
function pickBlocking(attempts) {
  const by = (layer) => attempts.find((x) => x.layer === layer) || null;
  const vlm = by('vlm');
  /* 没配视觉模型是唯一「配一下就能修好」的断点，优先级最高。 */
  if (vlm && vlm.code === CODE.UNCONFIGURED) return 'vlm';
  const ocr = by('ocr');
  /* OCR 只是没到窗口：等它一次就可能有字，比让用户换窗口便宜。 */
  if (ocr && (ocr.code === CODE.THROTTLED || ocr.code === CODE.SKIPPED)) return 'ocr';
  /* UIA 明确「没有文本结构」而 OCR 又根本没试过：该落的那一层没落。 */
  const uia = by('uia');
  if (uia && uia.code === CODE.NO_STRUCTURE && (!ocr || ocr.code === CODE.SKIPPED)) return 'ocr';
  /* 其余按「最后一层失败的那层」——它就是当前的天花板。 */
  const failed = attempts.filter((x) => !x.ok);
  return failed.length ? failed[failed.length - 1].layer : null;
}

const HINT = freeze({
  vlm: '去「设置 › 视觉」配一个主力模型，图就能读了；不配也不影响只看文字。',
  ocr: '本地 OCR 有 8 秒最小间隔，等它下一次就会补上；急着要就再问一遍。',
  uia: 'UIA 这条路对自绘界面无效，属正常；让它落到本地 OCR 那一层即可。',
  null: '让用户截个图或把文字贴过来，比自己反复试便宜。',
});

/**
 * 三层诊断。
 * @param {object} input
 * @param {Array}  input.layers  [{layer:'uia'|'ocr'|'vlm', ok:boolean, reason:string}]
 * @param {string} input.query   用户这句话（只用于回报，不参与判定）
 * @returns 冻结对象，字段含义见下方注释
 */
export function diagnose(input = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const list = Array.isArray(src.layers) ? src.layers : [];
  const attempts = list
    .filter((x) => x && LAYERS.includes(x.layer))
    .map(classifyAttempt);
  /* 同一层报了多次（OCR 重试等）：只留最后一次，避免「失败三次」被读成「三个断点」。 */
  const last = new Map();
  for (const a of attempts) last.set(a.layer, a);
  const uniq = LAYERS.map((l) => last.get(l)).filter(Boolean);

  const won = uniq.find((a) => a.ok) || null;
  const failed = uniq.filter((a) => !a.ok);
  const blocking = won ? null : pickBlocking(uniq);
  const verdict = won ? 'won' : (uniq.length ? 'all-failed' : 'nobody-tried');

  return freeze({
    ok: true,
    verdict,
    won: won ? won.layer : null,
    /* 只报真实试过的层（skipped 也留着，否则「为什么没试 OCR」无从解释）。 */
    attempts: freeze(uniq),
    failedLayers: freeze(failed.map((x) => x.layer)),
    blocking,
    hint: HINT[String(blocking)] || HINT.null,
    /* 给模型看的边界：这句话必须原样钉住，不许它把「读不到文字」讲成「没有能力」。 */
    boundary: '这是「这一屏没读出文字」，不是「没有权限」「被锁在代码里」「看不了屏幕」——授权是开着的，通道也都试过了。',
    layers: LAYERS,
    at: Number.isFinite(Number(src.at)) ? Number(src.at) : Date.now(),
  });
}

/**
 * 把诊断说成一句人话（注入上下文 / 回给面板都用它，避免两处口径走散）。
 * 所有层成功时不返回空话，而是明确「这次是 <层> 读到的」。
 */
export function explain(diag) {
  const d = diag && typeof diag === 'object' ? diag : diagnose({});
  if (d.verdict === 'won') {
    const w = d.attempts.find((x) => x.ok);
    return (LAYER_INFO[w.layer] || {}).name + ' 读到了这一屏的文字。';
  }
  if (d.verdict === 'nobody-tried') {
    return '这一轮没有任何一层真正去读过屏幕（没有可用的采帧）。';
  }
  const parts = d.attempts.map((a) => {
    const name = (LAYER_INFO[a.layer] || {}).name || a.layer;
    return name + '：' + (a.code === CODE.SKIPPED ? '没试' : a.text);
  });
  return parts.join('；') + '。';
}

/** 只读快照（给 /api 端点回执用，字段与 diagnose 一致，另加一句人话）。 */
export function snapshot(diag) {
  const d = diag && typeof diag === 'object' ? diag : null;
  if (!d) return freeze({ ok: true, empty: true, note: '还没有任何一轮屏幕读取的诊断记录' });
  return freeze({
    ok: true, empty: false,
    verdict: d.verdict, won: d.won, blocking: d.blocking,
    attempts: d.attempts, failedLayers: d.failedLayers,
    explain: explain(d), hint: d.hint, boundary: d.boundary, at: d.at,
    /* 纪律声明：本模块不采帧、不落盘、不调模型。 */
    captures: 0, modelCalls: 0, writes: 0,
  });
}

export default { LAYERS, LAYER_INFO, CODE, classifyAttempt, reasonOf, diagnose, explain, snapshot };
