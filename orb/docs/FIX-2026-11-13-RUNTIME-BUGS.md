# 运行期三连修复 + 取词二次筛选收口（2026-11-13）

本次处理用户连续报修的三条运行期 bug，并补上「取词二次筛选」的回归测试。
`node tools/verify-all.mjs` 全量 **11/11 通过**，全部单元测试 **1800+ 项通过**。

---

## 一、完全授权，却谎称「没有得到授权」

**现象**：用户显式下放能力（granted 非空）后，伙伴在对话里仍说「我没有被授权」。

**根因**（`bridge.mjs` `groundingForChat`）：
1. 旧逻辑 `if (!ro || FROZEN) return "";` —— 已授权（`isReadOnly()` 为 false）时**提前返回空接地段**；
2. `companionMode.grantedList()` 虽然存在，但**从未注入**对话 system；
3. 静态 `CHAT_RULES` 又是「默认受限」口径（"这次对话通道只产出文字…"）。

于是模型只看到静态规则、看不到真实授权态，就无依据地宣称「未授权」。

**修复**：
- `groundingForChat` 实时读取 `companionMode.grantedList()`，拼一段 `[授权状态 · 内部]`：
  - 已授权：`用户已在本通道显式授权：<tokens>。这些是你可以执行的写动作；未列出的写动作仍需下放授权…`
  - 未授权：`本通道当前未获得任何写授权，你只做文字陪伴与解释…`
  - 仅在急停（FREEZE）时返回空，不再因为「已授权」而清空接地段。
- `companionPersona.mjs` 的 `CHAT_RULES` 改为按授权态判定：已列出的能力可直接执行；未列出的绝不擅自做、也绝不声称已完成。

**回归锁**：`test/companionGrantHonesty.test.mjs` 新增 2 条（接地段必须含 `grantedList()` 与「授权状态」段；CHAT_RULES 不再无条件说「只产出文字」）。

---

## 二、无流式输出（与「首字 ~700ms」承诺不符）

**现象**：伴侣态对话整段蹦出，没有逐字流式。

**根因**：自定义模型档（`callCustomChatStream`，`stream:true`）一直是真流式；但**内置模型档**走的是 `execFile` + `--output-format text` 一次性调用，只回一个 `done` 帧、没有任何 `delta`。用户没配自定义模型时，就完全没有流式。

**修复**（`bridge.mjs` `callBuiltinCompanionChat`）：
- 改用 `spawn` + `--output-format stream-json`（支持时加 `--include-partial-messages --verbose`），
  逐行解析，复用后台任务同一套 `applyStreamEvent` 状态机；
- 每个 delta 通过新增的 `opts.onDelta` 推给流式端点 → `emit({type:"delta"})`；
- 收尾 `commitStreamPreview` 兜底合并；自管超时 + 进程树杀（`killProcTree`），保留原 stderr 分类与回显净化。

**接线**：`/api/companion/chat/stream` 的内置档调用补 `onDelta: (d) => emit({type:"delta", text:d})`。

**回归锁**：`test/companionChatEcho.test.mjs` 新增 E-10（内置档必须 stream-json + applyStreamEvent + onDelta）、E-11（流式端点把内置档 delta 转 SSE delta 帧）。

---

## 三、主动开口只有第一句

**现象**：进入伴侣态后只说了开场那句，之后再不主动开口。

**根因（两处叠加）**：
1. **数值恒不过阈值**：`digitalLife` 默认情绪经 `proactivityValue()` 得 ≈0.381；5 分钟 tick 用写死的
   `interruption: 0.5`，代入 `score = value − 0.6 × interruption = 0.081`，恒低于阈值 `0.35` ——
   周期 tick 一句都出不来。
2. **表达映射缺模板**：`expressionMap` 只给 `session.greet` 等 6 个事件配了 bubble，`time.tick` /
   `time.period-change` 等**没有模板** → `chain.text` 恒 `null` → `proactivity` 的 `grantOk`（要求 text 非空）
   恒 false。

结果：只有开场 `session.greet`（value 0.9，有模板）能开口，正是「除了第一句」。

**修复**：
- `lifeProactivity.tick`：打断成本改为按「离开时长」派生（刚交互 0.55 → 久离 0.10），久离时把价值抬到
  可开口区间（`momentValue = min(0.85, v + 0.35·idle)`，5 分钟起算、15 分钟达满），深夜仍用 0.9 压住。
  → 久离日间会开口、刚交互不打扰、深夜不打扰。
- `expressionMap.mjs`：为 `time.tick / time.period-change / user.idle-long / affect.mood-shift / user.return`
  补最短中性种子文本（面板会带它让模型用自己的话说一句，非照念）；`VISUAL_IDS` 6 → 11。

**行为校验**（真实 M4 判定链，非测试替身）：久离日间 emit=true、刚交互 emit=false、深夜 emit=false。
**回归锁**：`test/lifeProactivity.test.mjs` 新增 1 条；`test/digitalLife.test.mjs` 新增模板白名单断言。

---

## 四、取词二次筛选（补测收口）

`desktop/pick.html` 早已支持「框选 → 整行点选 → 字符级微调」：确认台带 `#refine` textarea 预填勾选行文本，
用户在框内高亮选一段则只提取那段（`substring(selStart, selEnd)`），否则取整框；计数区分「已选 N 字 / 已编辑」。

**回归锁**：新增 `test/pickRefine.test.mjs`（5 条，含内联脚本 `vm.Script` 编译校验）。

---

## 验证

- 单测：1800+ 项通过（新增/更新 5 个测试文件的相关用例）。
- 全量闸门：`node tools/verify-all.mjs` → **11/11 通过**。
- 因新增 ambient 事件，`test/expressionVisual.test.mjs` 与 `tools/smoke-companion-mode.mjs` 的白名单计数由 6 同步为 11。

## 五、后续补充（2026-11-13 追加）

### 5.1 内置模型确认有流式
第一条已覆盖：`callBuiltinCompanionChat` 改为 `stream-json + applyStreamEvent + onDelta`，
伴侣对话（`/api/companion/chat/stream`）在**内置模型档**下也逐 token 推 `delta`，与自定义模型同体验。

### 5.2 助理模式是否有同样问题 → 否
助理模式的对话走 `runWorkbuddy` → `spawnOnceStream`（`--output-format stream-json` +
`--include-partial-messages`，能拿到就开 token 级），把增量经 `sink` 写进 job 的 `partial`，
面板 `/api/job` 轮询读到 `j.partial` 后用 `streamRender` 增量渲染。
自定义模型也是注册进 CLI 清单后走同一条 `spawnOnceStream`（传 `--model`），不是另起一次性调用。
`callCustomChat`（一次性、非流）只用于**人格生成 / 翻译**这类返回结构化结果的旁路，不是对话主链路。
→ 助理模式本来就有流式，没有本次那个「内置档整段蹦出」的 bug。

### 5.3 主动开口改为默认自动开启
- 面板新增 `autoEnableProactive()`：进入伙伴形态、或刚下放能力后，自动签发 GRANT + 切 `auto`。
- 用户手动关掉后记 `proactiveUserOff`，不再自动恢复。
- **安全边界不变**：桥侧仍 fail-closed —— 只读态改配置 403、未签发 GRANT 时 `auto` 一律拒绝
  （`tools/smoke-companion-mode.mjs` 真起桥锁定）。因此「默认自动开口」在**已下放任意能力（非只读）**
  时生效；纯只读不会自动开，需先下放任一能力。
- 回归锁：`test/companionChatEcho.test.mjs` E-9 更新为「默认自动开启 + 可手动关 + 后端仍 fail-closed」。

> 备注：仓库里没有「端口」相关设置项，桥默认监听 `127.0.0.1:19387`、启动即监听。
> 若你指的确实是桥接端口而非主动开口，请回复，我按端口方向另改。

## 已知边界

- 内置模型档的「首字时延」取决于 CLI 冷启动 + 首 token，不再有「整段蹦出」的退化；上游若不支持流式，仍是
  一次性返回（与自定义模型档的降级口径一致）。
- 主动开口已改为**默认自动开启**（见 5.3）：进伙伴形态 / 下放能力时自动签发 GRANT + auto；用户可一键关掉。
  桥侧 fail-closed 未放松（只读 403 / 无 GRANT 拒绝 auto）。
