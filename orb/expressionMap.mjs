/* M5 expressionMap —— 结构事件 → 姿态 / 气泡白名单映射（构建期内建，零外部依赖）。
 *
 * 只映射**结构事件**（任务完成、失败、里程碑、问候、被夸……），不映射自由文本：
 * 网页正文、OCR、ASR 里的话永远不能直接变成一句台词或一个姿态。
 * 未知事件 fail-closed 返回 null 映射；未经 timingGate 放行（ctx.allowed）一律不表达。
 *
 * 素材失败的关键约束：降级成文本，**不触发任何替代下载**。downloadAttempts 恒为 0，
 * 由单测锁定 —— 否则「加载失败就自己去网上找一张」会变成不可控的出网口。
 */

import { SESSION_GREETINGS } from './greetingVariety.mjs';

export const EVENT = Object.freeze({
  TASK_DONE: 'task.done',
  TASK_FAIL: 'task.fail',
  MILESTONE: 'task.milestone',
  GREET: 'session.greet',
  IDLE: 'session.idle',
  PRAISE: 'user.praise',
});

export const DENY = Object.freeze({
  UNKNOWN_EVENT: 'unknown-event',
  NOT_ADMITTED: 'not-admitted',
});

/* 白名单：gesture 必须是本表内的 id，不接受请求里传素材地址 / 文件名。
   `bubbles` 是**可选候选组**（2026-11-16）：开场问候固定成一句「在呢」，
   每次进伙伴态都一样，读起来就是录音。现在允许上游从内建候选里挑一句，
   但**挑的必须在这里**（见 map() 的白名单校验），bridge 编一句塞进来一律不认。
   `bubble` 仍是第一项，老调用方与老测试拿到的字段语义不变。 */
const MAP = Object.freeze({
  'task.done': Object.freeze({ gesture: 'done', bubble: '收尾了', tone: 'warm', fallback: '这一步完成了。' }),
  'task.fail': Object.freeze({ gesture: 'loading', bubble: '卡住了', tone: 'soft', fallback: '这一步没走通，可以换个法子。' }),
  'task.milestone': Object.freeze({ gesture: 'nod', bubble: '过了一个节点', tone: 'bright', fallback: '进展记下了，继续下一步。' }),
  'session.greet': Object.freeze({
    gesture: 'greet', bubble: '在呢', bubbles: SESSION_GREETINGS, tone: 'soft', fallback: '我在。',
  }),
  'session.idle': Object.freeze({ gesture: 'sleep', bubble: '安静待着', tone: 'calm', fallback: '先不打扰你。' }),
  'user.praise': Object.freeze({ gesture: 'shy', bubble: '被夸了', tone: 'bright', fallback: '收到，谢谢你。' }),
  /* 常驻主动开口的 ambient 事件（2026-11-13）：proactivity.tick 生成的是
     time.tick / time.period-change，user.idle-long / affect.mood-shift / user.return 来自
     宿主节律。这些事件此前不在表里，chain.text 恒为 null，proactivity 的 grantOk（要求
     text 非空）就恒 false —— 结果只有开场 session.greet 能开口，正是「除了第一句再不
     主动开口」。这里只给最短的中性种子文本：面板会带着它让模型用自己的话说一句，不是照念。 */
  'time.tick': Object.freeze({ gesture: 'nod', bubble: '在', tone: 'soft', fallback: '我在这儿。' }),
  'time.period-change': Object.freeze({ gesture: 'nod', bubble: '换段时间了', tone: 'calm', fallback: '时间过得挺快。' }),
  'user.idle-long': Object.freeze({ gesture: 'sleep', bubble: '歇会儿吧', tone: 'calm', fallback: '坐了挺久了，起来动动吧。' }),
  'affect.mood-shift': Object.freeze({ gesture: 'down', bubble: '心里动了动', tone: 'soft', fallback: '心情变了点。' }),
  'user.return': Object.freeze({ gesture: 'greet', bubble: '回来了', tone: 'warm', fallback: '你回来啦。' }),
  /* 2026-12-05：桌宠模型交互（摸头/碰手/拍身体）纳入主动开口触发后，
     pet.touch 走 /api/companion/life/event → digitalLife.chain('pet.touch') →
     这里没有条目 → text=null → proactivity 的 grantOk（要求 text 非空）恒 false，
     候选 wouldEmit=true 却 emitted=false —— 表现就是「交互了但桌宠不主动开口」。
     与上面 ambient 事件是同一个坑，同样只给最短中性种子：真正台词由模型生成，
     bubble 只是「该说的事」的内部提示，绝不照念。value/interruption 仍由桥侧
     consequenceModel.forecast 按 user.return 先验算，M4 门控与预算一律不放宽。 */
  'pet.touch': Object.freeze({ gesture: 'shy', bubble: '被碰了一下', tone: 'soft', fallback: '嗯？' }),
});

export const EVENT_IDS = Object.freeze(Object.keys(MAP));

/* 不发声的具身层（2026-11-11）：把「在场」与「出声」解耦。
   伙伴态 TTS 继续静默，但静态画面槽位可以在场 —— 真实生命在场不等于一直说话。
   这里只放内建素材 id 的白名单：不接受 URL / 路径 / 文件名，不触发任何下载或网络请求。
   素材失败时 visual 置 null，与 gesture 一起降级为文本，downloadAttempts 恒 0。 */
const VISUAL = Object.freeze({
  'task.done': 'still-warm',
  'task.fail': 'still-soft',
  'task.milestone': 'still-bright',
  'session.greet': 'still-calm',
  'session.idle': 'still-rest',
  'user.praise': 'still-shy',
  /* ambient 主动开口事件（2026-11-13）：与上面的模板配套，均为已有内建素材 id。 */
  'time.tick': 'still-calm',
  'time.period-change': 'still-rest',
  'user.idle-long': 'still-rest',
  'affect.mood-shift': 'still-soft',
  'user.return': 'still-calm',
});
export const VISUAL_IDS = Object.freeze(Object.values(VISUAL));

/* B.2 状态 → 动画翻译层：把伙伴的**内部状态**（在场 / 忙碌 / 低落 / 冻结 …）
 * 也翻成姿态与画面槽位，而不只是「事件」才动。与 EVENT 同口径：只白名单、不收自由文本、
 * 不触发任何下载、失败降级为文本。状态词汇在此自包含，不反向依赖 companionMode，
 * 保持「构建期内建、零外部依赖」。 */
export const STATE = Object.freeze({
  FREEZE: 'state.freeze',   // 被急停 / 用户物理输入让路
  IDLE: 'state.idle',       // 安静待着
  ACTIVE: 'state.active',   // 在场、可对话
  BUSY: 'state.busy',       // 正在处理别的事
  LOWMOOD: 'state.lowmood', // 模拟情绪低落
  GREET: 'state.greet',     // 刚被唤起 / 问候
});

const STATE_MAP = Object.freeze({
  'state.freeze':  { gesture: 'freeze', visual: 'still-freeze', bubble: '先不打扰你', tone: 'calm',  fallback: '我先静下来，你随时叫我。' },
  'state.idle':    { gesture: 'sleep',  visual: 'still-rest',   bubble: '安静待着',   tone: 'calm',  fallback: '先不打扰你。' },
  'state.active':  { gesture: 'awake',  visual: 'still-calm',   bubble: '在呢',       tone: 'soft',  fallback: '我在。' },
  'state.busy':    { gesture: 'think',  visual: 'still-think',  bubble: '忙着呢',     tone: 'soft',  fallback: '我正在处理，稍等。' },
  'state.lowmood': { gesture: 'down',   visual: 'still-soft',   bubble: '有点低落',   tone: 'soft',  fallback: '我状态一般，但还在。' },
  'state.greet':   { gesture: 'greet',  visual: 'still-calm',   bubble: '在呢',       tone: 'soft',  fallback: '我在。' },
});

export const STATE_IDS = Object.freeze(Object.keys(STATE_MAP));

export function createExpressionMap() {
  const failedAssets = new Set();
  let mapped = 0;
  let degraded = 0;
  let downloadAttempts = 0;   // 恒 0，见文件头
  let pickedVaried = 0;       // 走了候选组而不是默认那句的次数（便于确认真的在变）

  /* 候选组取值：**只认表里内建的字符串**。上游想指定某一句，只能指定候选里的某一句；
     自由文本一律忽略并退回默认那项。这条校验就是「白名单」三个字的具体含义 ——
     少了它，会话 id 里夹一句注入就能让「在呢」变成任意台词。 */
  function pickBubble(e, want) {
    if (!Array.isArray(e.bubbles) || !e.bubbles.length) return e.bubble;
    const w = String(want == null ? '' : want).trim();
    if (w && e.bubbles.indexOf(w) >= 0) { pickedVaried += 1; return w; }
    return e.bubble;
  }

  function markAssetFailed(gestureId) {
    if (typeof gestureId === 'string' && gestureId) failedAssets.add(gestureId);
  }
  function clearAssetFailure(gestureId) { failedAssets.delete(gestureId); }

  function map(event, ctx = {}) {
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    if (!Object.prototype.hasOwnProperty.call(MAP, event)) {
      return Object.freeze({ ok: false, code: DENY.UNKNOWN_EVENT, gesture: null, bubble: null });
    }
    if (c.allowed !== true) {
      return Object.freeze({ ok: false, code: DENY.NOT_ADMITTED, gesture: null, bubble: null });
    }
    const e = MAP[event];
    const assetOk = !failedAssets.has(e.gesture);
    mapped += 1;
    if (!assetOk) degraded += 1;
    /* 降级只换文本，姿态与画面槽位一并置空；不去找替代素材、不发出任何请求。 */
    return Object.freeze({
      ok: true, event,
      gesture: assetOk ? e.gesture : null,
      visual: assetOk ? VISUAL[event] : null,
      bubble: assetOk ? pickBubble(e, c.bubble) : e.fallback,
      tone: e.tone,
      degraded: !assetOk,
      /* 画面槽位不发声：伙伴态 TTS 静默是独立不变量，这里不打开任何声音通道。 */
      noSound: true,
      downloadAttempts,
    });
  }

  /* 状态 → 姿态/画面映射（B.2），与 map() 同纪律：白名单、fail-closed、降级只换文本。 */
  function mapState(state, ctx = {}) {
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    if (!Object.prototype.hasOwnProperty.call(STATE_MAP, state)) {
      return Object.freeze({ ok: false, code: DENY.UNKNOWN_EVENT, state: null, gesture: null, bubble: null });
    }
    if (c.allowed !== true) {
      return Object.freeze({ ok: false, code: DENY.NOT_ADMITTED, state: null, gesture: null, bubble: null });
    }
    const e = STATE_MAP[state];
    const assetOk = !failedAssets.has(e.gesture);
    mapped += 1;
    if (!assetOk) degraded += 1;
    return Object.freeze({
      ok: true, state,
      gesture: assetOk ? e.gesture : null,
      visual: assetOk ? e.visual : null,
      bubble: assetOk ? e.bubble : e.fallback,
      tone: e.tone,
      degraded: !assetOk,
      noSound: true,
      downloadAttempts,
    });
  }

  function stats() {
    return Object.freeze({
      mapped, degraded, downloadAttempts, pickedVaried,
      failedAssets: [...failedAssets].sort(),
      eventIds: [...EVENT_IDS],
      stateIds: [...STATE_IDS],
      visualIds: [...VISUAL_IDS], noSound: true,
    });
  }

  return Object.freeze({ map, mapState, markAssetFailed, clearAssetFailure, stats });
}

export default { createExpressionMap, EVENT, EVENT_IDS, VISUAL_IDS, STATE, STATE_IDS, DENY };
