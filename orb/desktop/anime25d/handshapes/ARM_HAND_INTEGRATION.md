# 2.5D 模型手臂 / 手部动作：切除记录与重新接入说明

> 状态：**已切除（运行时不生效），资料包完整保留**
> 日期：2026-12-05
> 适用模型：`orb-anime25d`（`pet_anime25d.html` + `lib/app.js`）

---

## 1. 为什么切除

当前 2.5D 角色是 PSD 原画分层模型，**手臂是整块贴片（handwear_1..6），没有分段关节**。
上一轮把 rigby3 的三段 FK 能力迁移过来时，绕实测 pivot 旋转整块贴片，实测结果是：

- 旋转后手臂边缘被拉出**第二层轮廓**，即用户截图里的「重影」；
- 相邻段重叠区无法焊接，快速动作时裂缝更明显；
- 手型补绘（handmesh）与 2.5D 原画线宽/笔触不一致，混用会破坏画风。

用户决定：**放弃手臂 / 手部动作，集中打磨表情和其他动作**；但手型考据、姿态库等资料**不删除**，留作后续对接。

---

## 2. 切除清单（精确到文件与位置）

### 2.1 渲染引擎 `anime25d/lib/app.js`

| 位置 | 处理 | 说明 |
|---|---|---|
| `PART_CHAINS` 的 `armL` / `armR` 两条 | 删除 | 手臂不再进入部件摆锤链；裙摆/包/布偶/玻璃珠四条链**原样保留** |
| `render()` 中的 `armFK=computeArmFK(e)` | 注释停用 | `armFK` 恒为 `null`，`deform()` 的 `armSeg` 分支永不命中，顶点零变换 |
| `deform()` 的 `handwear` 位移分支（`armY` / `armYL` / `armYR` / `armPos`） | 删除 | 手臂贴片不再做任何位移 |
| `L.hairFollow` 的 `hairArmCouple` 手臂耦合 | 删除 | 发梢不再跟随手臂摆动（发丝其余物理保留） |
| `chainDrive()` 的 `c.key.startsWith('arm')` 分支 | 删除 | 手臂摆动不再驱动任何部件 |
| 层初始化时的 `L.armSide` 赋值 | 删除 | 手臂侧别不再计算 |
| `zz_backing_hand_l/r` 归入 `armL/armR` 链 | 删除 | 背面贴片回到静止基准 |
| `camLive` 分支吸收 `armYL/armYR/armLSwing/armRSwing/shL/elL/wrL/shR/elR/wrR` | 删除 | DSL 即便输出这些参数也不会进入渲染 |
| `P` 默认参数表 | 手臂字段保留但恒 0 | 保留字段避免引用报错，不参与变换 |
| `ARM_PIVOTS` / `ARM_LIMIT` / `computeArmFK()` / `deform()` 的 `armSeg` 分支 | **代码保留、入口断开** | 重新启用时不需要重写算法，见第 5 节 |
| `TUNE.hairArmCouple` 等调参项 | **保留** | 未删除，重新接入时可直接用 |

### 2.2 页面 `anime25d/pet_anime25d.html`

| 位置 | 处理 |
|---|---|
| `buildFrame()` 的手臂透传字段 | 删除 `armYL/armYR/armLSwing/armRSwing/shL/elL/wrL/shR/elR/wrR`；引擎读到 `undefined` 一律按 0 |
| 对话手势表 `GMAP` | `greet` 由 `arm_r_wave` 改为 `tilt_double`（歪头打招呼），其余本来就是表情/头/身体，未动 |

### 2.3 原语配置 `.orbdata/characters/orb-anime25d/orb.prims.json`

`deprecatedPrims` 标记为停用 **18 条**（定义保留，仅停用，不删除）：

```
arm_both, arm_l, arm_r, arm_r_wave, arm_small, arms_cross, cheer, clap,
cover_mouth, facepalm, hair_tuck, hand_cheek, hand_heart, hands_on_hips,
point_front, shoulder_shrug, wave_l, wipe_tear
```

该文件被三处消费，`deprecatedPrims` 均会生效：
- `bridge.mjs:2758` —— agent prompt 生成时过滤掉停用原语；
- `desktop/live2d/orbImprov.js:190-194` —— 注册时写入 `DEPRECATED_PRIMS`，DSL 校验直接拒绝；
- `desktop/main.js:1506` `loadOrbPrimsConfig()` → `OrbImprov.registerPrims()` —— 主进程动作导演拿到的上下文同样过滤。

> 备份：`orb.prims.json.bak-armdisabled-*`（同目录，回滚用）。

### 2.4 动作导演 prompt `desktop/main.js`

- `fullArm = false`，手臂位置类原语清单不再进入候选；
- prompt 增加硬性限制：禁止任何手臂/手部动作，表现力集中在**表情 + 头部 + 身体**；
- 交互触摸的提示语改为「表情 + 头部/身体的细微姿态变化」。

---

## 3. 确认未误伤的能力

以下通道**完整保留**，交互、对话、自主决策仍可影响它们：

| 类别 | 内容 |
|---|---|
| 表情 | FACS 微表情、51 AU、Ekman 六类情绪、expression 限时回落心境基准 |
| 头部 | `angleX/Y/Z`、nod、tilt、shake、turn、视线 gaze |
| 身体 | `body` 位移、breath、bounce、sway、lean、recoil |
| 心境 | affectState 五档 + 两条快变量，触摸 / 对话 / 任务事件都会改变 |
| 物理 | 前/侧/后发丝、裙摆、包、布偶、玻璃珠各自独立链 |
| 口型 | lip beats 按时间线逐拍驱动，不受影响 |
| 状态气泡 | 多状态并存、贴脸定位、think 延迟，不受影响 |
| 主动开口 | `lifeProactivity` 链路、`pet.touch` 纳入候选，不受影响 |

---

## 4. 保留的资料包（未删除）

位置：`anime25d/handshapes/`

| 文件 | 内容 |
|---|---|
| `hand_design_spec.md` | 手部形态与手势考据（少女漫 2.5 庭掌比例、指节比例、握拳/张开/指向/比心的分时曲线） |
| `pose_library.json` | 手型姿态库（fist / open / point / heart 等） |
| `handmesh_connected.json` | 手部网格连接关系 |
| `vrm_calibration.json` | VRM 手型校准参数 |
| 本文件 | 切除记录与重新接入说明 |

> 这些是**通用手型资产**，不绑定当前 2.5D 模型，可用于未来 VRM / 可分手部模型。

---

## 5. 如何重新接入（仅适用于换用有分段手臂的模型）

> ⚠️ 不要在当前 PSD 上直接恢复——重影是原画结构决定的，不是参数问题。

### 前置条件

模型必须提供**可独立变换的手臂分段层**（每段有自己的 alpha 边界），且每段之间有重叠缓冲；或者改用 VRM / Live2D 带骨骼的模型。

### 恢复步骤

1. **引擎**：`lib/app.js`
   - 恢复 `PART_CHAINS` 的 `armL` / `armR` 两条（模板与段数按新模型调整）；
   - 恢复 `render()` 中 `armFK=computeArmFK(e)`；
   - 恢复 `deform()` 的 `handwear` 位移分支与 `L.hairFollow` 手臂耦合；
   - 恢复 `chainDrive()` 的 arm 分支、层初始化的 `L.armSide`、`zz_backing_hand_l/r` 的链归属；
   - 按新模型重新实测 `ARM_PIVOTS`（当前值 `[615,455]→[560,635]→[510,950]` / `[869,455]→[910,665]→[955,990]` 是 1440×1920 画布坐标，仅对旧模型有效）；
   - 按新模型调整 `ARM_LIMIT`（肩 110° / 肘 170° / 腕 60°）。

2. **页面**：`pet_anime25d.html`
   - `buildFrame()` 恢复手臂字段透传；
   - `GMAP.greet` 改回 `arm_r_wave` 或新模型的对应原语。

3. **原语**：`orb.prims.json`
   - 清空 `deprecatedPrims`（或从中移除需要恢复的原语名）；
   - 用 `orb.prims.json.bak-armdisabled-*` 可一次性回滚。

4. **导演 prompt**：`desktop/main.js`
   - `fullArm = true`；
   - 删掉「禁止手臂/手部动作」的硬性限制，改回位置类手势引导；
   - 交互提示语恢复为「碰手→挥手/收回」等。

5. **手型**（可选）：用 `handshapes/` 里的资料包，按 `hand_design_spec.md` 的考据做关键帧；注意该规范是为少女漫手部定的，换模型需重新校准比例。

### 验证基线

- 静置帧：`shL=elL=wrL=shR=elR=wrR=0` 时，顶点变换必须为 0，与切除前逐像素一致；
- 幅度：绕 pivot 旋转不超过 `ARM_LIMIT`，段间重叠区不得出现第二层轮廓；
- 快速动作：连续 3 帧交叉检查，不得出现裂缝或残影。

---

## 6. 回滚（如需恢复旧状态）

```bash
cd orb/desktop/.orbdata/characters/orb-anime25d
cp orb.prims.json.bak-armdisabled-* orb.prims.json
```

引擎与页面的恢复按第 5 节逐项进行；`lib/app.js` 里被注释的 `armFK=computeArmFK(e)` 是恢复的关键开关。
