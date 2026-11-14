/* 上下文税统计（PART A.1）。
 *
 * 每轮对话的提示词由六类构成拼成，各自都在吃 token：
 *   · skill    技能注入（DRAW_CAPABILITY 等能力清单）
 *   · status   状态标签（策略段 / 情感域标注 / 模拟量说明）
 *   · screen   屏幕观察（screenPercept.block，L0 文本或视觉兜底描述）
 *   · tool     工具 schema（伙伴态禁用工具时为 0）
 *   · memory   记忆资料（接地段记忆 + 人格专属记忆）
 *   · persona  人格规格（buildChatSystemPrompt 产出的人格段 + 对话规则）
 *
 * 这里只做「测量 + 暴露」，不决定怎么省。把「这次上下文税主要来自哪一类」
 * 变成可观测、可断言的事实，便于后续定位膨胀点。纯函数、零外部依赖、可单测。 */

export const CATEGORIES = Object.freeze(['skill', 'status', 'screen', 'tool', 'memory', 'persona']);

/* 估算 token：中文约 1 token/字、英文约 4 字/token。取保守下限（按字符 /4），
   仅用于「哪类占比最大」的相对判断，不当作精确计费。 */
export function estTokens(chars) {
  const n = Number(chars) || 0;
  return Math.max(0, Math.ceil(n / 4));
}

/* parts：{ skill, status, screen, tool, memory, persona } 各自是字符串（或空）。
   返回每类 chars/tokens、总计、以及占比最大的类别名。 */
export function measure(parts) {
  const p = parts && typeof parts === 'object' ? parts : {};
  const categories = {};
  let totalChars = 0;
  for (const k of CATEGORIES) {
    const s = typeof p[k] === 'string' ? p[k] : '';
    const chars = s.length;
    categories[k] = Object.freeze({ chars, tokens: estTokens(chars) });
    totalChars += chars;
  }
  const total = Object.freeze({ chars: totalChars, tokens: estTokens(totalChars) });
  let biggest = null;
  let max = -1;
  for (const k of CATEGORIES) {
    if (categories[k].chars > max) { max = categories[k].chars; biggest = k; }
  }
  return Object.freeze({ categories: Object.freeze(categories), total, biggest });
}

export default { CATEGORIES, estTokens, measure };
