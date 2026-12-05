/* companionEngine.mjs — 「这一轮到底由谁回答」（2026-11-16）
 *
 * 用户原话：「为什么我自己手动调了之后仍然使用默认的模型？」
 *
 * 事实是对话走的是一条**固定的优先级链**，而面板上那一档只在链尾才起作用：
 *
 *   ① custom-model.json 里 activeId 命中的那一条 —— 有就直接用，**不看面板**
 *   ② 面板「后台 Agent 模型」选中的内置档 —— 只在 ① 为空时生效
 *   ③ CLI 默认档 —— 面板选「默认（跟随 CLI）」（value 为空）时
 *
 * ①>② 是刻意设计（用户配了自建接口就是要用它），但它此前**完全不可见**：
 * 面板照样显示着刚切的那一档，回执里也没有任何字段说「这一轮不是它答的」。
 * 于是「我调了没生效」这个判断必然出现，而且用户无从证伪 —— 只能一遍遍试。
 *
 * 所以本模块把这件事说成一个可核对的对象：引擎、模型名、面板档有没有被忽略、
 * 花不花 WorkBuddy 积分。两条对话出口（整段 / 流式）与 /api/companion/model-state
 * 共用同一份判定，避免「面板说一套、日志说另一套」。
 *
 * 纪律：纯函数、零 IO、零密钥。密钥永远不经过这里。
 */
const freeze = (v) => Object.freeze(v);

export const ENGINE = freeze({ CUSTOM: 'custom', CLI: 'cli' });

/** 面板用来表示「后台任务走用户自己的接口」的哨兵值（与 bridge 的 CUSTOM_ENGINE 同值）。 */
export const PANEL_CUSTOM_SENTINEL = '__custom__';
/** 面板下拉首项「默认（跟随 CLI）」的哨兵值。 */
export const PANEL_DEFAULT_SENTINEL = 'cli-default';

/**
 * 判定这一轮由谁回答。
 * @param {object|null} custom    readCustomModel() 的结果（null = 没配 / 配了但字段不全）
 * @param {string} builtinId      sanitizeModelId(面板传的 model) 的结果，可能为空
 * @returns 冻结对象，字段见下方注释
 */
export function engineOf(custom, builtinId) {
  /* 自定义模型是唯一「无条件优先」的：只要它字段齐（readCustomModel 已校验），
     面板选什么都改不了这一轮的去向。所以这里必须把 panelPickIgnored 明写出来。 */
  if (custom && typeof custom === 'object' && custom.baseUrl && custom.model) {
    return freeze({
      engine: ENGINE.CUSTOM,
      model: String(custom.model),
      name: String(custom.name || ''),
      source: 'custom-model.json',
      panelPickIgnored: true,
      /* 走自建接口 = 不经过 WorkBuddy，按调用方自己的额度计 token。
         这一条直接决定「面板 token 账为什么没有这一轮」，比任何解释都实在。 */
      spendsCredits: false,
      /* 措辞只说「走哪条路」，不断言「答出来了」—— 失败回执也带这份描述，
         写成「这一轮由自建接口回答」在接口报错时就是假话。 */
      note: '已配置自定义模型：面板模型档不参与，这一轮走自建接口（按自己的额度计 token，不进 CLI token 账）',
    });
  }
  const id = String(builtinId == null ? '' : builtinId).trim();
  const isDefault = !id || id === PANEL_DEFAULT_SENTINEL;
  return freeze({
    engine: ENGINE.CLI,
    model: isDefault ? PANEL_DEFAULT_SENTINEL : id,
    name: isDefault ? '默认（跟随 CLI）' : id,
    source: 'panel',
    panelPickIgnored: false,
    spendsCredits: true,
    note: isDefault
      ? '未配置自定义模型：走 CLI 默认档，计入 token 账'
      : '未配置自定义模型：走面板选中的内置档，计入 token 账',
  });
}

/**
 * 给用户看的优先级说明。**必须与 engineOf 的判定同源** ——
 * 两处各写一份文案，迟早会有一处先过期。
 */
export function previewChain(customConfigured) {
  return freeze([
    '① custom-model.json 里 activeId 命中的那一条（有就直接用，不看面板）',
    `   当前：${customConfigured ? '已配置 → 这一档生效，面板档被忽略' : '未配置 → 看下一档'}`,
    '② 面板「后台 Agent 模型」选中的内置档（仅在 ① 为空时生效）',
    '③ CLI 默认档（面板选「默认（跟随 CLI）」时）',
    '★ 走 ① 按自己的额度计 token，不进 CLI token 账；走 ② ③ 才计入。',
  ]);
}

/** 只读快照：/api/companion/model-state 直接回它，字段与 engineOf 一致。 */
export function snapshot(custom, builtinId) {
  const eff = engineOf(custom, builtinId);
  return freeze({
    ok: true,
    effective: eff,
    customConfigured: !!(custom && custom.baseUrl && custom.model),
    customName: custom ? String(custom.name || '') : '',
    customModel: custom ? String(custom.model || '') : '',
    customSupportsToolCall: custom ? custom.supportsToolCall !== false : null,
    panelPickEffective: !eff.panelPickIgnored,
    previewChain: previewChain(!!(custom && custom.baseUrl && custom.model)),
    /* 只回字段判定，不回 baseUrl（那是用户的内网地址）与 key（永不离开主进程）。 */
    redacted: freeze({ baseUrl: true, key: true }),
  });
}

export default { ENGINE, PANEL_CUSTOM_SENTINEL, PANEL_DEFAULT_SENTINEL, engineOf, previewChain, snapshot };
