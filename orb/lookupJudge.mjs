/* lookupJudge.mjs — 检索决策的「确定性判定器」（2026-11-20）。
 *
 * 背景：<<ORB_FETCH>> 模型自决通道把「要不要查、查什么」交给生成侧，门控质量好
 * 却依赖模型当时的思考状态 —— 同一句自我指涉，开思考时正确不查、关思考时误触发外发。
 * 把「判定」和「回答」塞进同一个生成请求，是这条不稳定性的根。
 *
 * 本模块把判定抽成**独立的一次小请求**：
 *   · 只输出一个 JSON 结论 {"need":bool,"query":"..."}，不生成正文；
 *   · 调用方显式关思考（forceNoThink），让输出稳定、与用户的思考偏好解耦；
 *   · 桥拿到 need=true 才查、才回填；need=false 直接正常回答，零外发。
 *
 * 三条硬纪律（与 agentLookup 同款）：
 *   ① 纯字符串处理 —— 不碰网络、不写盘、不调模型，零成本零副作用、可单测；
 *   ② 查询词带字符白名单与长度上限，禁换行 / 尖括号 / 控制字符，防标记逃逸与提示注入；
 *   ③ 判定结论只是内部信令，绝不能进用户看到的正文。
 *
 * 为什么不用词表硬编码：词表猜不到「我手里有没有资料」，也覆盖不了千变万化的说法。
 * 判定器是**结构化输出 + 关思考**，稳定且泛化， frontier 的 agentic routing 同构。
 */

const freeze = (v) => Object.freeze(v);

export const JUDGE_MAX_TOKENS = 80;
export const JUDGE_NEED_KEY = 'need';
export const JUDGE_QUERY_KEY = 'query';
export const JUDGE_KIND_KEY = 'kind';
export const MAX_JUDGE_QUERY = 96;

/* 意图类别（2026-11-21）：lookup=联网查事实，video=解析视频，none=不查。
   2026-11-30 新增 surf=多步网上冲浪（跨页导航 + 读正文 + 带来源总结）。
   need 仍是「要不要动用外部通道」的总闸，kind 只区分用哪条通道——
   旧调用方只看 need，新增字段对它们完全透明（向后兼容）。 */
export const KIND_LOOKUP = 'lookup';
export const KIND_VIDEO = 'video';
export const KIND_SURF = 'surf';
export const KIND_NONE = 'none';

/* 查询词只收「可搜索的短词组」：禁换行、尖括号、控制字符。与 agentLookup 同源纪律。 */
const BAD_QUERY = /[\n\r<>\x00-\x1f\x7f]/;
/* 视频链接比普通检索词长、且含 URL 标点；单独放宽字符集与长度，但同样禁换行 /
   尖括号 / 控制字符 / 反引号（防标记逃逸与提示注入）。只允许 http(s) 链接或短描述。 */
const BAD_VIDEO = /[\n\r<>`\x00-\x1f\x7f]/;
const MAX_VIDEO_QUERY = 512;

/**
 * 判定器专用 system。要点（均由 2026-11-20 实测校准，8/8 稳定）：
 *   · 明确「实时外部事实」的边界：会随时间变化、需要外部核对；
 *   · 自我指涉 / 情绪 / 常识 / 本地文件 / 记忆 —— 一律 need=false；
 *   · 拿不准 → need=false（Fail-closed：漏查好过误外发）；
 *   · 只输出 JSON，不给解释，避免正文混进解析。
 */
export const JUDGE_SYSTEM = [
  '你是工具使用判定器。只输出一个 JSON：{"need":true/false,"kind":"lookup|video|surf|none","query":"简短检索词或视频链接"}。',
  'need=true 表示需要使用工具，kind 决定用哪一个：',
  '- kind=lookup：问题询问「当前/实时/最近的外部事实」且答案可能随时间变化'
    + '（天气、股价、新闻、赛事、当前价格、可核对的当下日期与事件），一次检索就能答；query 填简短检索词。',
  '- kind=video：用户要求「看 / 总结 / 解析」某个视频，或给出视频链接、'
    + '说「这个视频讲了什么」「帮我看看刚才那个视频」；query 填视频链接（若有）或用户对视频的描述。',
  '- kind=surf：用户要「调研 / 深入查 / 冲浪 / 多找几个来源总结 / 把这个主题查清楚 / 上网搜集整理」，'
    + '需要跨多个网页、读正文、汇总来源才能答；query 填调研目标的短词组（不是整个问句）。',
  '- need=false、kind=none：关于你自身、能力、权限、用法的问题；'
    + '情绪、闲聊、常识、本地文件、记忆、对话里才有的事；拿不准也归这一类。',
  '- 一次能查到的实时事实用 lookup，不要动辄 surf；只有明确要深挖/汇总多来源才 surf。',
  '- need=false 时 query 原样带回用户问题即可，不要编造。',
  '只输出 JSON，不要任何解释、前缀或代码围栏。',
].join('\n');

/**
 * 从判定器输出里解析结论。容错：剥离代码围栏、取第一个 JSON 对象、宽松识别 need。
 * 解析失败 / 非法 query 一律返回 {need:false}（fail-closed，绝不因解析问题触发外发）。
 * kind 缺省为 lookup（旧模型 / 旧调用只看 need 时零影响）；非法 kind 归 none。
 * @param {string} text 判定器原文输出
 * @returns {{need:boolean, query:string, kind:string}}
 */
export function parseJudgeVerdict(text) {
  const deny = () => freeze({ need: false, query: '', kind: KIND_NONE });
  let s = String(text == null ? '' : text).trim();
  if (!s) return deny();
  /* 去掉模型可能套的 ```json ... ``` 围栏。 */
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  const m = s.match(/\{[\s\S]*?\}/);
  if (!m) return deny();
  let obj;
  try { obj = JSON.parse(m[0]); } catch { return deny(); }
  if (!obj || typeof obj !== 'object') return deny();
  /* need 只认严格 true 或字符串 "true"，其余一律 false。 */
  const rawNeed = obj[JUDGE_NEED_KEY];
  const need = rawNeed === true || (typeof rawNeed === 'string' && rawNeed.toLowerCase() === 'true');
  /* kind：只认 lookup / video / surf，缺省按 lookup，其余（含 none）归 none。 */
  const rawKind = obj[JUDGE_KIND_KEY];
  let kind = (typeof rawKind === 'string') ? rawKind.trim().toLowerCase() : '';
  if (!kind) kind = KIND_LOOKUP;
  else if (kind !== KIND_LOOKUP && kind !== KIND_VIDEO && kind !== KIND_SURF) kind = KIND_NONE;
  let q = String(obj[JUDGE_QUERY_KEY] == null ? '' : obj[JUDGE_QUERY_KEY]).trim();
  /* 视频链接走放宽的字符集与上限；其余照旧严管。 */
  if (kind === KIND_VIDEO) {
    if (BAD_VIDEO.test(q)) q = '';
    q = q.slice(0, MAX_VIDEO_QUERY);
  } else {
    if (BAD_QUERY.test(q)) q = '';
    q = q.slice(0, MAX_JUDGE_QUERY);
  }
  /* need=true 但查询词为空 = 非法结论，降级为不查，杜绝空词外发 / 空链接解析。 */
  if (need && !q) return deny();
  /* need=false 一律 kind=none，杜绝「不查却挂着 video 标记」误导下游。 */
  if (!need) kind = KIND_NONE;
  return freeze({ need, query: q, kind });
}

export default {
  JUDGE_MAX_TOKENS, JUDGE_NEED_KEY, JUDGE_QUERY_KEY, JUDGE_KIND_KEY, MAX_JUDGE_QUERY,
  KIND_LOOKUP, KIND_VIDEO, KIND_SURF, KIND_NONE,
  JUDGE_SYSTEM, parseJudgeVerdict,
};
