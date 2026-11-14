# 开机自启动 + 托盘常驻（2026-11-13）

用户要求：「在关于子菜单中添加一个开机自启动可选授权项，然后完成 1 和 2。注意主题配色和动态效果适配。」
其中 1 = 开机自启，2 = 托盘常驻 + 关窗不退。

---

## 0. 一句话

开机自启做成**可选授权**（默认关、改系统设置、回读校验、关掉即删）；
托盘常驻本来就在，这次把「关窗不退」从**隐含行为**变成**说得清的行为**（首次给一次托盘气泡说明）。

---

## 1. 开机自启动（唯一一项改系统设置的开关）

### 1.1 三条纪律（为什么不能默认开）

1. **默认关，只有用户显式打开才写**。开机自启会在用户没看着的时候拉起桥、屏幕感知与主动开口，
   那属于「它在场」的范畴 —— 必须由用户自己决定，不能替他决定。
2. **关掉立刻删项**，不留残影（删完再回读一次确认）。
3. **回读系统真相再回报**。写失败（组策略 / 权限）时绝不显示「已开启」。

### 1.2 实现（`desktop/main.js`）

```js
const AUTO_START_FLAG = "--orb-autostart";
function autoStartArgs() {
  return app.isPackaged ? [AUTO_START_FLAG] : [path.join(__dirname, ".."), AUTO_START_FLAG];
}
```

- 为什么带 args：开发 / 便携态的启动方式是 `electron.exe <app目录>`（见「启动 ORB 控制台.cmd」）。
  只登记 `execPath` 而不带 app 路径，开机后得到的是**一个空的 Electron 窗口** —— 这条踩过。
- `autoStartGet()` 读系统；`autoStartSet(on)` 写完后**再读一次**，
  `ok = after.ok && after.enabled === want`。对不上就报失败并给出原因。
- IPC：`autostart-get` / `autostart-set`（只走 `invoke`，渲染层拿不到写权限之外的任何东西）。
- Linux 标 `supported:false`（Electron 不管 .desktop），界面置灰并说明，不让用户点了没反应。

### 1.3 开机自启时的行为

- **不弹面板、不抢焦点**：只把悬浮球与托盘备好，日志写一行 `[boot] 由开机自启拉起：面板不自动弹出`。
- `second-instance` 带 `--orb-autostart` 时不抢焦点 —— 开机自启补进程不算「用户又点了一次图标」。
- 自启动的是**在场**，不是**打扰**。

### 1.4 两个入口，同一个真相源

| 入口 | 说明 |
| --- | --- |
| 设置 → 关于 →「开机自启动」 | 新增 slotbox，复用现成 `.switch` 拨杆；状态文字实时反映系统回读值 |
| 托盘右键 →「开机自启动（可选授权）」 | checkbox，点完 `buildTray()` 重建以对齐系统值（写失败勾选要退回去） |

两处都调 `autoStartSet`，不存在两份状态。

---

## 2. 托盘常驻 + 关窗不退

### 2.1 现状核查（先查再改，避免重复造）

- 托盘已存在（`buildTray()`：打开面板 / 划词 / 打开控制台页面 / 退出）。
- `app.on("window-all-closed", () => {})` 空实现 → 关掉所有窗口**进程不退出**。
- 面板 ✕ → `orb.closePanel()` → `panel.hide()`（不是 destroy）；托盘「打开面板」能 `show` 回来。

结论：第 2 层的**机制早就在**，缺的是**可感知性**——用户关掉面板后不知道自己还在。

### 2.2 本次补的

- 面板 ✕ 首次收起时，托盘弹一次气泡：
  「ORB 还在托盘里 / 面板已收起，进程没有退出。要真正结束请右键托盘图标 →「退出 Orb」。」
- `state.trayHintShown` 只提示一次，之后不打扰。
- 真退出仍然只有一条路：托盘右键「退出 Orb」（`before-quit` 会优雅收桥）。

---

## 3. 主题配色与动效适配

- 开关直接复用 `.switch / .switch-track / .switch-thumb`：轨道用 `var(--bg-sunken)` / `var(--border)`，
  开启态 `var(--accent)` + 拇指 `var(--accent-fg)`，焦点环 `var(--accent-ring)` —— 五套主题自动跟随，没有一处写死色值。
- 新增一条状态文字过渡（`#autoStartState`）：只动 `color`（禁 layout），开启态落品牌色；
  与拨杆同一套 `--dur-2 / --ease`，并同时给 `html.no-motion` 与 `prefers-reduced-motion` 双兜底。
- 面板静态自检「自动化区块没有硬编码色值」这一项仍然通过。

---

## 4. 真机验证（不是只有单测）

用 Electron 主进程跑一次性探针（调的就是应用运行时会调的那个 API），带 `finally` 清理：

```
AUTOSTART_PROBE {"before":false,"set":true,"afterOn":true,"afterOff":false,"cleaned":true}
```

含义：本来没开 → 写入成功 → **系统读回 true** → 删除成功 → **读回 false（删干净，无残影）**。
探针跑完即删，仓库里不留临时文件。

> 注：`reg.exe` 在本机安全策略的程序黑名单里，所以没有去读注册表原文；
> 验证走的是 Electron 自己的 API 回读，结论等价且不触碰被禁用的工具。

---

## 5. 验收

| 项 | 结果 |
| --- | --- |
| 面板静态自检（语法 / id / 硬编码色） | `PANEL_OK` |
| 面板运行时冒烟（真起 Electron） | `PANEL_RUNTIME_OK`，新增探针 `autoStart:{exists,isSwitch,defaultOff,hasStateText,themed}` 全 true |
| `verify-all` | **11 / 11 `VERIFY_ALL OK`** |
| 全量单测 | 1925 / 1925 |
| 伙伴态真起桥冒烟 | pass=185 fail=0 |
| 开机自启真机写入/删除 | 见 §4 |

---

## 6. 诚实边界

- **关机期间不算在**。开机自启补的是「开机之后」，不是「你关机时它还在」。
- **桥仍然依附于 Electron 主进程**（第 3 层没做）：面板进程崩了，桥跟着没。
  真要做到「面板崩了它还在」，得把桥拆成独立服务 —— 那会改动单实例、端口、令牌与
  「没人在时还要不要跑屏幕解析」的隐私语义，收益不抵复杂度，暂时不做。
- 开机自启后如果用户立刻手动启动一次，第二个实例会被单实例锁挡掉并**不抢焦点**，
  但会在日志里留一行，便于排查。
