const { contextBridge, ipcRenderer } = require("electron");

/* 事件订阅表：channel -> Map(cb -> wrapper)
 *
 * 为什么要有这张表：contextBridge 只能把包装过的函数丢给渲染层，
 * 外面拿到的是 cb 而不是 ipcRenderer 真正注册的那个 wrapper，
 * 于是没有任何办法解绑 —— 同一个回调被注册几次，事件就会触发几次。
 * 现在同一 (channel, cb) 只注册一次，并且额外暴露 off() 供显式解绑。
 */
const listeners = new Map();

const on = (channel, cb) => {
  let m = listeners.get(channel);
  if (!m) { m = new Map(); listeners.set(channel, m); }
  if (m.has(cb)) return cb;                 // 同一个回调不重复注册
  const wrapper = (_e, ...args) => cb(...args);
  m.set(cb, wrapper);
  ipcRenderer.on(channel, wrapper);
  return cb;
};

const off = (channel, cb) => {
  const m = listeners.get(channel);
  if (!m) return;
  const wrapper = m.get(cb);
  if (!wrapper) return;
  try { ipcRenderer.removeListener(channel, wrapper); } catch { /* 已解绑 */ }
  m.delete(cb);
};

contextBridge.exposeInMainWorld("orb", {
  /* 解绑：与 on() 配对使用。传的是当初传给 on() 的那个回调。 */
  off: (channel, cb) => off(channel, cb),

  /* 面板控制 */
  openPanel: () => ipcRenderer.send("panel-open"),
  /* 桌宠诊断页（pet_diag_api / pet_hybrid_verify / pet_rebuild_verify）在
     petContext 不可用时用它兜底打开面板，与 openPanel 同一条 IPC，不新开通道。 */
  petOpenPanel: () => ipcRenderer.send("panel-open"),
  closePanel: () => ipcRenderer.send("panel-close"),
  togglePanel: () => ipcRenderer.send("ball-click"),

  /* 悬浮球 */
  dragBegin: () => ipcRenderer.send("drag-begin"),
  dragEnd: () => ipcRenderer.send("drag-end"),
  contextMenu: () => ipcRenderer.send("ball-context"),
  undock: () => ipcRenderer.send("undock"),
  hover: (on) => ipcRenderer.send("hover", !!on),

  /* 状态 */
  getState: () => ipcRenderer.invoke("get-state"),
  /* 思考程度（助理 / 伙伴共用）：只写这一格，白名单在主进程收口。 */
  setThinkingLevel: (level) => ipcRenderer.invoke("set-thinking-level", level),
  /* 开机自启动（设置 → 关于 里的可选授权项）。改了系统设置，所以只走 invoke，
     返回值一定是"回读系统后的真相"，不是用户点了个什么就报什么。 */
  autoStartGet: () => ipcRenderer.invoke("autostart-get"),
  autoStartSet: (on) => ipcRenderer.invoke("autostart-set", on === true),
  getBridgeToken: () => ipcRenderer.invoke("bridge-token"),
  getVisionKey: (slot) => ipcRenderer.invoke("get-vision-key", slot),
  setVision: (patch) => ipcRenderer.invoke("set-vision", patch),
  /* 绘图模型（文生图）：enabled 默认 false，开启属显式授权。
     key 明文只在这一条通道里出现，面板拿去调 /api/companion/image-gen。 */
  getImageKey: (slot) => ipcRenderer.invoke("get-image-key", slot),
  setImage: (patch) => ipcRenderer.invoke("set-image", patch),
  /* 翻译模型（设置 › 通道 › 翻译模型）：单接口配置。key 只回掩码，
     明文由主进程写文件、桥直接读；未配置时桥跟随主线路模型。 */
  translationGet: () => ipcRenderer.invoke("translation-get"),
  translationSet: (patch) => ipcRenderer.invoke("translation-set", patch),
  translationClear: () => ipcRenderer.invoke("translation-clear"),
  /* 自定义模型（只用于人格台词生成）。key 只写不读：读回来的是掩码，
     真正的明文留在主进程写的那份文件里，由 bridge 直接读。 */
  cmGet: () => ipcRenderer.invoke("cm-get"),
  cmSet: (patch) => ipcRenderer.invoke("cm-set", patch),
  /* 清掉已配的文件（只清文件）。 */
  cmClear: () => ipcRenderer.invoke("cm-clear"),
  /* 清掉已配的文件 + 桥注册进 CLI 模型清单的条目。传 id 只删那一条。 */
  cmDel: (id) => ipcRenderer.invoke("cm-del", id),
  /* 切换「当前用哪一条」自定义模型。 */
  cmActive: (id) => ipcRenderer.invoke("cm-active", id),
  /* 设置 › 通道 › 检索工具（独立栏目）：key 只写不读，读回来的是掩码。
     明文只留在主进程，启动桥时由它注入 ORB_SEARCH_API_KEY，绝不经 HTTP。 */
  searchToolGet: () => ipcRenderer.invoke("search-tool-get"),
  searchToolSet: (patch) => ipcRenderer.invoke("search-tool-set", patch),
  searchToolClear: () => ipcRenderer.invoke("search-tool-clear"),
  /* 测试：主进程读 vault 里的 key、直接发一条真实检索；面板只拿结论，拿不到 key。 */
  searchToolTest: () => ipcRenderer.invoke("search-tool-test"),
  setVoice: (patch) => ipcRenderer.invoke("set-voice", patch),
  /* 首跑向导「已看过」标记（对应 main.js 的 set-wizard-done）。
     单独开通道而不复用 setVision：UI 标记不该混进视觉配置的写入语义。 */
  setWizardDone: (v) => ipcRenderer.invoke("set-wizard-done", v),
  asrTranscribe: (p) => ipcRenderer.invoke("asr-transcribe", p),
  ttsOnline: (p) => ipcRenderer.invoke("tts-online", p),
  /* 本地 Whisper 状态（/api/asr 代理）：voice.js 在 engine=auto 时据此选择本地/浏览器引擎 */
  asrStatus: (opt) => ipcRenderer.invoke("asr-status", opt),
  startVoice: () => ipcRenderer.send("voice-start"),
  setPin: (v) => ipcRenderer.send("pin", v),
  setAutoSelect: (v) => ipcRenderer.send("set-autoselect", v),
  /* 录屏 / 截屏「隐藏控制台」：key 只认 "rec" / "snip"（主进程侧同样只认这两个） */
  setHideConsole: (key, v) => ipcRenderer.send("set-hide-console", key, !!v),
  /* 录屏开始 / 结束时由面板驱动：主进程按偏好决定整窗隐藏还是只收面板。
     返回 { hidden } / { restored }，面板据此改提示文案。 */
  recHideConsole: (on) => ipcRenderer.invoke("rec-hide-console", !!on),
  /* 框选取词：弹覆盖层让用户拖一块区域，主进程抓屏裁剪后回 PNG 的 data URL。
     取消返回 { ok:false, cancelled:true }。 */
  /* 默认整屏取词；传 {mode:'region'} 可走旧的框选模式（覆盖层里按 R 也能切）。 */
  ocrPick: (opts) => ipcRenderer.invoke("ocr-pick", opts || {}),
  /* 「打开文件夹」键：弹系统的选文件夹对话框，返回绝对路径 */
  pickDir: () => ipcRenderer.invoke("pick-dir"),
  setHold: (v) => ipcRenderer.send("hold", !!v),
  setBusy: (v) => ipcRenderer.send("busy", !!v),
  setObserving: (v) => ipcRenderer.send("observe", !!v),
  /* 「外观 › 动效」开关：面板改完要告诉主进程，否则悬浮球那套常驻动效
     不知道用户已经不想看动效了（球的窗口自己读不到面板的 localStorage）。 */
  setMotion: (on) => ipcRenderer.send("motion", !!on),
  /* 「设置 › 个性」那份偏好（人格 / 动图 / 记忆 / TTS）。面板落 localStorage 只够
     自己用；悬浮球是独立窗口，读不到那份 localStorage，所以整份经主进程中转。
     传的是纯数据（字符串/布尔/数字），不做任何 fs 或 shell 暴露。 */
  setCharacter: (cfg) => ipcRenderer.send("character", cfg),

  /* 会话历史（落盘到 <存储根>/history/conversations.json） */
  historyLoad: () => ipcRenderer.invoke("history-load"),
  historySave: (data) => ipcRenderer.invoke("history-save", data),
  /* 会话历史右键菜单：只删列表 + 磁盘文件，不接触记忆/实体/灵魂卡/痕迹/调优层。 */
  historyDel: (id) => ipcRenderer.invoke("history-del", id),

  /* 长期文件的存储根目录：录屏 / 历史 / 截图都挂在它下面。
     注意这里不给 fs、不给 shell、也不给通用 invoke ——
     渲染层能做的只有"选目录 / 查用量 / 打开子目录"这三件具体的事。 */
  storageGet: () => ipcRenderer.invoke("storage-get"),
  storagePick: () => ipcRenderer.invoke("storage-pick"),
  storageSet: (dir) => ipcRenderer.invoke("storage-set", dir),
  storageMigrate: () => ipcRenderer.invoke("storage-migrate"),
  storageOpen: (kind) => ipcRenderer.invoke("storage-open", kind),

  /* 取词 L0：光标点取词（UIA 直读光标下那一个词，零截图 / 零 OCR / 零视觉）。
     命中返回 {ok,text}，否则 {ok:false,reason}，由面板走 OCR / 视觉兜底。 */
  uiaPick: () => ipcRenderer.invoke("uia-pick"),
  /* 屏幕观察 L0 来源：读前台窗口整篇结构化文本（UIA DocumentRange），零视觉。 */
  screenAxText: () => ipcRenderer.invoke("screen-ax-text"),
  /* 屏幕观察 L1：后台整屏 OCR（不出覆盖层、不打断用户），UIA 拿不到时用它。
     仍然只回文字，像素在主进程内转完 JPEG 就丢。 */
  screenOcrText: (opts) => ipcRenderer.invoke("screen-ocr-text", opts || {}),
  /* 感知节奏的两个观测量：距上次真实输入的毫秒数 / 前台应用 exe 与标题。
     事件驱动截屏和 per-app 缓存都靠这两个，读不到就诚实返回 ok:false。 */
  inputIdleMs: () => ipcRenderer.invoke("input-idle-ms"),
  screenAppInfo: () => ipcRenderer.invoke("screen-app-info"),

  /* 长期记忆引擎（仿 dsh-meow-memory）：检索/读写都经主进程，渲染层只拿结果。
     同样守白名单——不给 fs、不给通用 invoke。recall 用于派发任务前注入上下文。 */
  memoryRecall: (query, opts) => ipcRenderer.invoke("memory-recall", query, opts || {}),
  memoryList: (level, opts) => ipcRenderer.invoke("memory-list", level, opts || {}),
  memoryAdd: (entry) => ipcRenderer.invoke("memory-add", entry),
  memoryUpdate: (id, patch) => ipcRenderer.invoke("memory-update", id, patch),
  memoryRemove: (id) => ipcRenderer.invoke("memory-remove", id),
  memoryStats: () => ipcRenderer.invoke("memory-stats"),
  memoryCompactPlan: (level, opts) => ipcRenderer.invoke("memory-compact-plan", level, opts || {}),
  memoryArchive: (ids, meta) => ipcRenderer.invoke("memory-archive", ids, meta || {}),
  memoryPrune: (maxAgeDays) => ipcRenderer.invoke("memory-prune", maxAgeDays),



  /* 站点凭据库（设置 › 安全 › 我的站点）。
     只存「站点 + 账户 + 密码存放位置别名 credentialAlias」，密码永不落盘；密文由主进程的 safeStorage 保护。
     注意：这里**没有任何通道能读出密文或密钥**，能做的只有增删改查这四条。 */
  vaultSites: () => ipcRenderer.invoke("vault-sites"),
  vaultSiteAdd: (input) => ipcRenderer.invoke("vault-site-add", input),
  vaultSiteUpdate: (id, patch) => ipcRenderer.invoke("vault-site-update", id, patch),
  vaultSiteRemove: (id) => ipcRenderer.invoke("vault-site-remove", id),
  vaultSiteTouch: (id) => ipcRenderer.invoke("vault-site-touch", id),
  /* 看视频：运行时探测 / 安装 / 跑一次解析 / 查进度。
     渲染层拿不到 python 路径，也拿不到任何 spawn 能力 —— 只能发这四条。 */
  vidxRuntime: () => ipcRenderer.invoke("vidx-runtime"),
  vidxInstall: () => ipcRenderer.invoke("vidx-install"),
  vidxStatus: () => ipcRenderer.invoke("vidx-status"),
  vidxRun: (src) => ipcRenderer.invoke("vidx-run", src),

  /* 屏幕录制：抓流与编码在渲染进程（MediaRecorder 直出 MP4），
     主进程负责落盘收尾。capChunk 传 ArrayBuffer，不接受 base64。 */
  capSources: () => ipcRenderer.invoke("cap-sources"),
  /* 伙伴形态 · 屏幕观察（2026-11-11 晚）：抓**一帧**低分辨率缩略图就返回，
     不开视频流、不建会话、不落盘。返回 { ok, w, h, bgra(base64) }，
     渲染层转手交给桥算变化分，然后这份 buffer 就没有第二次用途了。 */
  capFrame: (opts) => ipcRenderer.invoke("cap-frame", opts || {}),
  capOpen: (opts) => ipcRenderer.invoke("cap-open", opts),
  capChunk: (sessionId, data) => ipcRenderer.invoke("cap-chunk", sessionId, data),
  capClose: (sessionId, opts) => ipcRenderer.invoke("cap-close", sessionId, opts),
  capAbort: (sessionId) => ipcRenderer.invoke("cap-abort", sessionId),

  /* 原生录屏（Stage 2）：编码在主进程起的 orb-cap.exe 里（DXGI + MF 直出 MP4），
     渲染层不碰流也不碰字节，只要三条命令式调用。失败一律回 { ok:false, error }，
     面板据此回退到上面的 MediaRecorder 链路 —— 所以这三条**不能抛**。
     刻意只开三个具名通道，不给通用 invoke（白名单一旦变成万能钥匙，
     contextIsolation 就只剩个名字了）。 */
  capNativeStart: (opts) => ipcRenderer.invoke("cap-native-start", opts),
  capNativeCmd: (cmd) => ipcRenderer.invoke("cap-native-cmd", cmd),
  capNativeStop: () => ipcRenderer.invoke("cap-native-stop"),
  /* 录制区域：弹一次全屏选区覆盖层，用户框一块 → 回 { ok, ratio, dip, phys }。
     ratio 是相对主屏的 0..1 比例（面板就这么存），phys 是换算好的物理像素矩形。
     录制时把 ratio 传回 capNativeStart —— 面板不碰 DPI 换算。 */
  capRegionPick: (opts) => ipcRenderer.invoke("cap-region-pick", opts || {}),
  /* 摄像头小框摆位：把预览从"面板内放大的小舞台"换成全屏覆盖层（真实比例）。
     回 { ok, cam:{shape,ratio,bx,by,bw,bh} }；取消回 { ok:false, cancelled:true }。
     落盘仍走 setRecCam —— 校验只有一处，别在这里再写第二套。 */
  camStageOpen: (opts) => ipcRenderer.invoke("cam-stage-open", opts || {}),
  /* 录屏期间的常驻摄像头预览小窗：录制结束 / 放弃 / 失败时显式撤下。
     与 camStageOpen 复用同一个覆盖层窗口，但 mode:"preview" 常驻、不自动关。 */
  camPreviewClose: () => ipcRenderer.invoke("cam-preview-close"),
  /* 全屏预览：同一个覆盖层通道，opts 里带 sub（字幕框）时就是"区域 + 摄像头 + 字幕"整合预览。
     回 { ok, cam, sub }；取消回 { ok:false, cancelled:true }。 */
  /* 录屏字幕框设置（位置/尺寸/款式）：与 setRecCam 同模式，一处校验落盘。 */
  setSubBox: (patch) => ipcRenderer.invoke("set-subbox", patch),
  /* 录屏字幕：对最近一次录屏转写（回 segments + 字幕框口径），校对后写回 recordings。
     两条具名通道，不暴露 fs / 通用 invoke。 */
  subTranscribe: () => ipcRenderer.invoke("sub-transcribe"),
  subSave: (payload) => ipcRenderer.invoke("sub-save", payload),
  /* 在资源管理器里定位已生成的字幕；只放行录屏目录里的 .srt/.ass/.mp4 */
  subReveal: (p) => ipcRenderer.invoke("sub-reveal", p),
  /* 读回磁盘上的 .srt/.ass：用户可能用记事本改过，烧录前必须复核一遍 */
  subRead: () => ipcRenderer.invoke("sub-read"),
  /* 可选：烧成硬字幕。主进程自己找本机 ffmpeg（不捆绑），找不到回 code:"no-ffmpeg" */
  subBurn: (payload) => ipcRenderer.invoke("sub-burn", payload),
  /* 转写后调 LLM 校对（修同音字/标点），没配模型或失败都退化为原样返回 */
  subLlmProof: () => ipcRenderer.invoke("sub-llm-proof"),

  /* 导出 PDF：桥（ELECTRON_RUN_AS_NODE=1）拿不到 printToPDF，只能回一张渲染计划，
     由面板把 plan.html 转交给主进程落地。入参只认 { html, fileName }：
     目录由主进程定（产物树 exports/），渲染层不拼任何路径。 */
  exportPdf: (payload) => ipcRenderer.invoke("artifact-render-pdf", payload),
  /* 在资源管理器里定位刚导出的文件；只放行导出目录里的文件（见主进程白名单） */
  exportReveal: (p) => ipcRenderer.invoke("artifact-reveal", p),
  /* 打开本会话的导出目录（产物树 exports/），不存在先建 */
  exportOpenDir: () => ipcRenderer.invoke("artifact-open-exports"),
  /* I-17 产物浮层：只传 artifactId，路径由主进程查表 + resolveSafe 推导。
     渲染层拿不到「打开任意文件」的入口。 */
  artifactLocate: (id) => ipcRenderer.invoke("artifact-locate", String(id || "")),
  artifactOpen: (id) => ipcRenderer.invoke("artifact-open", String(id || "")),

  /* 截屏（Snipaste）：装没装 / 唤起框选 / 首跑引导卡已读。
     唤起后截图由 Snipaste 直写 <存储根>/screenshots，字节不经过 IPC。 */
  snipDetect: () => ipcRenderer.invoke("snip-detect"),
  snipRun: () => ipcRenderer.invoke("snip-run"),
  snipGuideDone: (v) => ipcRenderer.invoke("snip-guide-done", !!v),
  /* 截屏期间别缩回：主进程盯着这次截图的目标文件，落盘/取消/超时才回这一条。
     渲染层据此决定什么时候解除面板保持（见 panel.html 的 snipHold）。 */
  onSnipDone: (cb) => on("snip-done", cb),
  /* 设置遮罩开关：主进程据此把实时字幕窗（独立置顶窗）让开，
     否则它会浮在设置卡片表面上。 */
  setSheetOpen: (v) => ipcRenderer.invoke("sheet-open", !!v),

  /* 桌面模糊背景（磨砂玻璃的"磨砂"来源）：透明窗里 backdrop-filter 采不到桌面，
     由主进程抓一张桌面实拍垫在卡片背后（窗口已 setContentProtection 排除出截图，
     抓图不含自身，故不藏窗、不闪）。want = 申报要不要（玻璃态才要），
     通道名与 recbar-preload 共用，主进程按发送窗口各记各的回传通道。 */
  glassBgWant: (on) => ipcRenderer.send("glass-bg-want", !!on),
  glassBgRefresh: () => ipcRenderer.send("glass-bg-refresh"),
  onGlassBg: (cb) => on("glass:bg", cb),

  /* 悬浮控制条联动。面板录制开始后自己会隐藏，控制键落在独立悬浮窗上，
     所以两条通道都是"转发"：面板把状态递给主进程，主进程再转给控制条；
     控制条的用户操作同样经主进程回到这里。 */
  /* 走 on() 表（与其余 20+ 条订阅同一套）：裸 ipcRenderer.on 绕开了去重与
     off()，重复注册解不掉，窗口复用（hide/show）时会叠监听。 */
  onRecCmd: (cb) => on("rec:cmd", cb),
  sendRecBarEvent: (payload) => ipcRenderer.send("rec-cmd-to-bar", payload),
  /* 控制条偏好（皮肤 / 能量条 / 描边颜色）。落盘在主进程 orb-state.json，
     由 set-rectheme 收口：一处校验、一处落盘、一处推给控制条。 */
  setRecTheme: (patch) => ipcRenderer.invoke("set-rectheme", patch),
  setRecAudio: (patch) => ipcRenderer.invoke("set-recaudio", patch),
  setRecCam: (patch) => ipcRenderer.invoke("set-reccam", patch),
  /* 实时字幕窗偏好（皮肤 + 描边色）：同一套皮肤逻辑，字幕默认深纱。 */
  setSubTheme: (patch) => ipcRenderer.invoke("set-sub-theme", patch),
  /* 主题自选（设置 › 外观）：交互键换色、极光渐变搭配、自定义主题背景图。
     图片对话框在主进程（渲染层没有 fs 权限），选完回 data URL。 */
  setThemeAccent: (patch) => ipcRenderer.invoke("set-theme-accent", patch),
  /* 主题切换时把当前主题名报给主进程，由它同步给划词工具栏等独立窗口
     （那些窗口没有自己的主题系统，靠主进程打 data-theme 才能跟随换肤）。 */
  reportTheme: (name, vars) => ipcRenderer.send("theme-changed", name, vars || null),
  pickThemeImage: () => ipcRenderer.invoke("pick-theme-image"),
  clearThemeImage: () => ipcRenderer.invoke("clear-theme-image"),
  /* 附件（加号）：引用语义 —— 选文件只回 {name,path,size}，文件不拷贝不移动，
     面板把路径拼进任务文本，Agent 凭路径自己读；缩略图另走 attach-preview
     读一张 ≤4MB 的图片 data URL。同样守白名单：不给 fs、不给通用 invoke。 */
  /* opts = { probe }：probe:false 时选完不解析（Max 模式关着时走"先发送再解析"） */
  pickAttachments: (opts) => ipcRenderer.invoke("attach-pick", opts || {}),
  attachPreview: (p) => ipcRenderer.invoke("attach-preview", p),
  /* 选完立刻解析的结果（主进程 → 面板，单次推送一批）。 */
  onAttachProbed: (cb) => on("attach-probed", cb),
  /* 手动重探：文件被改过、或首次解析超时的时候用 */
  probeAttachment: (p) => ipcRenderer.invoke("attach-probe", p),
  /* PDF 首页 → data URL（扫描件的视觉兜底，只在 Max 模式下调用） */
  pdfPage: (p) => ipcRenderer.invoke("pdf-page", p),
  /* 字幕窗皮肤推送（主进程 → 字幕窗；面板只负责发起点，不转发） */
  onSubCfg: (cb) => on("sub:cfg", cb),

  /* 剪贴板 */
  readClipboard: () => ipcRenderer.invoke("clipboard-read"),
  writeClipboard: (t) => ipcRenderer.invoke("clipboard-write", t),
  getCursor: () => ipcRenderer.invoke("cursor"),
  getBounds: () => ipcRenderer.invoke("orb-bounds"),   // 录制时排除自身窗口

  /* 外部 */
  openExternal: (url) => ipcRenderer.send("open-external", url),
  triggerReload: () => ipcRenderer.send("trigger-reload"),
  /* 重启控制台：设置 › 安全 ›「写操作人工确认」切换后，弹窗让用户确认时用。
     主进程侧 app.relaunch()+quit()，before-quit 会优雅收桥。 */
  relaunch: () => ipcRenderer.invoke("app-relaunch"),

  /* 使用说明：设置面板「关于」页的入口。
     返回布尔值，让面板能显示"打开失败"而不是假装成功。 */
  openGuide: () => ipcRenderer.invoke("open-guide"),
  openGuideDir: () => ipcRenderer.invoke("open-guide-dir"),

  /* 打开 CodeBuddy CLI 登录脚本（桌面那份，回落项目根目录）。
     设置面板「后台 Agent」里的直达入口，省得每次去桌面翻。 */
  openCliLogin: () => ipcRenderer.invoke("open-cli-login"),

  /* 划词工具条 */
  toolbarHide: () => ipcRenderer.send("toolbar-hide"),
  toolbarAction: (action, text) => ipcRenderer.send("toolbar-action", action, text),
  /* 划词「翻译」：轻量旁路，返回 { ok, text, dir } 或 { ok:false, error } */
  toolbarTranslate: (text) => ipcRenderer.invoke("toolbar-translate", String(text || "")),
  /* 工具条显示译文卡片时要改窗口尺寸（主进程侧钳死上下限） */
  toolbarResize: (w, h) => ipcRenderer.send("toolbar-resize", w, h),

  /* 实时字幕悬浮窗 */
  setSubtitle: (show) => ipcRenderer.invoke(show ? "subtitle-show" : "subtitle-hide"),
  onSubtitleLines: (cb) => on("subtitle-lines", cb),

  /* 事件 */
  onDockState: (cb) => on("dock-state", cb),
  onPanelState: (cb) => on("panel-state", cb),
  /* 面板被主进程唤出（window 'show'）：给渲染层跑「离开 ≥4 分钟再开」的问候判定，
     绕过 hide()/show() 在部分环境不触发 visibilitychange 的问题。 */
  onPanelShown: (cb) => on("panel-shown", cb),
  /* 面板收起（window 'hide'）：把「收起时刻」交给渲染层落成 lastUserOpAt，
     4 分钟间隔从真正收起起算。 */
  onPanelHidden: (cb) => on("panel-hidden", cb),
  onBusy: (cb) => on("busy", cb),
  onMotion: (cb) => on("motion", cb),
  onAvatar: (cb) => on("avatar", cb),
  /* 个性偏好与动图：`character` 是主进程归一化后的整份配置（含每张 GIF 的真实
     循环时长 gifMeta，球靠它算「只播一遍」要多久）；`recv` 是「用户刚发出一条
     任务」的瞬时信号，用来点头 —— busy 那个信号来的时候已经在思考了。 */
  onCharacter: (cb) => on("character", cb),
  onRecv: (cb) => on("recv", cb),
  /* 面板指定悬浮球播某张动图（专属行为用：傲娇害羞、温柔晚安睡觉…）。
     只传动图 id，球的播放/关停/时长逻辑都在它自己那边。 */
  onGesture: (cb) => on("gesture", cb),
  /* 角色包（2026-11-13）：用户自装的形象包。全部是数据，没有"执行"这个动作 ——
     包内只允许图片与清单，任何脚本整包拒绝（见 orb/characterPack.mjs）。 */
  characterList: () => ipcRenderer.invoke("character-list"),
  characterInstall: () => ipcRenderer.invoke("character-install"),
  characterActivate: (id) => ipcRenderer.invoke("character-activate", String(id || "")),
  characterRemove: (id) => ipcRenderer.invoke("character-remove", String(id || "")),
  characterLiveDir: (id) => ipcRenderer.invoke("character-live-dir", String(id || "")),
  characterFrame: (id) => ipcRenderer.invoke("character-frame", String(id || "")),
  characterStreamInfo: () => ipcRenderer.invoke("character-stream-info"),
  hostCapSources: () => ipcRenderer.invoke("host-cap-sources"),
  hostCapStart: (opts) => ipcRenderer.invoke("host-cap-start", opts || {}),
  hostCapStop: () => ipcRenderer.invoke("host-cap-stop"),
  hostCapStatus: () => ipcRenderer.invoke("host-cap-status"),
  hostCapChroma: (cfg) => ipcRenderer.invoke("host-cap-chroma", cfg || {}),
  vmcOscConfig: (cfg) => ipcRenderer.invoke("vmc-osc-config", cfg || {}),
  vmcOscStatus: () => ipcRenderer.invoke("vmc-osc-status"),
  vmcOscTest: () => ipcRenderer.invoke("vmc-osc-test"),
  /* 桌宠直渲（伙伴形态形象补全）：用角色包里的 Live2D 模型代替默认形象。
     pet.html 里这套 onXxx 与悬浮球完全同名，交互信号共用一份。 */
  petOpen: () => ipcRenderer.invoke("pet-open"),
  petClose: () => ipcRenderer.invoke("pet-close"),
  petConfig: () => ipcRenderer.invoke("pet-config"),
  petStatus: () => ipcRenderer.invoke("pet-status"),
  petMove: (d) => ipcRenderer.send("pet-move", d || {}),
  petToggle: () => ipcRenderer.invoke("pet-toggle"),
  /* 桌面动画组：三态互斥 q / sprite / pack。切 pack 可带角色包 id，
     一次 IPC 完成「激活包 + 切组 + 重建桌宠」，不留中间态。 */
  animGroup: () => ipcRenderer.invoke("anim-group"),
  animGroupSet: (which, packId) => ipcRenderer.invoke("anim-group-set", String(which || ""), packId ? String(packId) : ""),
  petReady: (ok) => ipcRenderer.send("pet-ready", !!ok),
  /* 鼠标租约：页面判断光标是否在角色上，持续上报续租（停报 1.5s 自动穿透）。 */
  petInteractive: (on) => ipcRenderer.send("pet-interactive", !!on),
  /* 右键角色：弹出与控制台悬浮球完全相同的操作菜单，锚在光标处。 */
  petContext: (p) => ipcRenderer.send("pet-context", p || {}),
  /* 主进程盯光标广播的窗口内局部坐标：forward 关闭后命中判定 + 视线跟随都走这里。 */
  onPetCursor: (cb) => on("pet:cursor", cb),
  /* 帧总线的推送通道：WS 推帧 / 表情状态比文件轮询更及时，球收到直接显示。 */
  onCharacterFrame: (cb) => on("character-frame", cb),
  onCharacterExpression: (cb) => on("character-expression", cb),
  /* 心境快照：主进程从 bridge 拉 affectState 后推给桌宠，驱动表情神态三层决策。 */
  onPetAffect: (cb) => on("pet-affect", cb),
  petAffectSnapshot: () => ipcRenderer.invoke("pet-affect-snapshot"),
  /* 分部位实时交互：页面只上报"摸了哪里"（白名单事件 id），不传任何数值增量。
     主进程再走 bridge 的 affect-state 白名单入口，由确定性 EFFECT 表改九维。 */
  petTouch: (payload) => ipcRenderer.send("pet-touch", payload || {}),
  /* 2026-12-05 触摸直连微表情：主进程按白名单部位推一记低强度神态，
     不经过 agent 决策（agent 可能 skip），保证每次触摸都能看见即时反应。 */
  onPetMicro: (cb) => on("pet-micro", cb),
  /* 插件市场三入口（选择文件 / 选择文件夹 / 拖入）统一走这条：`files` 是
     [{ path, b64 }]，`dryRun: true` 只校验不落盘（用来判断"这到底是不是角色包"）。 */
  characterInstallFiles: (payload) => ipcRenderer.invoke("character-install-files", payload),
  /* 面板：发出任务的瞬间报一下，让悬浮球点头。 */
  taskSent: () => ipcRenderer.send("task-sent"),
  /* 指定手势：让球播某张动图（见 onGesture）。 */
  gesture: (id) => ipcRenderer.send("gesture", id),
  /* 文本驱动表演（按回复正文，不依赖音频）：面板在拿到最终文本后把正文交给
     主进程，主进程转发给球/桌宠，由 OrbSpeech 解析情绪、口型与语义动作。 */
  speechPerformance: (payload) => ipcRenderer.send("speech-performance", payload || {}),
  /* B 线动作 DSL：控制台 LLM 现场写原语组合，主进程校验后推给桌宠执行。 */
  motionDsl: (dsl) => ipcRenderer.send("motion-dsl", dsl || {}),
  orbPrimsContext: () => ipcRenderer.invoke("orb-prims-context"),
  onOrbPrims: (cb) => on("orb-prims", cb),
  onMotionDsl: (cb) => on("motion-dsl", cb),
  /* 控制台能力状态气泡（2026-12-03）：主进程只送 {kind,text}，
     19 类图标 / 配色 / 动画都在桌宠页本地查表，零额外 token。 */
  onAvatarStatus: (cb) => on("avatar-status", cb),
  /* 面板主动上报当前能力（bridge 直连的检索 / 浏览器 / 工作流等主进程拦不到的通道）。 */
  statusBubble: (kind, text) => ipcRenderer.send("avatar-status-report", { kind, text: text || "" }),
  onPrefill: (cb) => on("prefill", cb),
  onRecordMark: (cb) => on("record-mark", cb),   // 录制时的手动打点热键
  onNotice: (cb) => on("notice", cb),
  /* 取词 L0：光标点取词命中后主进程把词推回来（零截图 / 零 OCR）。 */
  onUiaPick: (cb) => on("uia-pick", cb),
  onUiaPickEmpty: (cb) => on("uia-pick-empty", cb),
  /* 录制时的音频电平（0..100，每秒一帧）—— 设置页那两条电平条用它 */
  onCapLevel: (cb) => on("cap-level", cb),
  /* 音频驱动摇摆：主控把实时电平(0..1)与 MEE 节拍网格({bpm,beats})推给桌宠导演层。
     B 线 pet_anime25d.html 导演层消费这两个事件驱动 cam.body/angleX（保全 L.depth 视差）。 */
  onAudioLevel: (cb) => on("audio-level", cb),
  onMusicBeats: (cb) => on("music-beats", cb),
  /* 启动/停止对指定音频文件做能量分析（主进程 ffmpeg 解码算 RMS + 粗略 BPM）。
     path 省略时停止。返回 {ok, bpm} —— bpm 可交给 onMusicBeats 做精准卡点。 */
  audioSwayFile: (filePath) => ipcRenderer.invoke("audio-sway-file", filePath || null),
  /* 系统任意声音驱动摇摆：借 asr/venv 的 WASAPI loopback 常驻采系统播放音量。
     调用 audioSwayLive({}) 启动、audioSwayLive({stop:true}) 停止；{mock:true} 仅验证桥接。 */
  audioSwayLive: (opts) => ipcRenderer.invoke("audio-sway-live", opts || {}),
  /* MEE 离线精准节拍分析：分析音频文件 → 推 {bpm, beats} 给桌宠做精准卡点。
     省略路径时停止。返回 {ok, bpm, beats, duration, confidence}。 */
  audioSwayMee: (filePath) => ipcRenderer.invoke("audio-sway-mee", filePath || null),
  onPinState: (cb) => on("pin-state", cb),
  onCoordMode: (cb) => on("coord-mode", cb),
  onBorderMode: (cb) => on("border-mode", cb),
  onFocusRoute: (cb) => on("focus-route", cb),
  onSelectionText: (cb) => on("selection-text", cb),
  onVoiceStart: (cb) => on("voice-start", cb),
});
