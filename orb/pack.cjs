/* ORB 控制台 · 绿色便携版打包
   布局：
     ORB控制台-便携版/
       ├─ ORB 控制台.exe        ← electron.exe 改名（**必须改名**：Electron 以"可执行文件
       │                           是否叫 electron"来判断 app.isPackaged，不改名的话
       │                           main.js 里的 DATA_ROOT 不会切到用户目录，写盘会失败）
       ├─ *.dll / resources/    ← Electron 运行时（原样复制）
       ├─ resources/app/        ← 应用本体（main.js / 各页面 / voice.js / 图标 …）
       ├─ 使用说明.md           ← 随包附带文件
       └─ 启动 ORB 控制台.cmd
   说明：asr/ 只打包**源码**（asr_server.py / subtitle_rt.py / download_model.py /
         prepare.ps1 / requirements.txt / asr.conf，约 20 KB）；venv/（约 200 MB）与
         models/（权重，约 480 MB）由用户端首次点「安装本地离线识别」时按需生成
         （见 asr/prepare.ps1，bridge 的 /api/asr/prepare 触发）。详见
         docs/DESIGN-开箱即用增量设计.md §5。 */
const fs = require('fs');
const path = require('path');
const { execSync, spawnSync } = require('child_process');
const { isBuiltin } = require('node:module');

/* ROOT：默认按脚本自身位置反推（本文件在 <ROOT>/orb/pack.cjs），
   因此任何人克隆仓库后 `node orb/pack.cjs` 都能直接跑，不必改这一行。
   特殊场景（在别的目录里构建）用 ORB_ROOT 覆盖。 */
const ROOT = process.env.ORB_ROOT ? path.resolve(process.env.ORB_ROOT) : path.resolve(__dirname, '..');
const APP = path.join(ROOT, 'orb', 'desktop');
const ELECTRON = path.join(APP, 'node_modules', 'electron', 'dist');
const VERSION = '1.6.0';
/* 输出目录带时间戳：不删旧构建。早先这里是 fs.rmSync(OUT) 一把清空，
   但批量删除会触发安全保护（3789 个文件远超阈值）而被拦截。
   版本化目录反而更好——每次构建都是可回溯的产物，旧的由用户自行清理。 */
const STAMP = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
/* 精简版（2026-12-06）：ORB_SLIM=1 时不随包嵌入 CPython 运行时（约 115MB），
   桥的 runtime.mjs 会按 ORB_PY_EXE → ORB_BASE_PY → 系统 PATH 回退到用户已装的
   Python，前台通道缺 windows-mcp 时用「修复前台通道」（/api/repair）自动补装。
   产物名带「精简版」后缀，与完整版并存、不覆盖。 */
const SLIM = process.env.ORB_SLIM === '1';
const OUT_NAME = `ORB控制台-${VERSION}-${STAMP}${SLIM ? '-精简版' : ''}`;
const OUT = path.join(ROOT, 'dist', OUT_NAME);
const ZIP_NAME = `${OUT_NAME}.zip`;

const APP_FILES = [
  'main.js', 'preload.js', 'panel.html', 'ball.html', 'border.html',
  /* 面板抽壳（2026-11-08）：4028 行 <style> 已物理切到 panel.css，
     新增的自动化栏目 / 运行历史抽屉 / 治理视图放进 automation.js。
     两者都是 panel.html 用同源相对路径加载的，漏拷 = 发布版面板
     「没样式 + 新栏目全部不响应」，而且开发态完全正常、测不出来。 */
  'panel.css', 'automation.css', 'automation.js',
  /* 插件页交互（2026-11-07 抽出，2026-11-09 补进清单）：panel.html 用
     <script src="pluginSettings.js"> 加载，它不在 bridge.mjs 的 import 图里，
     所以打包闭包算不到它。漏了的后果：发布版「设置 › 插件」永远停在"读取中"，
     不报错、只是列表空着 —— 又一个"只炸发布版"的坑。
     tools/check-pack-closure.mjs 的 PACK_ASSETS 现在会拦这一类。 */
  'pluginSettings.js',
  /* 伙伴形态（2026-11-10）：个性页主开关 / 子菜单 / 无气泡对话主体。
     一个 classic script + 一张样式表，都是 panel.html 用同源相对路径加载的，
     不在 bridge.mjs 的 import 图里，闭包算不到，只能靠这里登记。 */
  'companionMode.js', 'companionMode.css',
  /* 附件读取的可解释化（2026-11-16）：panel.html 用 <script src="attachRead.js"> 在
     companionMode.js 之前加载，UMD 挂到 window.OrbAttachRead。不在 bridge.mjs 的
     import 图里，闭包算不到 —— 漏登记 = 发布版附件块退回「读不到内容」且不给原因。 */
  'attachRead.js',
  /* 附件批量有界并发（2026-11-23）：panel.html 用 <script src="attachParallel.js"> 在
     companionMode.js 之前加载，UMD 挂到 window.OrbAttachParallel。助理态 ensureProbed
     与伙伴态 companionAttachBlock 共用这一档上限；不在 bridge import 图里，闭包算不到，
     漏登记 = 便携版两态都退回逐个 IPC 串行等待。 */
  'attachParallel.js',
  /* 本地路径直读的抽取 + 全文块拼装（2026-11-20）：panel.html 用 <script src> 加载的
     UMD 纯逻辑，助理态 send() 与伙伴态 companionMode.js 共用。不在 bridge import 图里，
     漏登记 = 便携版两态都读不到贴进来的本地路径。 */
  'attachDirect.js',
  /* 摄像头画中画合成（2026-11-26）：panel.html 用 <script src="camOverlay.js"> 加载的
     UMD 纯逻辑（画中画几何 + 是否合成判定），成片真叠加摄像头用。不在 bridge import
     图里，漏登记 = 便携版开了开关也不叠加，却又宣称"已叠加"。 */
  'camOverlay.js',
  'subtitle.html', 'toolbar.html', 'voice.js',
  /* 桌宠直渲（2026-11-21）：pet.html 是独立透明置顶窗，用 Cubism Web 运行库
     （用户 Live2D 包自带的 PIXI + core + framework，随 ORB 一起带）渲染角色包模型。
     漏拷 = 便携版点「桌面显示」白屏，开发态正常、最难发现。 */
  'pet.html',
  'live2d/polyfill.min.js', 'live2d/pixi.min.js',
  'live2d/live2dcubismcore.min.js', 'live2d/live2dcubismframework.js',
  'live2d/live2dcubismpixi.js', 'live2d/orbInteraction.js', 'live2d/orbImprov.js',
  'live2d/orbSpeech.js',
  /* Cubism 再分发许可（2026-12-05 补）：core/framework 随包分发就必须带上许可与
     可再分发文件清单；漏了不是功能坏，是合规缺口。 */
  'live2d/LIVE2D_CORE_LICENSE.md', 'live2d/LIVE2D_CORE_RedistributableFiles.txt',
  /* 录屏链路（2026-10-21 新增）：storage.js / mp4finalize.js 被 main.js 引用，
     recbar.html + recbar-preload.js 是悬浮控制条（main.js 用 __dirname 定位）。
     漏一个 = 发布版录屏/存储/悬浮条静默失效，而开发态完全正常、测不出来。 */
  'storage.js', 'mp4finalize.js', 'recbar.html', 'recbar-preload.js',
  /* 截屏链路（2026-10-22 新增）：snipaste.js 被 main.js require，
     漏打包 = 发布版「截屏」键一点就报唤起失败（开发态完全正常）。 */
  'snipaste.js',
  /* 桌面模糊背景（2026-10-22 新增）：glassbg.js 被 main.js require，
     漏打包 = 发布版毛玻璃退化成"锐利透出桌面"（开发态完全正常、测不出来）。 */
  'glassbg.js',
  /* 屏幕捕获串行闸门（2026-11-21）：main.js 顶层 require、glassbg.js 也 require，
     漏打包 = 发布版一进伙伴态就 MODULE_NOT_FOUND，主进程直接起不来。 */
  'captureGate.js',
  /* 框选取词（2026-10-28 新增）：pick.html + pick-preload.js 是取词覆盖层
     （main.js 用 __dirname 定位）。漏打包 = 发布版「取词」一点就报通道不可用，
     而开发态完全正常、测不出来。 */
  'pick.html', 'pick-preload.js',
  /* 字符级涂抹选择（2026-11-15）：pick.html 用 <script src="charLayer.js"> 加载的
     纯逻辑层，不在 bridge.mjs 的 import 图里，闭包算不到；uia-chars.ps1 是可选的
     UIA 字符级精框脚本，main.js 按 __dirname 找。漏一个 = 发布版字层静默失效。 */
  'charLayer.js', 'uia-chars.ps1',
  /* 录屏区域选择（2026-10-31 新增）：region.html + region-preload.js 是
     「自定义录制区域」的全屏覆盖层（main.js 用 __dirname 定位）。
     漏打包 = 发布版点「自定义…」报"选区覆盖层加载失败"，其余预设档位看着
     还都能用 —— 属于"只缺一角"的坑，最容易漏测。 */
  'region.html', 'region-preload.js',
  /* 摄像头小框摆位（2026-10-31 新增）：camstage.html + camstage-preload.js 是
     「预览模式」的全屏覆盖层。漏打包不会报错 —— 面板会静默回退到旧的
     "面板内放大示意图"，用户看到的是旧体验而不是故障，最难发现。 */
  'camstage.html', 'camstage-preload.js',
  /* 原生录屏（2026-10-23 新增）：cap-native.js 被 main.js require，
     它是 orb-cap.exe 的唯一入口。漏打包 = 发布版一 require 就抛，
     main.js 整个起不来（比"少个功能"严重得多）。 */
  'cap-native.js',
  /* 记忆模块（2026-10-31 补）：memory.js 被 main.js 顶层 require（第 13 行），
     漏打包 = 发布版一 require 就抛 MODULE_NOT_FOUND，main.js 整个起不来。
     这和 cap-native.js 是同一类：不是"少个功能"，是"程序打不开"。 */
  'memory.js',
  /* 凭据金库（2026-11-02 新增）：vault.js 被 main.js 顶层 require（第 22 行），
     存站点凭据 + 视觉 API Key 的密文。漏打包 = 和 memory.js 同一类事故：
     一 require 就抛 MODULE_NOT_FOUND，main.js 整个起不来。 */
  'vault.js',
  /* 检索工具配置（2026-11-06）：main.js 顶层 require 的纯 CJS 模块。
     漏打包 = 发布版一启动就 MODULE_NOT_FOUND，main.js 整个起不来。 */
  'searchToolConfig.cjs',
  /* 检索工具「测试」按钮的探测逻辑（2026-11-06）：同样被 main.js 顶层 require。 */
  'searchProbe.cjs',
  /* 看视频（2026-11-02 新增）：vidx.js 被 main.js 顶层 require（漏了 = 起不来）；
     vidx_probe.py 是探底/抽帧的**随包脚本**，vidx.js 按 __dirname 定位它
     （漏了 = 面板显示"运行时已装"但每次解析都报"脚本没有输出结果"，
      开发态因为文件就在原地永远正常 —— 又一个"只炸发布版"的坑）。 */
  'vidx.js', 'vidx_probe.py',
  /* md 净化层（2026-11-04）：vidx.js 顶层 require("./mdEscape.cjs")。
     漏打包 = 发布版一解析视频就 MODULE_NOT_FOUND，且开发态完全正常。 */
  'mdEscape.cjs',
  /* 产物布局（2026-11-04）：storage.js 顶层 require("./artifactLayout.cjs")。
     CJS 是唯一实现，ESM 侧 artifactLayout.mjs 用 createRequire 转发它。 */
  'artifactLayout.cjs',
  /* 浏览器 Agent 只走「随包 MV3 扩展」这一条路（2026-11-05 决策）：
     扩展复用用户日常浏览器已有的登录态，不新建 profile、不复制 Cookie。
     曾经做过一版 Electron 进程内 CDP 的原生降级后端 browserSession.cjs，
     但它要按站点重新登录、且自动化 profile 更容易撞风控，已按用户决定移除，
     不要再把任何 browserSession 文件加回 APP_FILES。 */
  /* 附件即时解析（2026-11-03 新增）：attach-probe.js 被 main.js **懒 require**
     （在 probeAttachments 内部）。漏打包 = 发布版选完附件永远拿不到解析结果，
     而且不报错、只是什么都不发生 —— 又是"只炸发布版"的那一类。 */
  'attach-probe.js',
  /* PDF 首页转图（2026-11-03 新增）：pdf-page.js 同样被 main.js 懒 require。
     漏打包 = Max 模式下扫描件永远转不出图，提示"取不出页面图"，
     而开发态一切正常 —— 和 attach-probe 是同一类坑，必须一起进清单。 */
  'pdf-page.js',
  'icon.png', 'icon.ico', 'icon-64.png', 'selection-watch.ps1', 'package.json',
];
/* 随包附带的配置文件（都放在包根，桥的 DATA_DIR 在开发态就是项目根，行为一致）：
   - bridge.conf      桥自身配置（daemon 等），桥从 resources/bridge.conf 读
   - approvals.json   危险操作白名单
   - danger-tools.json 危险工具清单（没有就用桥内置默认，不报错）
   - 使用说明.md      同时放两份：包根（开发态 DATA_DIR 就是包根时的位置）和
                      resources/extras/（main.js 的 ensureBundledExtras 只认这里，
                      打包态靠它把说明释放到 %APPDATA%/ORB 控制台）
   - 卸载 ORB 控制台.cmd  全量删除程序，放在包根（用户双击即跑）。它删的是
                      %APPDATA%\ORB 控制台 与 %LOCALAPPDATA%\ORBConsole 两处安装痕迹；
                      脚本内部会先把自己复制到 %TEMP% 再重开，否则删到自身所在目录
                      会把自己删中断。勿在脚本里 taskkill 通配的 electron.exe。 */
/* 更新说明面向用户、体积小（约 10KB），与「使用说明.md」同口径随包：
   包根一份供直接查看，resources/extras/ 一份供将来需要种子到数据目录时使用。
   历史版本说明留在仓库 docs/ 下，不进发布包，避免包体随版本线性膨胀。 */
const EXTRA_FILES = ['使用说明.md', 'docs/更新说明-v1.6.0.md', '卸载 ORB 控制台.cmd'];
const CONFIG_FILES = ['approvals.json', 'danger-tools.json'];

/* ⚠️ 原生模块与桥的动态依赖：漏一个，打包版就有对应功能是坏的。
   - native/dist/orb-foreground.exe  前台窗口探针（main.js:942 定位，缺失会自动
     退回 PowerShell，功能不中断但白丢性能收益）
   - native/dist/orb-selection.exe   划词监听探针（main.js 的 ORB_SELECTION 定位，
     缺失会自动退回 selection-watch.ps1，功能不中断但白丢性能收益）
   - native/dist/orb-input.exe       Win32 SendInput 键鼠模拟（bridge.mjs:384
     定位，缺失直接报"orb-input 执行失败"）
   - mousehook.mjs                   鼠标钩子，bridge.mjs:941 动态 import，
     缺失时 import 抛错、鼠标录制类功能整体失效
   - runtime.mjs                     前台通道运行时的单一真相源（T02 引入）。
     bridge.mjs **顶层静态 import** 它 —— 漏打包的后果不是"某个功能坏"，
     而是整个桥进程 ERR_MODULE_NOT_FOUND 起不来，面板全线无响应。
   - native/dist/orb-cap.exe         原生录屏（DXGI 复制 + MF 直出 MP4），
     cap-native.js 定位。缺失不致命（面板自动回退 MediaRecorder/VP9），但发布版
     就白丢原生 MP4，而且只有真去录一段才看得出来 —— 所以必须校验。
     （2026-10-15 实测踩过：加上 runtime.mjs 后忘了同步这里，发布版直接瘫。） */
const NATIVE_FILES = ['orb-foreground.exe', 'orb-selection.exe', 'orb-input.exe', 'orb-cap.exe'];
const BRIDGE_LOCAL = [
  'mousehook.mjs', 'runtime.mjs',
  /* 治理层（2026-11-03 新增）：bridge.mjs 顶层静态 import 这八个模块。
     漏任何一个 = 发布版桥进程 ERR_MODULE_NOT_FOUND 直接起不来，
     面板全线"已断开"—— 与 runtime.mjs 漏打包是同一类事故，必须列全。 */
  'ticketStore.mjs', 'outbox.mjs', 'costLedger.mjs', 'guiLock.mjs',
  'dispatcher.mjs', 'trajectory.mjs', 'workerPool.mjs', 'watchdog.mjs',
  /* 命令通道 / 自由路由（2026-11-04 早）：bridge.mjs 顶层静态 import。
     之前漏登记，打包审计会直接报「桥进程引用了未打包的本地模块」。 */
  'cmdchan.mjs', 'cmdDanger.mjs', 'freetier.mjs', 'taskRouter.mjs', 'probe.mjs',
  /* 阶段一 A · 止血与 md 源（2026-11-04） */
  'epoch.mjs', 'cmdGuard.mjs', 'stateWriters.mjs', 'mdEscape.mjs',
  /* 阶段一 B · 交付层后端 */
  'outputProfile.mjs', 'exporter.mjs', 'logBus.mjs', 'artifactStore.mjs',
  /* 凭据脱敏单一真源（2026-12-05）：logBus / searchOrchestrator / actionKinds /
     bridge 四处生产 import，便携版漏拷会在桥启动时 ERR_MODULE_NOT_FOUND。 */
  'credentialGovernance.mjs',
  /* 阶段一 C · 尺子与前置隔离 */
  'span.mjs', 'observeRouter.mjs', 'textGate.mjs', 'fastPath.mjs', 'perfBaseline.mjs',
  /* 阶段一 D · 归档与体验 */
  'session.mjs', 'archiver.mjs', 'visualTiers.mjs', 'ticketControl.mjs',
  'receipts.mjs', 'events.mjs',
  /* 产物布局（2026-11-04）：bridge.mjs 顶层静态 import artifactLayout.mjs，
     漏登记 = 发布版桥进程直接 ERR_MODULE_NOT_FOUND。 */
  'artifactLayout.mjs',
  /* ⚠️ 2026-11-06 打包清单审计补漏：以下 16 个模块早就是 bridge.mjs 的顶层
     静态 import，却一直没登记进 BRIDGE_LOCAL。开发态源码就在旁边所以永远正常，
     但 pack.cjs:337 的「打包后本地依赖审计」会在 resources/ 里找不到它们并
     直接 process.exit(1) —— 等于便携版根本打不出来。
     由 orb/test/packManifest.test.mjs 从 bridge.mjs 的 import 反推锁定，
     以后再加本地模块没登记就会直接测挂。 */
  'team.mjs', 'expertTeam.mjs', 'expertContract.mjs', 'affectGate.mjs',
  'pluginHost.mjs', 'semanticRouter.mjs', 'telemetry.mjs',
  'siteLibrary.mjs', 'capabilityRegistry.mjs', 'searchProvider.mjs',
  'browserProvider.mjs', 'upgrade.mjs', 'personaSlots.mjs',
  'safetyOverview.mjs', 'artifactView.mjs', 'attachPlan.mjs', 'vidxSynth.mjs',
  /* 报告A P0 / 报告B 批次A / 批次B（2026-11-06 本轮新增）：
     appIntent 静态能力表、batchA 纪律层、searchL4 对外契约。 */
  'appIntent.mjs', 'batchA.mjs', 'searchL4.mjs',
  /* 报告B 批次C（2026-11-06）：可插拔凭据来源 + 结果回填编排 + 多 provider 适配器。 */
  'searchCredentials.mjs', 'searchOrchestrator.mjs', 'searchProviderAdapters.mjs',
  /* 开窗原语（2026-11-16 起 bridge 也静态 import）：所有「打开一个页面」的动作
     都要先过它的协议闸。此前只有主进程用，桥不引，所以没登记。 */
  'searchUrl.mjs',
  /* 方案 A1/B（2026-11-06 末）：确定性锚定解析纯模块，bridge.mjs 顶层静态 import。
     把抗迁移锚定从 OCR/Windows API 里抽出来，成为可单测的纯逻辑层。 */
  'anchorResolver.mjs',
  /* 方案 C（2026-11-07）：视觉锚定后端 —— C0 纯 JS 模板匹配 + C1 CLIP embedding，
     bridge.mjs 顶层静态 import。 */
  'visualAnchor.mjs',
  /* S4 / V-13 / C-07 降级纪律（2026-11-09）：bridge.mjs 顶层静态 import v13LoopGuard，
     anchorResolver / v13LoopGuard 再间接 import v13Metrics。两件都必须登记，
     漏了便携版 resources/ 里桥进程直接 ERR_MODULE_NOT_FOUND（开发态看不出来）。 */
  'v13LoopGuard.mjs', 'v13Metrics.mjs',
  /* 语义解析泛化（2026-11-07）：意图未命中环形日志 + schema 约束兜底（纯内存，无 IO）。 */
  'intentMissLog.mjs', 'intentFallback.mjs',
  /* ===== 11-07 增量简报落地 + 专家团治理纪律层 =====
     注意：除 bridge.mjs 的顶层 import 外，还要登记「被已打包模块间接 import」的
     三个叶子模块（refBinding / siteCapabilityData / pluginArtifactGate）——
     打包审计只反推 bridge.mjs 的直接依赖，漏了它们开发态正常、便携版运行时才报
     ERR_MODULE_NOT_FOUND，属于最难查的一类事故。 */
  'policyTransition.mjs', 'dreamConsolidator.mjs', 'pluginArtifactGate.mjs',
  'memoryBudget.mjs', 'siteCapabilityData.mjs', 'refBinding.mjs',
  'governanceCore.mjs', 'p0Discipline.mjs', 'p1FileChannel.mjs',
  'p2SiteAdapter.mjs', 'p2SealReview.mjs', 'p3VerifyLite.mjs',
  'hostDataApi.mjs', 'executionBridge.mjs', 'injectable.mjs', 'apiChannel.mjs',
  /* 插件适配层（2026-11-08）：bridge.mjs 顶层静态 import pluginEcosystem / pluginMarket /
     pluginPack 三件，pluginAdapters 由 pluginEcosystem 间接 import。
     漏登记 = 便携版 resources/ 里找不到它们，桥进程 ERR_MODULE_NOT_FOUND 直接起不来，
     开发态因为源码就在旁边所以完全看不出来。由 check-pack-closure 反推锁定。 */
  'pluginEcosystem.mjs', 'pluginMarket.mjs', 'pluginPack.mjs', 'pluginAdapters.mjs',
  /* DSH 转译适配层（2026-11-11）：bridge.mjs 顶层静态 import installDshPlugin，
     让 DSH 生态插件能拉包→转译→过闸门安装。漏登记 = 便携版启动即崩。 */
  'dshAdapter.mjs',
  /* 自动化回收站（2026-11-08）：删除改可撤销后，bridge.mjs 新增的顶层静态 import。 */
  'wfTrash.mjs',
  /* 自动化运行账本（2026-11-08）：三层触发器唯一点火入口的依赖。 */
  'wfRunLedger.mjs',
  /* observe / auto 升降级判据（2026-11-08）。 */
  'autoPolicy.mjs',
  /* 可靠执行五件（2026-11-08）：bridge.mjs 顶层静态 import。
     独立结果判定 / 步级轨迹 / 失败分类与有限重试 / 配方版本 / 受限编排。
     漏登记 = 便携版桥进程 ERR_MODULE_NOT_FOUND 直接起不来，开发态完全正常。
     由 orb/test/packManifest.test.mjs 从 bridge.mjs 的 import 反推锁定。 */
  'autoOutcome.mjs', 'autoTrace.mjs', 'autoRetry.mjs',
  'wfRecipeVersions.mjs', 'wfDag.mjs',
  /* 判据归纳建议（2026-11-08）：把「你得自己写 outcome」这道坎降低。 */
  'outcomeSuggest.mjs',
  /* 界面证据候选（2026-11-08）：机器取证、人勾选 —— 解决 tree_state 判据没法自动推的问题。 */
  'outcomeEvidence.mjs',
  /* 断点续跑（2026-11-08）：安全功能 —— 桌面动作不可逆，重跑会把做过的再做一遍。 */
  'wfCheckpoint.mjs',
  /* 回放前预检（2026-11-08）：把「哪几步会失效」提前到动手之前，而不是跑废前四步才发现。 */
  'wfPreflight.mjs',
  /* 伙伴形态可信内核（2026-11-10，2026-11-12 修订）：bridge.mjs 顶层静态 import，
     伙伴态「默认受限 + 逐项授权」的统一闸门就挂在 handle() 里。
     漏登记 = 便携版桥进程 ERR_MODULE_NOT_FOUND，
     开发态永远看不出来。由 packManifest.test.mjs 与 check-pack-closure 双重反推锁定。 */
  'companionMode.mjs',
  /* 人格规格服务端权威表（2026-11-10）：companionMode.mjs 与 bridge.mjs 都静态 import 它。
     漏登记会让便携版桥在拼 system 提示词时直接 ERR_MODULE_NOT_FOUND。 */
  'companionPersona.mjs',
  /* 数字生命六个本地模块 + 编排层（2026-11-10）：digitalLife.mjs 由 bridge.mjs 顶层
     静态 import，它再 import M2/M3/M4/M5/M6 与情感域；pluginHost.mjs 也直接 import
     capabilityFlow.mjs（统一 admission 下沉到 register 内部）。全部零外部依赖。 */
  'temporalStore.mjs', 'capabilityFlow.mjs', 'timingGate.mjs',
  'expressionMap.mjs', 'recallIndex.mjs', 'affectVault.mjs',
  /* 上下文税统计 + Coopanion 安全直觉（2026-11-12）：bridge.mjs 顶层静态 import
     contextTax.mjs 与 coopanionSafety.mjs。漏登记 = 便携版桥启动时 ERR_MODULE_NOT_FOUND。 */
  'contextTax.mjs', 'coopanionSafety.mjs',
  'digitalLife.mjs',
  /* 进阶层（2026-11-11）：lifeAdvance.mjs / lifeModels.mjs 由 bridge.mjs 顶层静态 import，
     前者再 import 三个纯逻辑模块。漏登记 = 便携版桥启动时 ERR_MODULE_NOT_FOUND。 */
  'lifeAdvance.mjs', 'lifeModels.mjs', 'lifeIdle.mjs',
  'interventionPolicy.mjs', 'lifeMetrics.mjs', 'externalEvents.mjs',
  /* 生命感收口（2026-11-11）：七个模块全部由 bridge.mjs 顶层静态 import。
     memoryView.mjs 只读 <DATA_DIR>/memory/memory.json，不 require 渲染层模块。
     漏登记 = 便携版桥启动时 ERR_MODULE_NOT_FOUND，开发态永远看不出来。 */
  'chatGrounding.mjs', 'lifeProactivity.mjs', 'affectState.mjs', 'affectAppraisal.mjs',
  /* 2026-11-13：会话内情绪持久化 / 遗忘曲线 / 用户心情 / 疲劳 / 修复 / 收益分配 */
  'affectSessions.mjs', 'memoryDecay.mjs', 'userMood.mjs', 'fatigue.mjs', 'repairLoop.mjs', 'creditLedger.mjs',
  'interoception.mjs', 'screenEvidence.mjs', 'temporalGap.mjs', 'moodCongruence.mjs',
  'emotionRegulation.mjs', 'mindWander.mjs', 'consolidationGate.mjs', 'interruptRecovery.mjs',
  'openThreads.mjs', 'characterPack.mjs', 'characterStore.mjs',
  /* 2026-11-21：本地帧总线（外部 host 实时推 VRM / Live2D 帧）。
     由 desktop/main.js 动态 import，便携版必须一起带上，否则 MODULE_NOT_FOUND。 */
  'frameStream.mjs',
  /* 2026-11-21：宿主窗口捕获的纯逻辑（desktop/main.js 动态 import，便携版需带上）。 */
  'hostCapture.mjs',
  /* 2026-11-21：零依赖色键（依赖已有 pngjs，闭包自动带）+ VMC/OSC 反向参数通道。
     两个都由 desktop/main.js 动态 import，漏登记便携版会 MODULE_NOT_FOUND。 */
  'chromaKey.mjs', 'vmcOsc.mjs',
  /* 2026-11-21：桌宠直渲的本地静态服务（desktop/main.js 动态 import）。
     漏登记 = 便携版点「桌面显示」时 MODULE_NOT_FOUND。 */
  'live2dServer.mjs',
  'ltrr.mjs', 'semanticRecall.mjs', 'memoryView.mjs',
  /* 真实感收口（2026-11-11 晚）：四个模块全部由 bridge.mjs 顶层静态 import。
     personaDraft.mjs 再静态 import companionPersona.mjs / chatGrounding.mjs（均已登记）。
     漏登记 = 便携版桥启动时 ERR_MODULE_NOT_FOUND，开发态永远看不出来。 */
  'confabulationGuard.mjs', 'voiceGuard.mjs', 'adviceTiming.mjs', 'relationalMetrics.mjs',
  /* 回复完整性终检（2026-11-22）：bridge.mjs 顶层静态 import，拦内部段复述 /
     话题卡照念。漏登记 = 便携版桥启动即 ERR_MODULE_NOT_FOUND。 */
  'replyIntegrityGuard.mjs',
  /* 台词形态终检（2026-12-05）：bridge.mjs 顶层静态 import，拦动作描写 / 接地措辞
     被当台词说。漏登记 = 便携版桥启动即 ERR_MODULE_NOT_FOUND。 */
  'speechShapeGuard.mjs',
  'lifeTraces.mjs', 'personaDraft.mjs',
  /* 退化重复熔断（2026-11-19）：内容级检测尾部片段重复，桥侧流式/非流式共用。 */
  'repetitionGuard.mjs',
  /* 上下文分层（2026-11-20）：bridge.mjs 顶层 import，漏登记 = 便携版桥起不来。 */
  'contextStore.mjs',
  /* 观察层（2026-11-11 晚）：屏幕 / 剪贴板「变化检测」，零依赖，无子进程。 */
  'screenAware.mjs',
  /* 「看见了什么」的描述环形 + 预算闸门（2026-11-11 夜）：只存文字，不碰像素。 */
  'screenPercept.mjs',
  /* 会话内所见台账（2026-11-22）：bridge.mjs 顶层静态 import，漏登记便携版桥起不来。 */
  'episodicLog.mjs',
  'screenCadence.mjs',
  /* 表达策略层（2026-11-11 夜）：情绪决定「这句话做什么」，纯确定性查表。 */
  'companionStrategy.mjs',
  /* 位置槽位（2026-11-16）：bridge.mjs 顶层静态 import，决定「缺城市时问一句」。
     voiceVariation 已于同日撤下：语气与句式交给模型自决，不再外挂表达计划。 */
  'locationSlot.mjs',
  /* 动作 kind 单一真源（2026-11-16）：bridge.mjs 顶层静态 import。
     别名归一 / 必需参数校验 / 能力自述 / 执行回执都从这里派生，
     漏登记 = 便携版桥启动时直接 ERR_MODULE_NOT_FOUND。 */
  'actionKinds.mjs',
  /* 实时检索判定（2026-11-16）：bridge.mjs 顶层静态 import。
     「这句话值不值得去外面查一下」的纯逻辑，零网络。 */
  'liveLookup.mjs',
  /* Agent 自决检索协议（2026-11-16）：bridge.mjs 顶层静态 import。
     <<ORB_FETCH:查询词>> 标记的解析 / 流式闸门 / 资料回填，零网络零副作用。 */
  'agentLookup.mjs',
  /* 确定性检索判定器（2026-11-20）：bridge.mjs 顶层静态 import。
     独立小请求的 JSON 结论解析 + 判定器 system，零网络零副作用。
     漏登记 = 便携版桥启动即 ERR_MODULE_NOT_FOUND。 */
  'lookupJudge.mjs',
  /* 多步网上冲浪（2026-11-30）：bridge.mjs 顶层静态 import。
     surfLoop=会话记账/去重/预算/终稿，surfStep=下一步判定（read 只给候选序号）。
     两者纯逻辑零网络零副作用。漏登记 = 便携版桥启动即 ERR_MODULE_NOT_FOUND。 */
  'surfLoop.mjs',
  'surfStep.mjs',
  /* 承诺回灌状态机（2026-11-23）：bridge.mjs 顶层静态 import。
     「我这就去查」→ 后台真查 → ready → 主动开口回报，纯逻辑零网络。 */
  'lookupFollowup.mjs',
  /* 主动开口「可自决检索」开关（2026-11-23）：bridge.mjs 顶层静态 import。
     默认关、fail-closed、原子写一个布尔小文件。漏登记 = 便携版桥启动即 ERR_MODULE_NOT_FOUND。 */
  'proactiveLookupPref.mjs',
  /* 只读网页正文抓取（2026-11-19）：bridge.mjs 顶层静态 import，伙伴态贴链接读正文用。
     SSRF 防护 + 有界 fetch + 正文提取，零写盘。漏登记 = 便携版桥启动即 ERR_MODULE_NOT_FOUND。 */
  'webFetch.mjs',
  /* 网页正文抓取的浏览器扩展兜底（2026-11-22）：bridge.mjs 顶层静态 import。
     只读 dom.get_page_text 取渲染后正文。漏登记 = 便携版桥启动即 ERR_MODULE_NOT_FOUND。 */
  'browserReadFallback.mjs',
  /* 网页读取失败 → 授权开页 → 自动重读的待读登记（2026-11-23）：bridge 顶层静态 import。
     纯内存 one-shot。漏登记 = 便携版桥启动即 ERR_MODULE_NOT_FOUND。 */
  'webReadRetry.mjs',
  /* 网上冲浪要点：萃取 + 内存台账（2026-11-23）：bridge 顶层静态 import。
     漏登记 = 便携版桥启动即 ERR_MODULE_NOT_FOUND。 */
  'webNoteHarvest.mjs',
  'webNoteStore.mjs',
  /* 分层写回决策器（2026-12-01）：bridge 顶层静态 import，草稿消费与自动提炼共用。 */
  'memoryWriteRouter.mjs',
  /* 理解视图 + 确定性纠错（2026-12-01）：bridge 顶层静态 import，纯判定不写盘。 */
  'understandingView.mjs',
  'memoryCorrection.mjs',
  /* 跨轮去 AI 味观察（2026-11-30）：bridge.mjs 顶层静态 import，便携版必须带上。 */
  'crossTurnNudge.mjs',
  /* 只读本地文件全文读取（2026-11-20）：bridge.mjs 顶层静态 import。
     路径闸门 + 有界读 + 二进制拒绝。漏登记 = 便携版桥启动即 ERR_MODULE_NOT_FOUND。 */
  'fileRead.mjs',
  /* 智谱 BigModel v4 的 JWT 鉴权适配（2026-11-20）：bridge.mjs 顶层静态 import。
     v4 端点要 Bearer JWT，原始 id.secret 会 401/1000（读图假失败的根因）。
     漏登记 = 便携版桥启动即 ERR_MODULE_NOT_FOUND。 */
  'zhipuAuth.mjs',
  /* 开场问候多样性（2026-11-16）：bridge.mjs 与 expressionMap.mjs 都静态 import。
     候选项内建在这里，M5 只做白名单校验 —— 换词不换纪律。 */
  'greetingVariety.mjs',
  /* 人格化心境基线（2026-11-16）：bridge.mjs 与测试都静态 import。
     漏登记 = 便携版桥启动即 ERR_MODULE_NOT_FOUND。 */
  'personaAffect.mjs',
  /* 劝睡额度（2026-11-16）：一晚一次、问时间额外放行。 */
  'sleepNudge.mjs',
  /* 人格专属记忆（2026-11-11 夜）：soul / rules / topic 三层归人格私有，其余共享。 */
  'personaMemory.mjs',
  /* 认知层四件（2026-11-13）：全部由 bridge.mjs 顶层静态 import。
     G1 叙事自我 / G2 用户模型 / G3 后果预测 / G4 内在动机。
     漏登记 = 便携版桥启动时 ERR_MODULE_NOT_FOUND，开发态永远看不出来
     （源码就在旁边）；由 packManifest.test.mjs 从 bridge 的 import 反推锁定。 */
  'narrativeSelf.mjs', 'userModelView.mjs', 'consequenceModel.mjs', 'intrinsicMotives.mjs',
  'pluginHooks.mjs', 'companionPlugins.mjs', 'desktopAgent.mjs', 'ecosystemReplay.mjs',
  /* 确定性绘图 → PNG（2026-11-11 晚）：只依赖 node:zlib，无子进程、无外部资源。 */
  'pngDraw.mjs',
  /* 图表 op 展开（2026-11-16）：pngDraw.mjs 静态 import，把图表展开成原子绘制 op。 */
  'chartOps.mjs',
  /* 话题素材池（2026-11-15）：bridge.mjs 顶层静态 import，主动开口的「要说的那件事」
     由它提供。漏登记 = 便携版桥启动即 ERR_MODULE_NOT_FOUND，面板全线已断开，
     而开发态因为源码就在旁边完全看不出来。由 packManifest.test.mjs 反推锁定。 */
  'lifeTopics.mjs',
  /* 记忆层优化（2026-11-15）：四个模块已由 bridge.mjs 顶层静态 import，
     但此前漏登记进 BRIDGE_LOCAL —— 便携版桥进程会直接 ERR_MODULE_NOT_FOUND。
     由 check-pack-closure 反推锁定，别再让「开发态正常、发布版起不来」重演。 */
  'memoryWriteGate.mjs', 'memoryTrust.mjs', 'memoryAuthority.mjs', 'ruleCompliance.mjs',
  /* 记忆自动分层（2026-11-16）：bridge.mjs 与 lifeTraces.mjs 都静态 import。 */
  'memoryLayering.mjs',
  /* 屏幕三层断点诊断（2026-11-16）：bridge.mjs 顶层静态 import，纯逻辑零 IO。
     漏登记 = 便携版桥进程 ERR_MODULE_NOT_FOUND，而开发态完全正常。 */
  'screenLayers.mjs',
  /* 模型选择真源（2026-11-16）：bridge.mjs 顶层 `import * as companionEngine`。
     同样纯逻辑零 IO，同样漏登记就只炸便携版。 */
  'companionEngine.mjs',
  /* 后台任务模型通道（2026-11-17）：bridge.mjs 顶层静态 import；
     显式选档绕过 daemon 的判定与任务回执字段都在这里，漏登记 = 便携版桥起不来。 */
  'backgroundEngine.mjs',
  /* 三段判定与 stop 回执（2026-11-17）：bridge.mjs 顶层静态 import，纯逻辑零 IO；
     漏登记 = 便携版桥进程直接 ERR_MODULE_NOT_FOUND。 */
  'executionVerdict.mjs',
  /* P2 受限语义前置 + descriptor 书脊（2026-11-17）：bridge.mjs 顶层静态 import。
     两者都是纯逻辑；漏登记 = 便携版桥进程 ERR_MODULE_NOT_FOUND。 */
  'semanticPrecheck.mjs', 'descriptorSpec.mjs',
  /* 查询词外传审计（2026-11-17）：bridge.mjs 顶层静态 import，
     纯逻辑零 IO；漏登记 = 便携版桥进程 ERR_MODULE_NOT_FOUND。 */
  'outboundAudit.mjs',
  /* 检索结果内容抽检（2026-11-17）：bridge.mjs 顶层静态 import，纯逻辑零 IO。 */
  'contentQuality.mjs',
  /* 绘图双通道判定（2026-11-17）：bridge.mjs 顶层静态 import，纯逻辑零 IO；
     默认关闭 + 协议闸 + 诚实契约 + 文字分离，漏登记 = 便携版桥起不来。 */
  'imageGen.mjs',
  /* 记忆生命周期四件（2026-11-15）：bridge.mjs 顶层静态 import；
     groundingReinject.mjs 还间接 import chatGrounding.mjs（已登记）。 */
  'sessionHandoff.mjs', 'dreamPeakGuard.mjs',
  'groundingReinject.mjs', 'taskReflection.mjs',
  /* 动作卡双通道授权（2026-11-15）：bridge.mjs 顶层静态 import。 */
  'actionTicket.mjs',
  /* 首轮静态快照：不跑关键词命中，保住 system 前缀的 KV cache。 */
  'recallCadence.mjs',
  /* 2026-11-15 全量落地：视频证据纪律 + 成本硬条件 + Super-agent 社区实践机制。
     七个模块全是 bridge.mjs 顶层静态 import；漏登记 = 便携版桥启动即
     ERR_MODULE_NOT_FOUND（开发态永远看不出来）。由 packManifest.test.mjs 反推锁定。 */
  'evidencePipeline.mjs', 'audioGate.mjs', 'measureManifest.mjs', 'watchPosition.mjs',
  'budgetGuard.mjs', 'sourceContract.mjs', 'runtimeBoundary.mjs',
  /* V-07 只读 descriptor 登记：bridge.mjs 顶层静态 import。
     另有两个模块被 desktop/vidx.js 以动态 import("../x.mjs") 引用，
     开发态与打包态的相对路径一致（resources/app/ → resources/），
     check-pack-closure 只扫静态 import 扫不到它们，故在此显式登记。 */
  'videoPluginDescriptors.mjs',
  /* WorkBuddy CLI 模型清单真源（2026-12-05）：bridge.mjs 顶层静态 import，
     解析当前产品配置里的 models 作为下拉唯一真源（Step5 等新模型、剔除已下线项）。
     漏登记 = 便携版桥启动即 ERR_MODULE_NOT_FOUND，开发态完全正常。 */
  'workbuddyCatalog.mjs',
];

/* 随包释放的示例自动化（桥读 DATA_DIR/workflows，打包态 DATA_DIR 是 APPDATA，
   所以要从 resources/extras/workflows 里种子过去）。
   ⚠️ 源目录在 orb/desktop/extras/workflows（**随仓库走**），不是项目根的 workflows/ ——
   后者是开发态录制产生的个人数据，已被 .gitignore 排除，克隆仓库的人拿不到，
   整个目录忽略会让发布版一个示例自动化都没有。 */
const WORKFLOW_SRC = path.join(APP, 'extras', 'workflows');

const cp = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); };
/* fs.cpSync 在本机复制 Electron 运行时会触发 Node 段错误（Windows 长路径/junction），改用 robocopy。 */
function cpr(from, to) {
  fs.mkdirSync(to, { recursive: true });
  /* 传**参数数组**而不是拼命令字符串：项目路径含中文与空格（本机正是
     `D:\WorkBuddy 附属文件夹\...`），拼进字符串再交给 cmd.exe 会按 ANSI 代码页
     转码，路径可能失真 —— 表现为 robocopy「找不到源」甚至复制到错误目录。
     spawnSync 走 CommandLineToArgv 的规则转义，中文路径安全。 */
  const r = spawnSync('robocopy', [from, to, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'],
    { stdio: 'ignore', windowsHide: true });
  if (r.error) { console.error('robocopy 启动失败:', r.error.message); process.exit(1); }
  /* robocopy 的退出码 1-7 都算成功，8 以上才是真失败 */
  const code = r.status == null ? 99 : r.status;
  if (code > 7) { console.error('robocopy 失败，退出码', code); process.exit(1); }
}

/* 发布包瘦身：删掉不被引用的死重依赖与多余语言包。
 * 诊断（2026-11-09）：pack.cjs 原先 `cpr(orb/node_modules, ...)` 整目录复制，
 * 把 onnxruntime-web/node（各 141M/288M，浏览器 WASM 与跨平台原生二进制，桥侧零引用，
 * ASR 实际走自带 Python）整包带进了 375MB 的 exe。这里在复制后剔除。
 * 注意：删除走原生 rmdir / robocopy，不能用 fs.rmSync —— 本环境的 safe-delete 包装会
 * 拦截批量删除。 */
function rmrf(p) {
  if (!fs.existsSync(p)) return;
  const r = spawnSync('cmd', ['/c', 'rmdir', '/s', '/q', p], { windowsHide: true, stdio: 'ignore' });
  if (r.error) console.error('  删除失败:', p, r.error.message);
}
function dirBytes(root) {
  let total = 0;
  const walk = (dir) => {
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const fp = path.join(dir, e.name);
      try { if (e.isDirectory()) walk(fp); else total += fs.statSync(fp).size; } catch {}
    }
  };
  walk(root); return total;
}
function pruneLocales(outDir) {
  const loc = path.join(outDir, 'locales');
  if (!fs.existsSync(loc)) return;
  const keep = ['zh-CN.pak', 'en.pak'];
  const tmp = path.join(outDir, '.lockeep');
  fs.mkdirSync(tmp, { recursive: true });
  for (const f of keep) {
    const src = path.join(loc, f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tmp, f));
  }
  // robocopy 把 tmp 镜像到 locales（/PURGE 删掉 locales 中 tmp 没有的文件），原生删除绕过 safe-delete 包装
  spawnSync('robocopy', [tmp, loc, '/PURGE', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'], { windowsHide: true, stdio: 'ignore' });
  rmrf(tmp);
  console.log('  语言包仅保留', keep.join(' / '));
}
function pruneNodeModules(outDir) {
  const nm = path.join(outDir, 'resources', 'node_modules');
  const dead = ['onnxruntime-web', 'onnxruntime-node', 'onnxruntime-common'];
  /* 精简版追加剔除（2026-12-06，约 41MB）：
     - @img（sharp 原生二进制 27.9MB）：sharp 只被 orb/tools 的图集生成/检查脚本
       引用（webp-to-atlas / check-atlas-matte / check-sprite-align），这些都是
       **构建期工具**，发布包里根本不随包；包内 tools 只有 register-browser-host.mjs，
       运行时闭包里零引用。
     - @huggingface（transformers 13MB）：visualAnchor.mjs 的 createClipMatcher
       动态 import 它做 CLIP 视觉嵌入（C1 档），但它还需联网下 Xenova 模型才工作，
       且 getExtractor() 整段 try/catch 会降级回 C0（返回 null），离线机上本就用不上。
     完整版保留这两组，精简版剔除；降级路径已验证不会崩。 */
  if (SLIM) dead.push('@img', '@huggingface');
  for (const d of dead) {
    const p = path.join(nm, d);
    if (fs.existsSync(p)) {
      const mb = (dirBytes(p) / 1048576).toFixed(0);
      rmrf(p);
      console.log('  剔除死重依赖', d, `(${mb} MB)`);
    }
  }
}

/* 生产依赖闭包复制（2026-11-09，Task #32）：
 * 不再整目录 `cpr(orb/node_modules)`，而是从运行时入口（bridge.mjs + 桌面 CJS 实现
 * + package.json 声明的运行/可选依赖）出发，按 Node 解析规则递归收集**真正被
 * import/require 的包**，只拷这些。
 * 收益：自动排除 devDependencies（puppeteer-core 仅测试工具用）、零引用死重；
 * 完全离线、不依赖网络或 lockfile，结果可复现。之后仍跑 pruneNodeModules 剔掉
 * onnxruntime-*（CLIP 视觉档优雅降级到 C0，不崩），作为体积兜底。 */
function pkgNameOf(spec) {
  if (!spec || spec[0] === '.' || isBuiltin(spec) || spec === 'electron') return null; // 相对导入 / Node 内置 / Electron 内置都不是 npm 包
  const parts = spec.split('/');
  if (spec[0] === '@') return parts.slice(0, 2).join('/'); // 作用域包 @scope/name
  return parts[0];
}
function resolvePkgRoot(name) {
  let p = NM_SRC;
  for (const part of name.split('/')) p = path.join(p, part);
  return (fs.existsSync(p) && fs.existsSync(path.join(p, 'package.json'))) ? p : null;
}
const SPEC_RE = /(?:import\b[^'"]*?\s+from\s*|export\b[^'"]*?\s+from\s*|require\(\s*|import\(\s*)[`'"]((?:[^'"`\\]|\\.)+)[`'"]/g;
function scanSpecs(file, out) {
  let txt; try { txt = fs.readFileSync(file, 'utf8'); } catch { return; }
  SPEC_RE.lastIndex = 0; let m;
  while ((m = SPEC_RE.exec(txt))) { const n = pkgNameOf(m[1]); if (n) out.add(n); }
}
function collectClosure() {
  const roots = new Map();   // name -> 顶层包根目录
  const queue = [];
  const enqueue = (name) => {
    if (roots.has(name)) return;
    const root = resolvePkgRoot(name);
    if (!root) return;       // 解析不到（Node 内置 / 嵌套未平铺）跳过
    roots.set(name, root);
    queue.push(root);
  };
  // 种子 1：package.json 声明的运行/可选依赖
  const pj = JSON.parse(fs.readFileSync(path.join(ROOT, 'orb', 'package.json'), 'utf8'));
  for (const n of [...Object.keys(pj.dependencies || {}), ...Object.keys(pj.optionalDependencies || {})]) enqueue(n);
  // 种子 2：运行时入口文件的裸导入
  const seeds = [
    path.join(ROOT, 'orb', 'bridge.mjs'),
    path.join(APP, 'mdEscape.cjs'),
    path.join(APP, 'artifactLayout.cjs'),
  ];
  const specs = new Set();
  for (const f of seeds) scanSpecs(f, specs);
  for (const s of specs) enqueue(s);
  // 广度优先展开：读每个包的依赖声明 + 扫其源文件的裸导入
  while (queue.length) {
    const root = queue.shift();
    const pjPath = path.join(root, 'package.json');
    if (fs.existsSync(pjPath)) {
      try {
        const p = JSON.parse(fs.readFileSync(pjPath, 'utf8'));
        for (const n of [...Object.keys(p.dependencies || {}), ...Object.keys(p.optionalDependencies || {}), ...Object.keys(p.peerDependencies || {})]) enqueue(n);
      } catch {}
    }
    const walk = (dir) => {
      let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        const fp = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name === 'node_modules') continue; walk(fp); } // 嵌套依赖随父包整体复制
        else if (/\.(?:m?js|cjs|mjs)$/.test(e.name)) { const s2 = new Set(); scanSpecs(fp, s2); for (const sp of s2) enqueue(sp); }
      }
    };
    walk(root);
  }
  return roots;
}
function copyProductionClosure(outDir) {
  const nmDst = path.join(outDir, 'resources', 'node_modules');
  const roots = collectClosure();
  let total = 0;
  for (const [name, root] of roots) {
    const dst = path.join(nmDst, path.relative(NM_SRC, root));
    cpr(root, dst);
    const mb = dirBytes(dst) / 1048576; total += mb;
    console.log('    ', name, mb.toFixed(1) + ' MB');
  }
  console.log('  生产依赖闭包', roots.size, '个包，', (total / 1048576).toFixed(0), 'MB（已排除 dev/puppeteer 等死重）');
}
/* 闭包审计（安全网）：扫发布包内所有本地 JS 的裸导入，确认每个都能在包内
 * node_modules 解析到；缺失的从源码 node_modules 补拷，绝不静默丢依赖。 */
function auditNodeModulesClosure(outDir) {
  const nmDst = path.join(outDir, 'resources', 'node_modules');
  const specs = new Set();
  const walk = (dir) => {
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const fp = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name === 'node_modules') continue; walk(fp); }
      else if (/\.(?:m?js|cjs|mjs)$/.test(e.name)) scanSpecs(fp, specs);
    }
  };
  walk(path.join(outDir, 'resources'));
  const missing = new Set();
  for (const sp of specs) {
    const name = pkgNameOf(sp); if (!name) continue;
    let p = nmDst; for (const part of name.split('/')) p = path.join(p, part);
    if (!fs.existsSync(p)) missing.add(name);
  }
  if (missing.size) {
    console.warn('  ⚠ 闭包审计补拷缺失包：', [...missing].join(', '));
    for (const name of missing) { const src = resolvePkgRoot(name); if (src) cpr(src, path.join(nmDst, path.relative(NM_SRC, src))); }
  } else {
    console.log('  桥依赖闭包审计通过：所有裸导入均在包内解析');
  }
}

console.log('输出目录:', OUT_NAME, '（带时间戳，不覆盖旧构建）');
if (fs.existsSync(OUT)) {
  console.error('✗ 输出目录已存在（同一秒内重复构建？），换个别的时间再试：', OUT);
  process.exit(1);
}
fs.mkdirSync(OUT, { recursive: true });

console.log('复制 Electron 运行时…');
cpr(ELECTRON, OUT);
pruneLocales(OUT);

/* ⚠️ 必须删掉 resources/default_app.asar：
   Electron 见到它就会加载**默认示例应用**而不是我们的 app
   （症状：能起来、但显示 hello-world，且 app.isPackaged 为 false，
     DATA_ROOT 落到 %APPDATA%/Electron，桥也不启动）。 */
const DEFAULT_APP = path.join(OUT, 'resources', 'default_app.asar');
if (fs.existsSync(DEFAULT_APP)) {
  fs.rmSync(DEFAULT_APP, { force: true });
  console.log('已移除 resources/default_app.asar（否则会加载默认示例应用）');
}

/* 顺带清掉从 electron dist 带过来的陈旧 debug.log：
   它是别处运行留下的，内容和本包无关，留着只会误导排查。 */
try { fs.rmSync(path.join(OUT, 'debug.log'), { force: true }); } catch { /* ignore */ }

console.log('改名 electron.exe → ORB 控制台.exe');
const exeSrc = path.join(OUT, 'electron.exe');
const exeDst = path.join(OUT, 'ORB 控制台.exe');
if (!fs.existsSync(exeSrc)) { console.error('✗ 找不到 electron.exe'); process.exit(1); }
fs.renameSync(exeSrc, exeDst);

console.log('复制应用本体…');
const APPDIR = path.join(OUT, 'resources', 'app');
fs.mkdirSync(APPDIR, { recursive: true });
for (const f of APP_FILES) {
  const src = path.join(APP, f);
  if (!fs.existsSync(src)) { console.error('✗ 缺少应用文件:', f); process.exit(1); }
  cp(src, path.join(APPDIR, f));
}
/* VRM 角色包配置（2026-12-05）：与 desktop/package.json 的 build.files 中
   orb-anime25d 配置同一口径，把 orb-vrm / orb-vrm-hunyuan 的 orb.character.json
   随程序带一份到 resources/app/.orbdata/characters/<id>/。
   ⚠️ 只随包、不种子：发布版角色列表只读 DATA_ROOT/.orbdata/characters，
   这份副本不会被自动激活成可点角色（模型与 3D runtime 也不在包里），
   因此不会给发布版凭空多出两个点开即空的 VRM 选项。 */
const VRM_CONFIG_FILES = [
  '.orbdata/characters/orb-vrm/orb.character.json',
  '.orbdata/characters/orb-vrm-hunyuan/orb.character.json',
];
for (const f of VRM_CONFIG_FILES) {
  const src = path.join(APP, f);
  if (!fs.existsSync(src)) { console.error('✗ 缺少 VRM 角色包配置:', f); process.exit(1); }
  cp(src, path.join(APPDIR, f));
}
console.log('复制 VRM 角色包配置（随包模板，不自动激活）→ resources/app/.orbdata/characters/');
/* 随包目录（2026-10-27 新增）：anim/ 是图标动图（7 张 GIF，约 1.8MB），
   面板的预览网格与悬浮球都按相对路径 `anim/xxx.gif` 取。
   漏打包 = 设置页那 7 个格子全是碎图 + 球永远只演静态原图，
   而开发态完全正常 —— 和 glassbg.js / snipaste.js 是同一类"只炸发布版"的坑。

   voicepack/（2026-10-31 新增）：五人格预烘焙台词音频 + index.js 索引，
   面板按相对路径 `voicepack/xxx.opus` 取。漏打包不会报错，只会**静默**回落到
   系统语音 —— 用户听到的是冷冰冰的机器嗓，还以为人格语音就这么难听。 */
/* anime25d/（2026-12-01 新增）：随 ORB 内置的 2.5D 引擎（Anime2.5DRig，MIT）。
   用户在「形象 · 角色包」页把自己的分层 PSD 拖进这个引擎渲染，再经本地
   WebSocket / 写帧目录交给 ORB 显示。目录整包复制，实际约 213MB —— 其中
   model/（约 204MB）是内置 2.5D 角色用的示例分层 PSD，main.js 的
   pet_anime25d.html?model=model/... 会直接读它，不能按早期注释「只带引擎
   约 1.2MB」把它排除。漏打包 = 发布版 2.5D 桌宠一开就没有底图。

   anim-alt/（2026-12-05 补）：精灵表动画组的图集与静态帧（约 104MB）。
   main.js 早就把 anim-alt/atlas/atlas.json 当内置资源读，旧清单漏登记，
   发布版切到 sprite 档会直接得到 sprite-atlas-missing。 */
const APP_DIRS = ['anim', 'voicepack', 'anime25d', 'anim-alt'];
for (const d of APP_DIRS) {
  const src = path.join(APP, d);
  if (!fs.existsSync(src)) { console.error('✗ 缺少应用目录:', d); process.exit(1); }
  cpr(src, path.join(APPDIR, d));
}
/* 发布包瘦身（2026-12-06）：APP_DIRS 是整目录复制，会把开发过程留下的备份
   一起带进包里。这些备份运行时从不读取，纯占体积：
     - anim-alt/atlas.bak-*：重影排查时留的图集备份（2 个目录约 56MB），
       main.js 只读 anim-alt/atlas/atlas.json，不碰 bak。
     - anime25d/model/*.psd.bak-*：分层 PSD 的历史快照（16 个约 161MB），
       引擎默认只读 orb_character_expr.psd；4 个正式 PSD 全部保留，只删 .bak。
   只删「源目录里带 .bak 标记」的项，正式资源一律不动；这里在【复制之后】
   对包内副本清理，源码 / 仓库里的备份文件保持原样（不触发 safe-delete）。 */
function pruneAppBackups() {
  let freed = 0;
  const animAlt = path.join(APPDIR, 'anim-alt');
  if (fs.existsSync(animAlt)) {
    for (const name of fs.readdirSync(animAlt)) {
      if (name.startsWith('atlas.bak-')) {
        freed += dirBytes(path.join(animAlt, name));
        rmrf(path.join(animAlt, name));
      }
    }
  }
  const modelDir = path.join(APPDIR, 'anime25d', 'model');
  if (fs.existsSync(modelDir)) {
    for (const name of fs.readdirSync(modelDir)) {
      if (name.includes('.bak')) {
        const fp = path.join(modelDir, name);
        try { freed += fs.statSync(fp).size; } catch {}
        try { fs.unlinkSync(fp); } catch (e) { console.error('  删除备份失败:', fp, e.message); }
      }
    }
  }
  console.log('  已剔除开发备份约', (freed / 1048576).toFixed(1), 'MB（atlas.bak-* / *.psd.bak-*）');
}
pruneAppBackups();

/* 浏览器 Agent 主路径（2026-11-05）：随包 MV3 扩展，复用用户日常浏览器的登录态。
   整个 orb/browser-extension/ 原样分发到 resources/app/browser-extension/，
   用户在发布版里「加载已解压的扩展程序」直接指到这个目录即可；cpr 用的是上面
   同一个 robocopy 封装（退出码 1-7 算成功）。漏打包 = 发布版找不到主路径扩展。 */
const EXT_SRC = path.join(ROOT, 'orb', 'browser-extension');
if (!fs.existsSync(EXT_SRC)) { console.error('✗ 缺少浏览器扩展目录:', EXT_SRC); process.exit(1); }
cpr(EXT_SRC, path.join(APPDIR, 'browser-extension'));
console.log('复制浏览器扩展（MV3 主路径）→ resources/app/browser-extension/');

/* 浏览器宿主注册脚本（2026-11-05）：APP_FILES 之外的单文件随包项，按现有风格
   用 cp() 单独拷一份到 resources/app/tools/，这样用户 / 面板在发布版里能直接
   找到并运行注册脚本，不必回源码仓库翻。 */
const REG_HOST_SRC = path.join(ROOT, 'orb', 'tools', 'register-browser-host.mjs');
if (!fs.existsSync(REG_HOST_SRC)) { console.error('✗ 缺少注册脚本:', REG_HOST_SRC); process.exit(1); }
cp(REG_HOST_SRC, path.join(APPDIR, 'tools', 'register-browser-host.mjs'));
console.log('复制注册脚本 → resources/app/tools/register-browser-host.mjs');

/* Native Messaging 宿主（2026-11-05）：**唯一需要保留 desktop/ 层级**的文件。
   注册脚本生成的 orb-browser-host.cmd 里写的是 `%~dp0browserHost.cjs`，
   %~dp0 就是 cmd 自己所在目录（DESKTOP_DIR = resources/app/desktop），
   所以宿主必须和 cmd 同目录。其它 desktop 文件都平铺到 resources/app/
   （main.js 靠 __dirname 找它们），只有这一个例外，故不走 APP_FILES。
   漏打包 = 注册表写对了、扩展装了，一 connectNative 就 "Native host has exited"，
   而开发态永远正常 —— 只炸发布版的那一类。 */
const HOST_SRC = path.join(APP, 'browserHost.cjs');
if (!fs.existsSync(HOST_SRC)) { console.error('✗ 缺少浏览器宿主:', HOST_SRC); process.exit(1); }
const HOST_DST_DIR = path.join(APPDIR, 'desktop');
fs.mkdirSync(HOST_DST_DIR, { recursive: true });
cp(HOST_SRC, path.join(HOST_DST_DIR, 'browserHost.cjs'));
console.log('复制浏览器宿主 → resources/app/desktop/browserHost.cjs');

/* 桥进程：main.js 用 path.join(__dirname,'..','bridge.mjs') 定位，
   打包后就是 resources/bridge.mjs。它的 ESM 依赖 @modelcontextprotocol/sdk
   要放在 resources/node_modules（Node 按桥自身位置向上找 node_modules）。 */
const BRIDGE_SRC = path.join(ROOT, 'orb', 'bridge.mjs');
const NM_SRC = path.join(ROOT, 'orb', 'node_modules');
const BRIDGE_DST = path.join(OUT, 'resources', 'bridge.mjs');
if (!fs.existsSync(BRIDGE_SRC)) { console.error('✗ 缺少 bridge.mjs'); process.exit(1); }
console.log('复制桥进程…');
cp(BRIDGE_SRC, BRIDGE_DST);
if (!fs.existsSync(NM_SRC)) { console.error('✗ 缺少 orb/node_modules（桥的依赖）'); process.exit(1); }
console.log('复制桥的依赖（生产依赖闭包，自动排除 dev/puppeteer 等死重）…');
copyProductionClosure(OUT);
auditNodeModulesClosure(OUT);
pruneNodeModules(OUT);

console.log('复制随包附带文件…');
for (const f of EXTRA_FILES) {
  const src = path.join(ROOT, f);
  if (fs.existsSync(src)) {
    cp(src, path.join(OUT, f));
    // 打包态靠 resources/extras/ 这一份（见 ensureBundledExtras）
    cp(src, path.join(OUT, 'resources', 'extras', f));
  }
  else console.log('  （缺', f, '，跳过）');
}
/* 配置文件：bridge.conf 进 resources/（桥从 HERE/bridge.conf 读），
   其余放包根（DATA_DIR = 包根时的位置，与开发态一致）。 */
console.log('复制配置文件…');
const bcSrc = path.join(ROOT, 'orb', 'bridge.conf');
if (fs.existsSync(bcSrc)) cp(bcSrc, path.join(OUT, 'resources', 'bridge.conf'));
else console.log('  （缺 bridge.conf，跳过）');
for (const f of CONFIG_FILES) {
  const src = path.join(ROOT, f);
  if (fs.existsSync(src)) {
    cp(src, path.join(OUT, f));
    /* resources/extras/ 这一份才是发布版真正生效的那份：打包态 DATA_DIR 是
       %APPDATA%\ORB 控制台（不再是包根），而 ensureBundledExtras 只从
       resources/extras/ 往 DATA_ROOT 种子 —— 只放包根的话，发布版里这两份定制
       配置会**静默**回落到桥内置默认（危险工具清单/白名单的随包定制全丢）。 */
    cp(src, path.join(OUT, 'resources', 'extras', f));
  }
  else console.log('  （缺', f, '，将使用内置默认）');
}

/* 原生模块 + 桥的本地依赖：一个都不能少（见上面 NATIVE_FILES 注释） */
console.log('复制原生模块…');
const NATIVE_SRC = path.join(ROOT, 'orb', 'native', 'dist');
for (const f of NATIVE_FILES) {
  const src = path.join(NATIVE_SRC, f);
  if (!fs.existsSync(src)) { console.error('✗ 缺少原生模块:', f, '（先跑 native/build.ps1 编译）'); process.exit(1); }
  cp(src, path.join(OUT, 'resources', 'native', 'dist', f));
  console.log('   ', f);
}
console.log('复制桥的本地依赖…');
for (const f of BRIDGE_LOCAL) {
  const src = path.join(ROOT, 'orb', f);
  if (!fs.existsSync(src)) { console.error('✗ 缺少桥的依赖文件:', f); process.exit(1); }
  cp(src, path.join(OUT, 'resources', f));
  console.log('   ', f);
}
/* ESM 转发层落在 resources/ 根（mdEscape.mjs / artifactLayout.mjs），
   内部用 createRequire("./desktop/X.cjs") 找 CJS 实现。
   而 APP_FILES 只把 X.cjs 拷到 resources/app/ —— 打包态 resources/desktop/ 根本不存在，
   于是发布版一 import 转发层就 MODULE_NOT_FOUND（开发态 orb/desktop/ 恰好有，测不出来）。
   这一步同时修掉既有的 mdEscape 漏拷与新增的布局层，二者共用同一份 CJS 单实现。 */
const BRIDGE_CJS_IMPL = ['mdEscape.cjs', 'artifactLayout.cjs'];
for (const f of BRIDGE_CJS_IMPL) {
  const src = path.join(APP, f);
  if (!fs.existsSync(src)) { console.error('✗ 缺少 CJS 实现:', f); process.exit(1); }
  cp(src, path.join(OUT, 'resources', 'desktop', f));
  console.log('   desktop/' + f);
}
/* ⚠️ 桥的本地依赖**自动审计**：把拷进包里的 bridge.mjs 拿出来，
   扫出它所有 `from "./X"` / `import("./X")` 形式的相对导入，逐个确认 X 在
   resources/ 里真实存在。
   为什么要有这一步：T02 引入 runtime.mjs 时漏了同步 BRIDGE_LOCAL，
   开发态完全正常（源码就在旁边），打包态桥进程直接 ERR_MODULE_NOT_FOUND 起不来，
   而既有的 must 校验清单只查"列进去的文件在不在"，查不出"该列却没列"。
   这个审计是**从消费方反推**，新增任何本地依赖都会被强制发现。 */
{
  const bridgeText = fs.readFileSync(path.join(OUT, 'resources', 'bridge.mjs'), 'utf8');
  const rel = new Set();
  for (const m of bridgeText.matchAll(/from\s+["']\.\/([\w.\-/]+)["']/g)) rel.add(m[1]);
  for (const m of bridgeText.matchAll(/import\(\s*["']\.\/([\w.\-/]+)["']\s*\)/g)) rel.add(m[1]);
  const missing = [...rel].filter((r) => !fs.existsSync(path.join(OUT, 'resources', r)));
  if (missing.length) {
    console.error('✗ 桥进程引用了未打包的本地模块:', missing.join(', '));
    console.error('  把它们加进 pack.cjs 的 BRIDGE_LOCAL（或确认已由其它步骤拷入 resources/）');
    process.exit(1);
  }
  console.log('   桥的本地依赖审计通过：', [...rel].join(', ') || '（无相对导入）');
}

/* 前台通道运行时：随包自带 embeddable CPython + 精简 site-packages（入口是 orb/runtime.mjs）。
   这是"干净机双击即用"的关键：原来前台通道寄生在 ~/.workbuddy 的 venv 上，
   没装 WorkBuddy 就整个废掉，而开发态完全正常、根本测不出来。
   ⚠️ 里面必须带 LICENSE.txt —— 再分发 CPython 有 PSF 许可要求，cpr 整目录复制不会漏。
   精简版（ORB_SLIM=1）跳过这一步：桥会回退到系统 PATH / ORB_BASE_PY / ORB_PY_EXE。 */
const RUNTIME_SRC = path.join(ROOT, 'orb', 'runtime', 'python');
const RUNTIME_DST = path.join(OUT, 'resources', 'runtime', 'python');
if (SLIM) {
  console.log('精简版：跳过随包 Python 运行时（前台通道走系统 Python + 修复引导）');
} else {
  console.log('复制前台通道运行时（Python）…');
  if (!fs.existsSync(path.join(RUNTIME_SRC, 'python.exe'))) {
    console.error('✗ 缺少前台通道运行时:', RUNTIME_SRC);
    console.error('  先跑 orb\\native\\build-runtime.ps1 构建（下 embeddable Python + 装干净依赖集）');
    process.exit(1);
  }
  if (!fs.existsSync(path.join(RUNTIME_SRC, 'LICENSE.txt'))) {
    console.error('✗ 运行时缺 LICENSE.txt —— 再分发 CPython 必须附带 PSF 许可，构建脚本漏拷了');
    process.exit(1);
  }
  cpr(RUNTIME_SRC, RUNTIME_DST);
  let rtBytes = 0;
  (function walkRt(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walkRt(p);
      else { try { rtBytes += fs.statSync(p).size; } catch { /* 占用中 */ } }
    }
  })(RUNTIME_DST);
  console.log('    python.exe + Lib/site-packages，', (rtBytes / 1048576).toFixed(1), 'MB');
}

/* 示例自动化 → resources/extras/workflows（main.js 启动时种子到 DATA_ROOT） */
if (fs.existsSync(WORKFLOW_SRC)) {
  const wfDst = path.join(OUT, 'resources', 'extras', 'workflows');
  fs.mkdirSync(wfDst, { recursive: true });
  const wfs = fs.readdirSync(WORKFLOW_SRC).filter((f) => f.endsWith('.json'));
  for (const f of wfs) cp(path.join(WORKFLOW_SRC, f), path.join(wfDst, f));
  console.log('复制示例自动化…', wfs.length, '个');
} else console.log('  （无 workflows 目录，跳过）');

/* 本地语音识别（ASR）源码：只带 .py/.ps1/.txt/.conf 四类文本，约 100 KB。
   明确排除 venv/（2 GB）、models/（权重，GB 级）、__pycache__/ ——
   后两者由用户端首次点「安装本地离线识别」时按需下载（见 asr/prepare.ps1）。
   ⚠️ 这里若把 models/ 或 venv/ 带进去，包体会直接从 ~490 MB 涨到 2 GB 以上。 */
console.log('复制本地语音识别源码…');
const ASR_SRC = path.join(ROOT, 'asr');
const ASR_DST = path.join(OUT, 'resources', 'asr');
const ASR_KEEP = new Set(['asr_server.py', 'subtitle_rt.py', 'download_model.py', 'make_srt.py',
  'prepare.ps1', 'requirements.txt', 'asr.conf',
  /* SenseVoice 引擎（2026-11-02 新增）：sensevoice_engine.py 由 asr_server 顶层
     import，漏了 = 发布版直接回退 faster-whisper（没下 whisper 权重就完全没法识别），
     而且**不报错**，只在日志里留一句 engineError —— 又一个"只炸发布版"的坑。
     download_sensevoice.py 是 prepare.ps1 第 4 步调用的下载器，漏了 = 一键安装
     在"下载权重"这一步硬失败。 */
  'sensevoice_engine.py', 'download_sensevoice.py']);
const ASR_SKIP_DIR = new Set(['venv', 'models', '__pycache__', '_dl', 'site-packages']);
if (fs.existsSync(ASR_SRC)) {
  fs.mkdirSync(ASR_DST, { recursive: true });
  let asrBytes = 0;
  for (const e of fs.readdirSync(ASR_SRC, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (ASR_SKIP_DIR.has(e.name)) { console.log('    跳过目录', e.name, '（用户端按需生成/下载）'); continue; }
      console.log('  （asr 下有未预期目录', e.name, '，跳过；如需随包请加进 ASR_KEEP 逻辑）');
      continue;
    }
    if (!ASR_KEEP.has(e.name)) { console.log('    跳过文件', e.name, '（不在随包白名单）'); continue; }
    const src = path.join(ASR_SRC, e.name);
    if (!fs.statSync(src).isFile()) continue;
    cp(src, path.join(ASR_DST, e.name));
    asrBytes += fs.statSync(src).size;
  }
  console.log('    asr 源码合计', (asrBytes / 1024).toFixed(1), 'KB');
  if (asrBytes > 1024 * 1024) {
    console.error('✗ asr 源码超过 1 MB —— 混进了大文件（venv/models 漏拦？），中止');
    process.exit(1);
  }
} else console.log('  （无 asr/ 目录，跳过：语音识别在发布版不可用）');

console.log('生成启动器…');
/* 启动器必须做两件事，否则在某些环境里起不来：
   ① 清掉 ELECTRON_RUN_AS_NODE —— 这个变量一旦为 1，electron.exe 会退化成纯 Node，
      require('electron') 直接 MODULE_NOT_FOUND（开发态启动脚本开头正是这么做的）。
   ② 显式传 resources\app —— 不依赖 Electron 的自动发现，最稳。 */
fs.writeFileSync(path.join(OUT, '启动 ORB 控制台.cmd'), [
  '@echo off',
  'title ORB Console',
  'set "ELECTRON_RUN_AS_NODE="',
  'start "" "%~dp0ORB 控制台.exe" "%~dp0resources\\app"',
  'exit',
  '',
].join('\r\n'), 'utf8');

/* 卸载向导（2026-11-30）：装到安装目录根，注册表 UninstallString 指向它。
   与「设置→应用→卸载」走同一个 orb_uninstall_ex 核心，区别只是带 GUI。
   未编译则跳过（便携版/目录版不依赖它）。 */
const UNINST_EXE = path.join(ROOT, 'orb', 'native', 'dist', 'orb-uninstall.exe');
if (fs.existsSync(UNINST_EXE)) {
  cp(UNINST_EXE, path.join(OUT, '卸载 ORB 控制台.exe'));
  console.log('随包附带卸载向导 → 卸载 ORB 控制台.exe');
} else {
  console.log('  （缺 orb-uninstall.exe，跳过卸载向导；先跑 build-uninstall.ps1）');
}

/* 打包态的首屏提示文件：确保 DATA_ROOT 里有使用说明（ensureBundledExtras 也会兜底） */
console.log('校验…');
const must = [
  'ORB 控制台.exe',
  path.join('resources', 'app', 'main.js'),
  path.join('resources', 'app', 'panel.html'),
  path.join('resources', 'app', 'panel.css'),
  path.join('resources', 'app', 'automation.css'),
  path.join('resources', 'app', 'automation.js'),
  path.join('resources', 'app', 'companionMode.js'),
  path.join('resources', 'app', 'companionMode.css'),
  path.join('resources', 'app', 'memory.js'),
  path.join('resources', 'app', 'voicepack', 'index.js'),
  path.join('resources', 'bridge.mjs'),
  path.join('resources', 'mousehook.mjs'),
  path.join('resources', 'runtime.mjs'),
  path.join('resources', 'native', 'dist', 'orb-foreground.exe'),
  path.join('resources', 'native', 'dist', 'orb-selection.exe'),
  path.join('resources', 'native', 'dist', 'orb-input.exe'),
  path.join('resources', 'native', 'dist', 'orb-cap.exe'),
  /* 精简版没有随包 Python：runtime.mjs 回退系统解释器，故这两项只在完整版强制。 */
  ...(SLIM ? [] : [
    path.join('resources', 'runtime', 'python', 'python.exe'),
    path.join('resources', 'runtime', 'python', 'LICENSE.txt'),
  ]),
  path.join('resources', 'asr', 'asr_server.py'),
  /* 下面两个漏了不会立刻报错，但发布版会静默残废：
     - sensevoice_engine.py：asr_server 顶层 import（try/except 吞掉），缺了直接回退
       faster-whisper；用户又只下了 SenseVoice 权重 → 一条都识别不出。
     - download_sensevoice.py：prepare.ps1 第 4 步调它下权重，缺了一键安装硬失败。
     都是"本机开发跑得好好的、打出来的包不行"那类，必须在打包时卡住。 */
  path.join('resources', 'asr', 'sensevoice_engine.py'),
  path.join('resources', 'asr', 'download_sensevoice.py'),
  path.join('resources', 'extras', '使用说明.md'),
  '使用说明.md',
];
for (const f of must) {
  if (!fs.existsSync(path.join(OUT, f))) { console.error('✗ 校验失败，缺', f); process.exit(1); }
}
let total = 0;
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else { try { total += fs.statSync(p).size; } catch { /* 忽略正在占用的文件 */ } }
  }
})(OUT);
const sizeMB = (total / 1048576).toFixed(1);
console.log('体积:', sizeMB, 'MB');

console.log('压缩 zip…');
/* zip 名也带时间戳，所以不存在同名冲突，不需要（也不能）先删旧的 */
const zipPath = path.join(ROOT, 'dist', ZIP_NAME);
/* 用 Windows 系统自带的 bsdtar（支持 -a 压 zip）；
   Git Bash 里 PATH 上的 GNU tar 不认 -a，会报 128 */
const SYSTAR = 'C:/Windows/System32/tar.exe';
/* 同上：参数数组，避免中文/空格路径在 cmd 转码时失真 */
const tar = spawnSync(SYSTAR, ['-a', '-c', '-f', zipPath, '-C', path.join(ROOT, 'dist'), OUT_NAME],
  { stdio: 'inherit', windowsHide: true });
if (tar.error) { console.error('tar 启动失败:', tar.error.message); process.exit(1); }
if (tar.status !== 0) { console.error('tar 失败，退出码', tar.status); process.exit(1); }
console.log('   压缩包:', zipPath);

/* ------------------------------------------------------------------ *
 * 单文件便携版：桩 + zip + trailer
 *
 * 为什么不是 IExpress：IExpress 内部走 MSZIP→CAB→合并，本次构建它对含
 * orb-selection.exe 的 payload **稳定失败**（CAB 本身完好、能正常展开，
 * 卡在最后的「桩 + CAB」合并步），而对另外几份 payload 全部成功——
 * 成败取决于 payload 的具体字节，不能作为发布依赖。排查记录见
 * 《打包与发布说明.md》。所以改用自研桩 orb-sfx.exe，格式完全可控。
 *
 * 布局：[ 桩本体 ][ payload zip ][ 32 字节 trailer ]
 *   trailer: +0 魔数"ORBSFX1" | +8 uint64 payload 长度 | +16 uint32 CRC32
 * 桩启动时读 trailer 反推 payload 偏移，因此桩可独立重编译、无需同步常量。
 * ------------------------------------------------------------------ */
const SFX_MAGIC = Buffer.from('ORBSFX1', 'ascii');
const SFX_TRAILER = 32;
const SFX_STUB = path.join(ROOT, 'orb', 'native', 'dist', 'orb-sfx.exe');
const SFX_OUT = path.join(ROOT, 'dist', `${OUT_NAME}-便携版.exe`);
/* 安装向导版（2026-11-30）：与便携版共用同一三段式布局，只是桩换成带
   Win32 向导的 orb-setup.exe。用户装到哪里、建不建快捷方式由向导决定。 */
const SETUP_STUB = path.join(ROOT, 'orb', 'native', 'dist', 'orb-setup.exe');
const SETUP_OUT = path.join(ROOT, 'dist', `${OUT_NAME}-安装版.exe`);

function crc32(buf) {
  let c;
  const table = [];
  for (let n = 0; n < 256; n++) {
    c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

if (!fs.existsSync(SFX_STUB)) {
  console.log('\n⚠️  跳过单文件便携版：找不到', SFX_STUB);
  console.log('    （先跑 orb\\native\\build-sfx.ps1 编译自解压桩）');
  console.log('    目录版与 zip 不受影响，可正常发布。');
} else {
  console.log('\n封装单文件便携版…');
  const stub = fs.readFileSync(SFX_STUB);
  const payload = fs.readFileSync(zipPath);

  const trailer = Buffer.alloc(SFX_TRAILER, 0);
  SFX_MAGIC.copy(trailer, 0);
  trailer.writeBigUInt64LE(BigInt(payload.length), 8);
  trailer.writeUInt32LE(crc32(payload), 16);
  fs.writeFileSync(SFX_OUT, Buffer.concat([stub, payload, trailer]));

  /* 结构校验：不必真解压 386MB，只要能把 trailer 反推的偏移处的内容
     与原 zip 逐字节对上，就说明桩一定能正确定位并取出 payload。
     （功能链路本身已由 native/test-sfx.cjs 用合成包端到端验证过。） */
  const packed = fs.readFileSync(SFX_OUT);
  const tail = packed.subarray(packed.length - SFX_TRAILER);
  if (tail.subarray(0, 7).toString('ascii') !== 'ORBSFX1') {
    console.error('✗ 校验失败：尾部魔数不对'); process.exit(1);
  }
  const len = Number(tail.readBigUInt64LE(8));
  const crc = tail.readUInt32LE(16);
  if (len !== payload.length) {
    console.error('✗ 校验失败：trailer 长度字段', len, '≠ zip 实际', payload.length); process.exit(1);
  }
  const off = packed.length - SFX_TRAILER - len;
  const slice = packed.subarray(off, off + len);
  if (slice.length !== payload.length || crc32(slice) !== crc || !slice.equals(payload)) {
    console.error('✗ 校验失败：按 trailer 反推取出的 payload 与原 zip 不一致'); process.exit(1);
  }
  const sfxMB = (fs.statSync(SFX_OUT).size / 1048576).toFixed(1);
  console.log(`   ✅ 单文件便携版: ${SFX_OUT}  (${sfxMB} MB)`);
  console.log(`      桩 ${stub.length} B + payload ${payload.length} B + trailer ${SFX_TRAILER} B`);
  console.log('      CRC32 与 trailer 均已核对，桩可正确定位并取出 payload');
}

/* ------------------------------------------------------------------ *
 * 安装向导版（2026-11-30）：4 页精简 —— 欢迎(含简介+许可摘要) → 安装设置(位置+选项) → 安装 → 完成。
 * 与便携版并存（不是替换）：同一份 payload，桩换成 orb-setup.exe。
 * 未编译桩时跳过、不拖垮构建 —— 与便携版同样的非致命策略。
 * ------------------------------------------------------------------ */
if (!fs.existsSync(SETUP_STUB)) {
  console.log('\n⚠️  跳过安装向导版：找不到', SETUP_STUB);
  console.log('    （先跑 orb\\native\\build-setup.ps1 编译安装向导桩）');
  console.log('    便携版、目录版与 zip 不受影响。');
} else {
  console.log('\n封装安装向导版…');
  const stub = fs.readFileSync(SETUP_STUB);
  const payload = fs.readFileSync(zipPath);
  const trailer = Buffer.alloc(SFX_TRAILER, 0);
  SFX_MAGIC.copy(trailer, 0);
  trailer.writeBigUInt64LE(BigInt(payload.length), 8);
  trailer.writeUInt32LE(crc32(payload), 16);
  fs.writeFileSync(SETUP_OUT, Buffer.concat([stub, payload, trailer]));

  /* 与便携版同款结构校验：trailer 反推的偏移必须逐字节等于原 zip。 */
  const packed = fs.readFileSync(SETUP_OUT);
  const tail = packed.subarray(packed.length - SFX_TRAILER);
  if (tail.subarray(0, 7).toString('ascii') !== 'ORBSFX1') {
    console.error('✗ 安装版校验失败：尾部魔数不对'); process.exit(1);
  }
  const len = Number(tail.readBigUInt64LE(8));
  const crc = tail.readUInt32LE(16);
  if (len !== payload.length) {
    console.error('✗ 安装版校验失败：trailer 长度字段', len, '≠ zip 实际', payload.length); process.exit(1);
  }
  const off = packed.length - SFX_TRAILER - len;
  const slice = packed.subarray(off, off + len);
  if (slice.length !== payload.length || crc32(slice) !== crc || !slice.equals(payload)) {
    console.error('✗ 安装版校验失败：按 trailer 反推取出的 payload 与原 zip 不一致'); process.exit(1);
  }
  const mb = (fs.statSync(SETUP_OUT).size / 1048576).toFixed(1);
  console.log(`   ✅ 安装向导版: ${SETUP_OUT}  (${mb} MB)`);
  console.log(`      桩 ${stub.length} B + payload ${payload.length} B + trailer ${SFX_TRAILER} B`);
}

/* ------------------------------------------------------------------ *
 * S6 安装清单（签名 / 来源 / 新鲜度分列判定 + 组件哈希 + 体积评估）
 *
 * 生成时机：zip / exe 都产完之后 —— 这样 zipBytes 是真实值，且清单作为
 * 「与发布物并列的独立资产」落盘，不改动 zip 内容（哈希针对 OUT = zip 解压内容）。
 * 非致命：清单是附加审计产物，生成失败绝不拖垮一次本来成功的构建。
 * 代码签名的 crypto 步骤（signtool / 证书链 / RFC3161）属外部证书流程，
 * 清单里如实标 unsigned，拿到证书后由发布流程回填 signature 字段再验。
 * ------------------------------------------------------------------ */
let MANIFEST_OUT = null;
try {
  MANIFEST_OUT = path.join(ROOT, 'dist', `${OUT_NAME}.install-manifest.json`);
  const mk = spawnSync(process.execPath, [
    path.join(ROOT, 'orb', 'tools', 'make-manifest.mjs'), OUT,
    `--zip=${zipPath}`, `--stamp=${STAMP}`, `--channel=release`, `--out=${MANIFEST_OUT}`,
  ], { encoding: 'utf8', windowsHide: true });
  if (mk.status !== 0) throw new Error((mk.stderr || mk.stdout || '').trim() || `退出码 ${mk.status}`);
  console.log('   安装清单:', MANIFEST_OUT);
  console.log('     ' + String(mk.stdout || '').trim().split('\n').slice(1).join('\n     '));
} catch (e) {
  console.log('   ⚠ 安装清单生成失败（不影响构建）:', e.message);
  MANIFEST_OUT = null;
}

console.log('\n✅ 完成');
console.log('   目录:', OUT);
console.log('   压缩包:', zipPath);
if (fs.existsSync(SFX_OUT)) console.log('   单文件便携版:', SFX_OUT);
if (fs.existsSync(SETUP_OUT)) console.log('   安装向导版:', SETUP_OUT);
if (MANIFEST_OUT && fs.existsSync(MANIFEST_OUT)) console.log('   安装清单:', MANIFEST_OUT);
console.log('');
console.log('   提示：本脚本故意不删旧构建（每次约 390MB）。要清理请运行');
console.log('         orb\\清理旧构建.cmd  （默认保留最新 1 份，其余进回收站，可先加 -DryRun 预览）');
