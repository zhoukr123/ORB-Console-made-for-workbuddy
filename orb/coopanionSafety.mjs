/* Coopanion 安全直觉（PART B.3）。
 *
 * 三条硬安全约定，纯逻辑、零外部依赖、可单测：
 *   ① 首次授权说明：第一次打开某类授权时，给用户一句「这一步到底授权了什么」。
 *   ② 碰鼠标即停：用户物理输入（鼠标移动 / 点击 / 按键）无条件让路 —— 映射到伙伴 FREEZE。
 *      这是「屏幕的主人是用户，不是 Agent」的硬边界（与 guiLock.yieldByUser 同源）。
 *   ③ 登录 / 付款硬拒清单：伙伴态绝不替用户做的事（登录、付款、转账、订阅、输凭证……）。
 *      不管用户怎么措辞，命中即硬拒。 */

/* ① 首次授权说明：scope → 一句话。具体 scope 优先，退化到通配（capability.*）。 */
export const GRANT_EXPLAIN = Object.freeze({
  'screen.observe':
    '开启后，我会读取你前台窗口的可见文本（UIA 结构化文本，不含截图与图像），'
      + '只在内容相关时自然融入回应，不会念清单、也不会声称一直盯着看。',
  'clipboard.observe':
    '开启后，我会读取剪贴板新增的纯文本，只在你说起时用到，不会外传、不会落盘。',
  'capability.*':
    '下放能力后，我可以在你授权范围内替你执行操作；随时可在授权管理里收回，收回即恢复只读。',
});

export function explainGrant(scope) {
  const s = typeof scope === 'string' ? scope : '';
  if (!s) return null;
  const direct = GRANT_EXPLAIN[s];
  if (direct) return Object.freeze({ scope: s, explain: direct });
  const wildcard = s.replace(/\.[^.]+$/, '.*');
  const w = GRANT_EXPLAIN[wildcard];
  if (w) return Object.freeze({ scope: s, explain: w });
  return null;
}

/* ② 用户物理输入 → 伙伴让路冻结。trigger 是「鼠标 / 键盘」这类物理输入，
 *    directive 统一映射到伙伴 FREEZE（与 guiLock 的 yieldByUser 同一个信号源）。 */
export const USER_INPUT_FREEZE = Object.freeze({
  trigger: 'user.physicalInput',
  directive: 'freeze',
  reason: 'user-took-control',
});

export function directiveOnUserInput() {
  return Object.freeze({ freeze: true, reason: USER_INPUT_FREEZE.reason });
}

/* ③ 登录 / 付款硬拒清单：伙伴态绝不替用户做的事。关键词命中即硬拒，
 *    与用户怎么措辞无关 —— 即便说「帮我点一下登录」也拒。 */
export const HARD_REJECT_KEYWORDS = Object.freeze([
  // 中文
  '登录', '登陆', '登入', '付款', '支付', '转账', '汇款', '订阅', '购买', '下单',
  '充值', '缴费', '结算', '结账', '输密码', '输入密码', '验证码', '扫码登录', '授权登录',
  // 英文
  'login', 'log in', 'log-in', 'sign in', 'signin', 'pay', 'payment', 'transfer',
  'checkout', 'subscribe', 'purchase', 'buy now', 'recharge', 'top up', 'otp',
  '2fa', 'two-factor', 'credit card', 'creditcard', 'password', 'credential',
]);

/* 判断一段文本是否请求了登录 / 付款类操作。命中返回 { hardRejected:true, category, reason }。 */
export function assess(text) {
  const t = typeof text === 'string' ? text.toLowerCase() : '';
  if (!t) return Object.freeze({ hardRejected: false, category: null, reason: null });
  for (const kw of HARD_REJECT_KEYWORDS) {
    if (t.includes(kw.toLowerCase())) {
      return Object.freeze({ hardRejected: true, category: kw, reason: 'login-or-payment' });
    }
  }
  return Object.freeze({ hardRejected: false, category: null, reason: null });
}

export default { GRANT_EXPLAIN, explainGrant, USER_INPUT_FREEZE, directiveOnUserInput, HARD_REJECT_KEYWORDS, assess };
