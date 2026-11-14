# 会话内情绪 · 遗忘曲线 · 共情 · 疲劳 · 修复 · 收益分配（2026-11-13）

本文记录按用户这一轮口径落地的六块，以及两条被**推翻的旧约束**。
口径来源：用户 2026-11-13 明确设定；技术做法参考本轮检索到的 2026 前沿（见 §8）。

---

## 0. 一句话

情绪不再做跨会话全局持久化，改成**只活在一条会话里**；记忆开始**按艾宾浩斯曲线遗忘**；
用户说的话会被确定性判成心情并**并进同一个策略判定**（心境 × 人格 × 会话背景）；
精力项开始判**生理疲劳**并按时段提示休息；**冲突与修复**补齐；主动开口与召回的
**收益分配**有了可核对的账；摄像头成为**独立授权项**；伙伴态**TTS 可开**。

---

## 1. 会话内情绪持久化（新 `affectSessions.mjs`）

**口径**：情绪不做跨会话全局持久化，它只活在「这条会话」里 —— 会话存在即情绪存在；
关闭控制台后再打开**同一条会话**，情绪按经过时间衰减回放，不是从零开始。

- 存储：`memory/companion-affect-sessions.json`（可用 `ORB_AFFECT_SESSIONS` 覆盖），
  单文件按会话 id 索引，最多 100 条，按最久未用淘汰；每条只带 journal 尾部 40 条。
- 存什么：九维 / 快变量数值 + 事件链尾部（事件 id + 时间戳 + 摘要）+ 用户五档覆写。
- 不存什么：聊天原文、PII、画面内容。`exportState()` 里 `storedText:false`。
- 切换：`useAffectSession(sessionId)` —— 先把当前会话落盘，再把目标会话装回来（衰减到 now）。
- 会话 id 走白名单 `[A-Za-z0-9_.:-]{1,64}`，非法一律拒；单文件存储，不存在路径拼接。
- 面板侧：`companionMode.js` 的 `currentSessionId()` 取 `ctxHistId`，随聊天请求发 `sessionId`。
- **伙伴「一直在」**：形态本身存在 `localStorage['orb.companionMode']`，重开控制台仍是伙伴态；
  情绪按会话恢复；两者合起来就是「会话不关 / 重开同一条会话，它还在」。

新增端点：`GET /api/companion/life/session`（只读；`scope:"per-session", crossSession:false`）。

## 2. 记忆遗忘曲线（新 `memoryDecay.mjs` + `recallIndex` 改造）

- 保持率 `R = e^(-t/S)`；召回即强化 `S ← S·(1 + 0.5·ln(1+r))`。
- 长跨度（≥30 天档位）改用幂律 `R = (1 + t/h)^(-β)`，避免指数「悬崖式」掉光。
- 分档：`immutable`（身份 / 承诺 / 偏好，永不衰减）/ `long` / `semantic` / `episodic` /
  `working` / `session`，各带初始稳定度、β、重要性、淘汰阈值。
- 淘汰只给判断（`evictable()`），**不删任何东西** —— 存储语义归各层自己（tombstone / append-only）。
- 接入点：`recallIndex.fuse()` 的时间那一半换成保持率，公式 `norm = base × (0.55 + 0.45R)`；
  0.55 是下限，保证「相关度不能被新旧翻盘」。被选中的条目 `hits++`，下次更慢掉出去。
- 对外：`summary().decay = { curve:'ebbinghaus+power', reinforced, modelCalls:0 }`。

## 3. 用户心情 → 共情（新 `userMood.mjs`）

- 确定性判定：词表（难受 / 累 / 生气 / 开心）+ 强化词 + 否定窗口（「不开心」不算开心）
  + 标点强度；输出 `label / intensity / needsSupport / cues / digest`。
- **不存原话**：`cues` 只放规则序号（`d#3`），`digest` 是 FNV-1a 16 位（模块同构，
  不依赖 node:crypto）。`storedText:false / modelCalls:0 / diagnosis:false`。
- 事件只有三条白名单：`user.distress` / `user.tired` / `user.bright`，强度 < 0.35 不派发。
- **三者共同决定**：`chooseStrategy()` 新增 `userMood` 入参，与「我的心境」「人格」「会话背景」
  一起做同一个判定；用户难受会压过「屏幕有新鲜细节」，但压不过深夜。
  策略段里 `用户此刻` 那行是并进同一段文本的，**没有独立的「用户心情」旁路段**（有单测锁）。

## 4. 生理疲劳 + 休息提示（新 `fatigue.mjs`）

- `level = 0.45×(1-energy) + 0.45×连续在场占比 + 0.10×深夜`；深夜连续基线从 3h 降到 1.5h。
- 久离 ≥20 分钟按比例折算「已休息」，否则第二天一开机会被判成「连轴转 10 小时」。
- 档位：`fresh / ok / tiring / tired / exhausted`；到 `tired` 才建议休息。
- 提示走**既有主动开口领取通道**（`drain` 里把休息提醒与主动开口合并返回），不新增定时器；
  90 分钟冷却，只在伙伴形态。
- 疲劳回写很小：仅在档位跃迁时派发一次 `self.fatigue`（energy −0.03 / steadiness −0.02）。
- 只读端点：`GET /api/companion/life/fatigue`。

## 5. 冲突与修复（新 `repairLoop.mjs`）

依据本轮查到的实证，不是凭感觉：

| 实证 | 落地 |
| --- | --- |
| 道歉在**工具性失败**上有效，在**象征性失败**上反噬 | `classify()` 分四类；只有 `instrumental` 带 `apology:true`，`symbolic` 走 `RECALIBRATE` |
| **沉默是最差解** | `mustRespond:true` 恒定；`REVOCATION/SILENCE` 也必须有回应 |
| 感知公正是信任最强预测因子 | `receipt` 四要素：哪里错了 / 已改什么 / 下一步 / 怎么验证；缺项写「还没确认」，`fabricated:false` |
| 信任靠连续干净轮次恢复 | `cleanTurnsNeeded = severity`；`setback()` 清零；修复期内 `proactivityScale 0.5` / `trustGainScale 0.4` |
| 反谄媚 | `allowDisagree:true`；`avoid` 明确禁「连续道歉」「替对方下结论」 |

- 桥内触发：只有明确信号（`不是这个意思 / 你没懂 / 答非所问 / 搞错 / 越界 / 没让你`）才开单，不猜。
- 端点：`GET /api/companion/life/repair` 可读；`POST` 仅在助理态（伙伴态 403，不许自证清白）。

## 6. 收益分配（新 `creditLedger.mjs`）

- 每次出手开一张**要约**：通道（主动开口 / 回答 / 休息提醒 / 修复 / 观察）+ 这次用到的接地条目 id。
- 用户回话 → 结算 `engaged`；明确采纳 → `adopted`；超时无动静 → `ignored`（**负收益**，不是 0）；
  被否定 → `rejected`。
- 信用按**边际贡献等分**给条目：条目越多单条分得越少（Shapley 的退化近似），
  防止「最后一句独吞功劳」。延迟越短系数越高（20s 满、5min 归零）。
- 有界：条目 400、账本 500 行、要约 5 分钟自动 sweep。只记 id 与数值，不记原话。
- 只读端点：`GET /api/companion/life/credit`。

## 7. 摄像头授权 + TTS 可开

- 新增授权项 `sink:camera.observe`（伙伴控制面「摄像头看一眼」，danger: high）。
  面板侧 `getUserMedia` → canvas 缩到 480×360 → `askVlm` 描述 → 只把**一句描述**交给桥；
  **桥永不接收像素**（`storedPixels:false`），内存环形 8 条，5 分钟内才进接地段。
  端点 `POST /api/companion/life/camera`：无授权 403（`camera-not-authorized`），冻结态 409。
- TTS：`ttsCompanionMuted()` 改为「伙伴态默认静默 + 用户开关 `orb.companionSpeak`」。
  面板新增「出声」开关（默认关）；打开后伙伴形态真出声，关掉立刻 `ttsStop()`。
  **静默不再是硬不变量，而是默认关闭的用户选择。**

## 8. 两条被推翻的旧约束（重要）

1. **「伙伴态能力面永不签发」→ 已作废。**
   上一轮已替换为「风险可控下允许操作电脑」：`sink:desktop.control` + `op:desktop.enable`
   + `op:desktop.execute` 逐项授权、七层风控、一次性审批票、登录 / 付款硬拒。
   本轮再补摄像头这一项独立授权。文档与注释里凡写「永不签发」的表述都以此为准。
2. **「内容不进情绪」→ 已作废（只对画面内容保留）。**
   文字内容经 `affectAppraisal` + `userMood` 确定性映射进白名单事件；
   仍不进情绪的是**画面内容判断**（只吃「变没变 / 静止多久」），理由是防止把画面推测说成感受。

## 9. 参考（本轮检索）

- 遗忘曲线工程化：R=e^(-t/S)、召回强化、分档 TTL、幂律替代指数（2026-07 生产实践与评测文）
- 信任修复实证：AI 道歉的边界（工具性 vs 象征性）、感知公正、沉默最差、连续干净轮次恢复
- 收益分配：长程 agent 的 credit assignment（粒度：token/step/turn/多智能体；反事实边际贡献）
- 桌面陪伴参考：AstrBot 桌面助手（屏幕感知 + 主动对话 + 语音播放 + 托盘常驻 + 插件扩展）

## 10. 验收

| 项 | 结果 |
| --- | --- |
| 新增回归 `test/companionLife.test.mjs` | 22 / 22 |
| 全量单测 | 1882 / 1882 |
| 伙伴态真起桥冒烟 | pass=160 fail=0（新增 10 条断言） |
| 注册表 | 153 个模块（新增 6 个） |

---

# 续：屏幕解析优先 + 选择性说话 + 前沿五件（同日第二轮）

用户定调（原话）：「**始终是优先完成屏幕解析，根据具体情境来进行回答，主动发声。**」
上一版把「看屏幕」做成了「提问前临时补一次」，方向错了 —— 这一轮改成
**解析常备、说话选择性**：屏幕解析是优先级最高的常驻工作；要不要说、说什么，是策略层后面的事。

## 11. 屏幕感知：与前沿 Agent 桌宠同一套方案（新 `screenCadence.mjs`）

参考的视频插件「三件套」路线（BV1saWJ6xEYP）：**画面帧 + 字幕/ASR + 画面 OCR 三路各自按内容哈希缓存**；
其中 inspect 路线 **0 次额外模型调用**（把证据交给当前这轮模型），只有 run 路线才独立调模型。
屏幕这一侧照抄这个骨架：

| 前沿做法 | 落地 |
| --- | --- |
| 事件驱动采帧（不是固定轮询） | `powerMonitor.getSystemIdleTime()` 突然归零 = 用户刚动过 → 提频；鼠标钩子只覆盖鼠标，键盘靠 idle 兜 |
| per-app 感知哈希缓存 | 160 格缩略图 sha 前 16 位作 `digest`；应用分档 `chat 20s / browser 45s / editor·ide 90s / media 180s / shell 120s / other 60s` |
| 三层阶梯 | `UIA 无障碍树（~40ms）→ 本地 OCR（~200ms）→ VLM（最贵）`；视频类 / 自绘界面直接 `ocr` 起手 |
| 人在不在场 | `away` → 不看内容；`!rec` → `first-see`；`sameApp && !ttlOk` → `cache-hit`；再到 `changed` / `ttlOk` |

新增端点：`POST /api/companion/life/observe/plan`（只回判定，不收像素、不收描述，未授权 403）。
面板侧 `companionMode.js` 的采集循环整块重写为 `probeIdle / probeApp / askPlan / tryUia / tryOcr /
visionFallback / postNote / describeFrame`，`postNote()` **一次解析两处落地**：
描述环形（给主动开口用）+ 证据缓存（给回话用）。

## 12. 屏幕证据层：解析常备，说话选择性（新 `screenEvidence.mjs`）

`digest → { uiaText, ocrText, vlmText, at }` 按内容哈希缓存；新鲜度 `hot 3s / warm 20s / stale 90s / gone`。
回话那一刻调 `resolveForChat()`，回答三件事：**手上有哪一路、有多旧、还缺什么**。

选择性闸门 `gate()`（这是用户那条更正的核心）：

- 用户这句话明确指向屏幕（「你看到什么 / 我这个报错 / 这个页面」）→ 用，且可能 `wantVision`；
- 策略层选出 `witness`（要见证具体）→ 用，不要视觉；
- 主动开口 → **只在手上有新鲜观察时**才用，否则闭嘴；
- 其余一律不注入 —— 既省 token，也避免「我一直在看你屏幕」的监视感。

注入位置在接地段末尾（`evBlock`），并在没有证据时明写「这一轮需要画面内容，但当前读不到这一屏，不要编造」。
主动开口只带 hot / warm 证据（`proactiveEvidence()`），旧的证据宁可不说。
面板发送前 `Promise.race([warmEvidence(t, urgent), cap])`，紧急 620ms / 常规 320ms —— **解析永远先做完**，
等不到就用手上的并注明是几秒前。

新增端点：`POST|GET /api/companion/life/observe/evidence`（未授权 403；GET 只回就绪度，`textReturned:false`）。
关屏时三处缓存一起清（`screenPercept` / `screenCadence` / `screenEvidence`）——关了就是**忘掉**，不是暂停。

## 13. 内感受（新 `interoception.mjs`）

四条信号 `tension / eyeStrain / heaviness / lightness` → 五档 `light / settled / tense / heavy / worn`。
读出来的是**判断语境**，不是体检报告：偏置 `patience / curiosity / playfulness / proactivity`
（`proactivityScale` 0.75~1.10）。并进策略同一段（`bodyLine`），不另开「身体感受」旁路段；
输出 `mutatesAffect:false / storesText:false`，改不了情绪本体。端点 `GET /api/companion/life/body`。

## 14. 前沿四件：时间感 / 心境一致性 / 情绪调节 / 走神 / 巩固

- **时间感**（`temporalGap.mjs`）：八段一天中的位置 + 八档间隔 + **还记住上一次间隔**（比值 ≥1.8 / ≤0.55 才下判断）。
  输出明写三条禁令：不演「我等了你很久」、不拿间隔评判、不凭间隔推断他经历了什么。超过 6 小时才提示「时间性事实该重新核实」。
- **心境一致性检索**（`moodCongruence.mjs`）：记忆的情绪价走 `userMood` 已有词表（认不出就 0，不硬判）；
  偏置极窄 `+14% / −12%`，永远压不过相关度；强度 ≥0.6 **必须去偏**（换掉一条同向、掺一条反向）。
- **情绪自主调节**（`emotionRegulation.mjs`）：Gross 四族 + 强度/可控性 —— 强的先改情境、不可控的先挪注意、
  反刍先断循环、正面的事去回味；一轮里调节 3 次后 `depleted`，只陪着。`mutatesAffect:false`。
- **走神 / DMN**（`mindWander.mjs`）：空闲 12min 起、最小间隔 40min、日上限 6 次、换引擎防绕死、继承上次线索；
  产出是**内部念头不是通知**（`isNotification:false`）。
- **睡眠巩固**（`consolidationGate.mjs`）：时间门 24h / 材料门 5 条 / 节流门 10min / 锁门 + 用户刚说完话 60s 内不跑；
  挂在既有 5 分钟 `hookTick` 上，**不新增定时器**。日志只报次数与原因，`readsContent:false`。

顺便修掉一个真 bug：`userMood` 的否定窗口把「特别」里的「别」当成否定词，
「今天特别开心」会被判成 `neutral`。加了 `NEG_FALSE` 假否定表（特别 / 别人 / 分别 / 类别…）。

## 15. 验收（第二轮）

| 项 | 结果 |
| --- | --- |
| 新增回归 `test/lifeFrontier.test.mjs` | 13 / 13 |
| 新增回归 `test/screenCadence.test.mjs` / `test/screenEvidence.test.mjs` | 7 / 7 · 7 / 7 |
| 全量单测 | 1917 / 1917 |
| `verify-all` | 11 / 11 `VERIFY_ALL OK` |
| 伙伴态真起桥冒烟 | pass=175 fail=0（本轮新增 9 条断言：感知节奏未授权 / 证据未授权 / 证据入缓存 / 提问即就绪 / 不指向屏幕不点名视觉 / 关屏后不再收且缓存清零 / 调节 / 走神 / 巩固） |
| 注册表 | 161 个模块 |

**不做**：Live2D / VRM（用户明确排除）。

---

# 续二：打断恢复（同日第四轮）

用户要求：「看打断恢复怎么做，从网上搜索前沿方案去解决。」
这是 22 维扫描里最后一条 P1 遗留（`user.interruption` 白名单有、派发点没有，「刚才说到哪」没有状态）。

## 16. 打断恢复（新 `interruptRecovery.mjs`）

### 16.1 前沿检索到的四条硬结论

| 来源 | 结论 | 对 ORB 的含义 |
| --- | --- | --- |
| 生产实践共识（2026 多篇） | **停嘴不是难点，state repair 才是**。经典坑：模型生成 120 词、TTS 念到 20 词被打断，历史里却存了完整 120 词 → 下一轮模型以为用户全听到了，于是说「正如我刚才说的」，或跳过用户根本没听到的步骤 | 必须记录**实际送达边界**，并把 assistant 那条历史截断到那里 + 标 `interrupted` |
| ContinuityBench（Gulati, CTB@ICML 2026）「Context Paradox」 | 被打断后恢复，给**完整历史反而更差**：h1 结构化摘要 30.6% > 全历史 27.8% > 无上下文 25.6%。原因是全历史把「误导框」和「脆的中间态」一起搬回来，agent 会去自圆其说 | 恢复上下文用 **h1 摘要**（意图 + 送达边界 + 待办），不搬正文、不搬历史 |
| IHBench（2026）与生产分型 | **backchannel（「嗯嗯」「继续」）不是打断**。把它当打断，会让 agent 在用户正鼓励它说的时候停下 —— 这比反应慢更破坏结构 | 先判附和，再判其它五类；只有五类算打断 |
| 语音 agent 工程指南 | 「Never replay an assistant audio fragment automatically unless you know whether it was heard」 | **不自动重说**：用户不问就跟着新话题走；问了才从断点继续 |
| 同上 | 同一处反复被打断 = 不是打断问题，是太啰嗦 | 连着两轮被打断 → 下次减半、先给结论 |

### 16.2 模块设计（纯逻辑，零模型、零 IO、不存正文）

- `classify(text)` → `backchannel / takeover / impatient / correction / topic-switch / pushback / unclear`。
  **先判附和**（且要求短句、不含让位信号 —— 「嗯，但是……」不算附和），再按让位优先级：
  takeover → impatient → pushback → correction → topic-switch。
  词表没命中但有实质内容 → `takeover`（`why:'took-floor'`）——
  **大多数打断根本不喊「停」，而是直接问下一件事**，这一条是分型能不能用的关键。
- `begin({ intent, chars })` → 登记一轮「可能正在被听」的回复。只存**意图标签 + 字符数**，不存正文。
- `seen({ delivered, estimated, done })` → 面板上报送达边界。首报覆盖桥的假定值；之后单调不减；
  精确值（系统语音 `boundary`）不被估算值覆盖。
- `noteUserTurn({ text, speaking })` → 是不是打断。三道门：
  ① 面板说 `speaking:false`（声音已经停了）→ 不是；
  ② 5 分钟窗口外 → 不是；
  ③ 30 秒自动完结（普通回复早该念完）→ 不是。
- `handoff()` → h1 摘要（**给接地段用**），单段约 100 字：
  只听到 N / M 字（约 X%）+「不要假设他听到了后面」+「不要说『正如我刚才说的』」+「不要自动重说」。
  不知道比例时明写「他说不清听到多少」，**不编百分比**。
- `resumeHint({ text })` → `continue`（问了，从断点）/ `restart-short`（嫌啰嗦，减半重来）/ `keep`（不问，跟着新话题走）/ `none`。
  四种情况 `autoReplay` 恒为 `false`。
- 连续打断计数 `streak`：中间有一轮平静说完就清零；`>= 2` 时摘要里加一句「下次减半」。

### 16.3 桥接线

- `interrupts.noteUserTurn()` 在**两条对话出口**（`/api/companion/chat` 与 `.../chat/stream`）各判一次；
  流式那条必须在 `groundingForChat()` **之前**判 —— 否则这一轮的接地段还不知道「他没听到后面」。
- 只补派**结构性**打断：文本里已带「停一下 / 别说了」的交给 `affectAppraisal` 派发，不重复计；
  `took-floor` 这一类由这里补上（否则情绪层永远看不到「他打断过我」）。
- 接地段新增 `intBlock`（`[打断 · 事实] …`），排在屏幕证据之后、屏幕观察之前。
- 两条出口都在结束时 `begin()`，响应里带 `interrupt:{ turnId, chars, autoReplay:false }` 与 `afterInterrupt`。
- 新端点 `GET|POST /api/companion/life/interrupt`：GET 看边界与恢复建议；POST 只收 `seen / done / reset`
  三个动作与**数字**，正文一概不读（冒烟里用 `ZZ_INTERRUPT_TEXT` 注入验过）。

### 16.4 面板侧（唯一知道音频进度的一方）

- 新增 `window.ttsBusy()`：`ttsPlaying || ttsQueue.length`。
- `companionMode.js` 发对话时带 `payload.speaking = ttsBusy()` —— 桥据此区分
  「在它说话时插话」和「等它说完再问」。
- 桥不猜：默认按「假定全部送达」起手，宁可**漏判**一次打断，也不凭空告诉模型「用户没听到」。

### 16.5 验收

| 项 | 结果 |
| --- | --- |
| 新增回归 `test/interruptRecovery.test.mjs` | 8 / 8（IR-1..IR-8：分型 / 边界 / 状态修复 / 恢复动作 / 窗口 / 过期 / 面板信号 / 桥接线） |
| 全量单测 | **1925 / 1925** |
| `verify-all` | **11 / 11 `VERIFY_ALL OK`** |
| 伙伴态真起桥冒烟 | **pass=185 fail=0**（新增 10 条：状态可读 / 槽位 / 结构性打断 / h1 摘要三条禁令 / 问了才接 / 只收数字 / 附和不算 / 播完收尾 / 动作白名单 / 流式槽位） |
| 注册表 | 162 个模块 |

### 16.6 诚实边界

- 面板只上报「声音还在不在」，**不上报精确字数**：系统语音的 `charIndex` 是**句内偏移**，
  与整段回复字数不可比，硬报会把比例算歪。所以比例恒为「说不清」，除非将来面板按句累计再折算。
- 不自动重说是刻意的：宁可少说一句，也不要在用户已经换话题时把旧话再念一遍。
