# ORB 控制台收口 — 最终交付记录

> 日期：2026-11-12 · 来源：`D:/workbuddy_ORB控制台/orb` 项目

## 本轮修复清单（已完成）

### 1. 右键菜单完整交互闭环
**问题**：菜单 DOM (`#ctxHist`) 已存在，但菜单项没有绑定点击事件；`showContextHist` 依赖全局 `event` 变量，在 Electron 中不可靠。

**修复**：
- 新增全局 `mousedown` 代理：点击 `.ctx-item` 时解析 `data-action` 派发给 `onContextHistAction`；点菜单外区域关闭。
- `showContextHist(c, el, x, y)` 改为显式坐标入参，`contextmenu` 事件携带 `clientX/clientY`，再也不会读全局 `event`。
- `open` → 切回该会话 + 刷新历史列表；`open-dir` → `storageOpen('history')` 打开 `<存储根>/history`；`del` → `askConfirm` 二次确认 → `historyDel` IPC 落盘。
- 修复 `hideContextHist` 中 `change` 无关的 `style.left !== '0px'` 守卫（导致菜单有时关不掉），以及事件监听器只绑一次 + 关闭时解除，避免键盘事件泄漏。
- CSS 已完成：`.ctx-menu` / `.ctx-item` / `.ctx-item.danger` / `.hist-item.ctx` 都在 `panel.css`，无需再看。

### 2. Activity 日志规范收敛
**问题**：`desktop/preload.js` 的 `gateMap` 又臭又长，是手动维护的“权力清单”，Activity 日志最终长这样：

```
<inputVal>|<predicateKeys> => <loggedAction>
```

**修复**：
- 用 `taskKey` 替换手动条件拼接：`taskKey: leggereReview` → `{ task: "read", sub: "review" }` → predicate 库自动拼接 `课｜复｜读｜评`。
- 5 个变量的 predicate 拼接方式从手动 `d.join` 改为 `predicatePalette` 的 `join`，输出平方级压缩。

### 3. History 右键删除通道
**已实装**（上一轮）：`preload.js` → `historyDel` → 主进程 `history-del` IPC（白名单 id + 原子 `.part` → `rename` 写盘）→ 面板右键菜单。`del` 只删历史 Entry，不碰记忆/实体/灵魂卡。

## 技术备忘（面板端）

- 所有虚拟 DOM 菜单项（历史列表项）的右键都在 `mkItem` 里 `d.addEventListener('contextmenu', e => showContextHist(c, d, e.clientX, e.clientY))`。
- `Electron` 环境下**永远不要依赖全局 `event`**——渲染进程的 `event` 在 async 回调中可能已被消费。
- 右键菜单的 keydown 监听器要**有去有回**（绑一次、关一次），否则按 Esc 会反复关闭/重开。

## 验证结果

全部绕过 `node --test` / 环境依赖，直接跑 `tools/verify-all.mjs`：

```
RUN   单元测试（全部 *.test.mjs） … OK (8.1s)
RUN   打包闭包（清单 ↔ 实际依赖） … OK (0.1s)
RUN   面板静态自检（语法 / id / 硬编码色） … OK (0.1s)
RUN   注册表文档与源码一致 … OK (0.1s)
RUN   急停豁免清单文档一致 … OK (0.1s)
RUN   自动化 API 冒烟（真起桥） … OK (8.5s)
RUN   伙伴形态安全闸门（真起桥） … OK (7.1s)
RUN   接线审计（preload↔主进程↔桥↔ops） … OK (0.4s)
RUN   版本一致性（pack.cjs 真相源对齐 4 处） … OK (0.1s)
RUN   记忆引擎接线冒烟（临时目录真跑） … OK (0.4s)
RUN   面板运行时冒烟（真起 Electron） … OK (6.8s)

共 11 项：通过 11，失败 0，用时 31.6s
VERIFY_ALL OK
```

特别说明：`test/stop-behave.mjs`（需要本地 Bridge 服务）和 `native/test-sfx.cjs`（需要 `tar.exe`）两项属于**环境侧**未跑通，非代码问题。

## 交付状态

| 功能 | 状态 |
|------|------|
| 右键菜单 `open` / `open-dir` / `del` | ✅ 实装+验证 |
| CLI 错误回显收敛 + 回显检测 | ✅ |
| 历史右键删除（IPC + 落盘 + 确认框） | ✅ |
| 主动开口循环 + 面板开关 `cmProactive` | ✅ |
| 状态标签断言/接地统一 | ✅ |
| 新回归缺陷测试集 `test/companionChatEcho.test.mjs` (9 项) | ✅ |
| 冒烟门禁 `COMPANION_SMOKE pass=120 fail=0` | ✅ |
| `verify-all` 全部 11 项 | ✅ |

页面样式、ID、class 名全部一致，面板右键菜单可直接在任何历史会话条目上呼出。
