# ORB 控制台｜回复长度放开 + 认知层四件（G1–G4）落地

日期：2026-11-13
范围：`orb/` 桥侧 + `desktop/panel.html` 人格规格副本 + 测试与打包清单
验证：单测 1839/1839 · 伙伴真起桥冒烟 120/120 · `verify-all` 11/11 · `PACK_CLOSURE / PANEL / REG / WIRING_AUDIT` 全绿

---

## 一、回复长度：不再限字数，交给模型自己决定

### 改之前是什么样

| 位置 | 旧内容 | 后果 |
| --- | --- | --- |
| `companionPersona.mjs` 五种人格 `rules` | 「句长 10~16 字」「句长 12~24 字」… | 每句话被切成固定长度，需要讲清楚时也讲不了 |
| `genki.bans` | 「超过 30 字就要砍」 | 硬性截断指令 |
| `bridge.mjs` `PROACTIVE_TURN_TEXT` | 「现在轮到你主动开口，说一句话」 | 主动表达永远只有干巴巴一句 |
| `bridge.mjs` `maxTokens` | 对话 500 / 主动 160 / 待决策 280 | 长内容被硬截断 |
| `companionStrategy.mjs` | 「只说一句短的」「句长与句尾按人格语气规格」 | 低状态时被压成一句；引用了已不存在的句长规范 |

### 改之后

- **人格只决定语气、节奏与关注点，不决定说多少。**
  `rules` 改写成「句子自然铺开，不必刻意截短」「句子偏短促，内容需要时也可以连续多说几句」等**倾向性**描述，五种人格全部去掉数字区间。
- **CHAT_RULES 明写**：
  > 回复保持当前人格的语气与节奏，但**长度完全由你自己按内容决定：没有字数上限，也没有「必须一句」的限制**。该一句话说完就一句话；需要讲清楚、需要陪着把话说明白、需要把一件事拆成几步，就自然展开。不要为凑长度注水，也不要把本该说清的话砍成碎片。
- **主动开口**信号改成「说什么、说多少由你按此刻的分寸自己决定 —— 一句也行，几句也行」。
- **token 上限只作为防跑飞的硬闸**，三个具名常量：
  `COMPANION_CHAT_MAX_TOKENS = 1600`（原 500）· `COMPANION_PROACTIVE_MAX_TOKENS = 700`（原 160）· `COMPANION_PROACTIVE_DECISION_TOKENS = 400`（原 280）。
- **面板侧 `desktop/panel.html` 的同名副本同步改写**，并新增漂移锁（LN-6）：桥侧每条 `rules/bans` 原串必须能在面板里逐字找到，否则测试直接挂——这类双副本漂移过一次就会出现「面板预览的人格 ≠ 实际说话的人格」。

回归测试：`test/companionLengthFree.test.mjs`（LN-1 ~ LN-6）。

---

## 二、认知层四件（原差距表 G1–G4）

依据《ORB控制台-V2落地后剩余差距与前沿方案评估.md》§4.4 的结论：**不扩记忆层数、不换模型、不放开执行权限**，补的是「认知框架」。

### G1 叙事自我 —— `narrativeSelf.mjs`

**差距**：`soul` 是静态人格卡，人格靠枚举 id，不靠经历塑造。它不知道自己经历过什么。

**做法**：
- 每章只有 `{seq, at, persona, kind, outcome, ref, prev, digest}`，`kind` 是 9 项白名单，`ref` 只允许受限标识字符，**任何自由文本入库即弃并计数**；
- append-only + sha256 链，`verify()` 能逐条抓出被改 / 被删；不导出任何删除 / 改写接口；
- **跨重启连续性的来源不是桥写盘**（伙伴态只读这条不破例），而是从持久记忆库派生基线：`lesson` 行 = 被纠正次数、`life-trace:*` = 真实发生过的会话量级；
- 接地段全部由「计数 + 固定句式」拼出，句式在源码里可审计，且结尾明写「这不是回忆，不要补细节」。

事件来源：进伙伴态 / 对话轮次 / 主动开口被领受或被忽略（10 分钟窗口结算）/ 授权变化 / 教训写入 / 长测对错。

### G2 用户模型 —— `userModelView.mjs`

**差距**：有作用域矩阵和偏好层，但没有持续推断「他在忙什么、他怎么被对待才舒服、他纠正过什么」。

**做法**：
- 输入只有 `memoryView.currentRows()` 一份行，输出只引用行里的 `title`（用户自己写下的东西）；
- 作息只从时间戳分布推，样本 < 8 或占比 < 40% 就返回 `null`；
- 沟通口径只认用户在记忆里写下的措辞关键词，**信号冲突时返回 `unknown`（不站边）**；
- 每段结尾强制写否证路径：「这是推断，不是事实。他当场说的算；和他说的不一致时，以他为准并当场修正」；
- **禁区清单 `FORBIDDEN` 可审计**：情绪障碍、身体健康、年龄/性别/职业/地域、政治宗教、财务、亲密关系——能推断也不写。

### G3 后果预测 —— `consequenceModel.mjs`

**差距**：M4 的 `value / interruption` 一直是一对**手调数字**，从不回答「他会接话吗」「刚说过再说代价多大」「不说的损失是什么」。

**做法**（纯算术，可手算复现）：
```
accept       = 先验接受率 ×历史实测（样本≥3 才混，且只占四成）
cost         = 时段 / 用户状态 / 8 分钟内刚说过话的叠加惩罚
expectedGain = gain × accept
regretSpeak  = expectedGain − cost × (1 − accept)
regretSilent = − lossSilent
value        = clamp01(expectedGain + 0.40 × 沉默压力 × (1 + 0.3×动机偏差))
interruption = cost
```
- 沉默压力从**上次开口**（不是上次交互）算起，20 分钟封顶 —— 陪伴本来就需要偶尔打扰，但不能变成刷屏；
- `decision-required` 直通，`lossSilent = 0.70`（不说的损失显著高于闲聊）；
- 专注 / 免打扰 / 深夜 `cost = 1`，恒 hold；
- **M4 仍是唯一裁判**：本模块只产出两个输入与一份期望值账，不 emit、不放行。

接线：`lifeProactivity` 新增 `predict` 选项，`tick()` 优先用预测值，预测层抛错就退回原兜底公式（不会因为预测坏了就不开口）。

### G4 内在动机 —— `intrinsicMotives.mjs`

**差距**：主动表达 = 事件源驱动 + 白名单模板，没有「想要什么」。

**做法**：
- PSI 三需求 `autonomy / competence / relatedness` + 两条驱力 `curiosity / mastery`；
- **守恒漂移**：每小时按真实流逝时长（上限 12h）向缺口方向涨一点点，被满足才落回 —— 这是「它自己在过日子」的来源，不用外部事件去推它；
- 目标只是 5 个白名单 id（`check-in` / `ask-about-project` / `consolidate-lesson` / `explore-new-fact` / `rest`），每个都有固定中文理由，不生成话术；
- 输出 `bias ∈ ±0.6` 喂给 G3，**只能加工资不能改判**；
- 硬边界写死在返回值里：`grantsCapability: false`、`simulated: true`、`generatedText: false`。

### 度量（G9）

`lifeMetrics.mjs` 的 PIS / LTRR / AGENCY 已存在，本次只是把新输入接上：主动开口的接受率现在有真实分母（TAKEN / MISSED），长测结果进动机与自传。

---

## 三、接线与预算

- 接地段顺序改为：**策略 → 授权态 → 人格记忆 → 自传索引(260) → 用户模型(240) → 记忆资料 → 屏幕观察**。授权态保持第二位——`withGrounding` 是**从尾部截断**，授权段排在后面就会被长接地切掉，模型又开始谎称未授权。
- `GROUNDING_MAX` 2400 → **3000**：新增两段若不放宽，会把尾部的屏幕观察整段挤掉，而那是当下最具体的素材。
- 新端点（全为只读 GET，只回计数与结论码，**不回任何用户文本**）：
  `GET /api/companion/life/self` · `/user-model` · `/motives` · `/forecast?event=…`
  并全部并入 `GET /api/companion/life` 总览快照（`self` / `userModel` / `consequence` / `motives`）。
- `pack.cjs` `BRIDGE_LOCAL` 登记四个新模块（漏登记 = 便携版桥启动即 `ERR_MODULE_NOT_FOUND`，开发态永远看不出来）。

---

## 四、过程中修掉的一个真 bug

长测结果记账最初被插进 `ltrr` POST 的 `if/else if` 链**与末尾 `else` 之间**，把兜底 `else` 截走 —— 表现是 `register` 的返回值被覆盖成「action 只能是 register / drop / check」。

单测全绿、`node --check` 也过，只有真起桥的 `smoke-companion-mode` 抓到了（`pass=119 fail=1`）。已修正结构并加结构回归 `WR-5`：兜底 `else` 必须紧跟自己那条链，中间不许插整段逻辑。

---

## 五、诚实边界

- G3 不是学出来的世界模型：`learned: false` / `trained: false`，先验表写死在源码里，任何人都能拿公式手算复现。它预测的是「说与不说的相对收益」，**不预测用户情绪，也不预测后果内容**。
- G1 的持久性只到「记忆库还在」为止：桥退出后本会话内存账消失，跨重启只剩基线计数，不是完整自传。
- G2 的推断会错，且允许错——所以每段都带否证路径；样本少时它直接不写这一段，而不是给一个勉强凑出来的他。
- G4 的目标不会变成任务：它没有派工单、没有读屏幕、没有执行工具的能力，`grantsCapability` 恒 `false`。
- 反应速度仍然要真机看日志：`[cmp-stream] 首字 Xms`（含冷启动与 prefill）与 `[cmp] prefill sys=… prompt=… history=… 句`。**700ms 那个说法是错的预期**，本文不含任何未测过的时延承诺。
