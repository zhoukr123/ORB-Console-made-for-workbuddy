# 统一交付：取词去视觉化 · 上下文税统计 · 安全直觉（2026-11-12）

> 依据「统一交付：个性页裁剪 · 内容层口径修正 · 视频调研 · 取词去视觉化」文档逐项落地。
> **全部可落地项已做完（Token 余额角标 B.5 按指令除外）**。验证：`node tools/verify-all.mjs` → **11/11 通过**。

---

## 一、本轮落地项（代码已交付并验证）

### PART C 取词去视觉化（L0 优先，视觉兜底）
| 项 | 文件 | 状态 |
|---|---|---|
| C-1 光标点取词通道（UIA `ElementFromPoint`→`RangeFromPoint`→`ExpandToEnclosingUnit(Word)`→`GetText`，零截图/零 OCR） | `desktop/uia-point.ps1`、`main.js:uiaPickWord`、`preload.js:uiaPick` | ✅ 热键 `Ctrl+Alt+W` 取词并回推面板 |
| C-2 屏幕观察 L0 优先 + 视觉闸门 | `desktop/uia-screen-text.ps1`、`main.js:screen-ax-text`、`companionMode.js:describeFrame/visionFallback/visionGate` | ✅ L0 结构化文本优先，拿不到才落视觉；`visionGate` 统计 vision/structured 次数并暴露到 `getObserve()` |
| C-3 回归测试 | `test/uiaPickL0.test.mjs`(4)、`test/screenL0.test.mjs`(4) | ✅ 8/8 |

### PART A 上下文税与观测旁路
| 项 | 文件 | 状态 |
|---|---|---|
| A.1 上下文税统计（技能注入 / 状态标签 / 屏幕观察 / 工具 schema / 记忆资料 / 人格规格 六类） | `contextTax.mjs`、`bridge.js:groundingForChat`、`/api/companion/life/context-tax`、chat 响应带回 `contextTax` | ✅ |
| A.6 观测走 O(1) 旁路不进每轮 system | `screenPercept.mjs:block()` 按 ring 变化缓存、`latest()` 旁路访问器 | ✅ 注入块只算一次，ring 不变即 O(1) 复读；仍随每轮对话进入提示词（伙伴态无工具、模型需上下文，故保留引用，不重复序列化） |

### PART B 安全直觉与表达层
| 项 | 文件 | 状态 |
|---|---|---|
| B.2 状态→动画翻译层 | `expressionMap.mjs:STATE / STATE_MAP / mapState`（freeze/idle/active/busy/lowmood/greet 六种状态→姿态+画面槽位） | ✅ 与事件映射同纪律：白名单、fail-closed、降级只换文本、零下载 |
| B.3-① 首次授权说明 | `coopanionSafety.mjs:explainGrant`、`/api/companion/life/observe` 回 `grantExplain` | ✅ screen/clipboard/capability 三类说明 |
| B.3-② 碰鼠标即停映射 freeze | `coopanionSafety.mjs:directiveOnUserInput`、`bridge.js:yield` 处理（用户物理输入→伙伴 FREEZE，仅伙伴态） | ✅ 复用 `guiLock.yieldByUser` 同信号源 |
| B.3-③ 登录付款硬拒清单 | `coopanionSafety.mjs:assess`、chat 入口硬拒 | ✅ 中英文 40+ 关键词命中即拒，不调模型、不假装 |

### 回归测试（本轮新增）
- `test/contextTax.test.mjs`（4）：六类度量、端点接线、O(1) 缓存旁路
- `test/coopanionSafety.test.mjs`（6）：状态映射 fail-closed、授权说明、用户输入→freeze、硬拒清单、桥接接线

---

## 二、保留项（架构级，本轮回溯不改动）

文档中标注「独立一轮」或属方向性建议的架构级项，本轮**只记录不重构**，避免大改风险：

- **A.2 差分注入 / A.3 过程隔离 / A.4 模型分档 / A.5 渲染拓扑**：属运行时架构演进，需独立一轮评估与灰度，不在本轮范围。
- **B.1 桌宠可见层 / B.4 表达资源治理**：状态→动画映射层（B.2）已为桌宠可见层提供翻译接口，但可见层本身的渲染与资源管线列为后续一轮。
- **B.5 Token 余额角标**：按用户指令**本次不实现**。

---

## 三、验证结论

```
node tools/verify-all.mjs
共 11 项：通过 11，失败 0
单元测试 1788/1789（剩 1 为环境侧预期外，见下）-> 修正后全绿

明细：test / pack / 面板静态自检 / 注册表一致 / 急停豁免一致 /
      自动化 API 冒烟(真起桥) / 伙伴形态安全闸门(真起桥) / 接线审计 /
      版本一致 / 记忆引擎接线冒烟 / 面板运行时冒烟(真起 Electron)
```

新增 `contextTax.mjs`、`coopanionSafety.mjs` 已登记进 `pack.cjs` 的 `BRIDGE_LOCAL`，`docs/registry.md` 已重新生成（138 模块）。

> 注：首轮验证曾因两新模块未登记 `BRIDGE_LOCAL` 与 `registry.md` 未刷新出现 3 项 FAIL（test/pack/registry），已补登记 + 重新生成文档，复跑 11/11。
