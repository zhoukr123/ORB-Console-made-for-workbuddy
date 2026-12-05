# ORB 注册表自述（自动生成，勿手改）

> 由 `orb/tools/gen-registry-doc.mjs` 从源码结构生成。
> 要改内容请改源码；改完跑 `node orb/tools/gen-registry-doc.mjs` 重新生成。
> 单测 `test/registryDoc.test.mjs` 会校验本文件与源码一致 —— 手改会直接测挂。

## 一、桥侧模块（orb/*.mjs）

共 235 个。按文件名排序，不按重要性 —— 排序规则一旦掺入主观判断就会天天变。

**故意不记行数**：行数每次修 bug 都变，把它放进文档等于让「漂移检测」
每次提交都红一次，红到最后就没人看了。
这里只记**结构**：有哪些模块、各自对外露了什么、头部怎么自述的。
这三样只在真的增删模块或改导出时才会变 —— 那时文档确实该跟着变。

| 模块 | 它是什么 | 对外导出 |
|---|---|---|
| `actionKinds.mjs` | actionKinds.mjs — 「动作 kind」的单一真源。 | `CHANNEL` `KINDS` `KIND_ALIAS` `canExecute` `canonical` `capabilityStatement` `catalog` `missingParam` `normalizeAction` `receiptText` |
| `actionTicket.mjs` | actionTicket.mjs — 动作卡双通道授权（2026-11-15） | `CHANNEL` `CHANNEL_IDS` `CODE` `DEFAULT_TTL_MS` `MAX_ATTEMPTS` `RISK` `RISK_IDS` `batchTicketParams` `createActionTicket` `paramsHash` `stableStringify` |
| `adviceTiming.mjs` | 建议时机门（advice-timing gate）—— 治「人情未到，先敬方案」 | `LEVEL` `adviceTimingBlock` `assessAdviceTiming` `createAdviceTiming` |
| `affectAppraisal.mjs` | affectAppraisal.mjs — 对话内容 / 背景 → 白名单情绪事件（2026-11-13） | `IDLE_MS` `MAX_EVENTS_PER_TURN` `MAX_TEXT_CHARS` `MOOD_LABELS` `appraiseBackground` `appraiseText` `appraiseTurn` |
| `affectGate.mjs` | Affect Gate：只回答一个问题——「ORB 此刻该不该主动开口」。 | `DEFAULT_PROACTIVITY` `DEFAULT_SPEAK_TIER` `GATES` `SPEAK_TIERS` `SPEAK_TIER_IDS` `createAffectGate` `inferTierFromText` |
| `affectSessions.mjs` | affectSessions.mjs — 情绪按会话保存（2026-11-13 用户口径落地） | `createAffectSessions` `normalizeSessionId` |
| `affectState.mjs` | 模拟情绪状态层（simulated affect state）——「会变的心，不是一堆记忆」。 | `DENY` `DIMS` `EVENT_IDS` `FAST` `MOOD` `MOOD_ANCHOR` `MOOD_IDS` `MOOD_VALUES` `NEUTRAL_BASE` `createAffectState` `scoreOf` |
| `affectVault.mjs` | 情感域隔离 vault（构建期内建，零外部依赖）。 | `DENY` `createAffectVault` |
| `agentLookup.mjs` | agentLookup.mjs — 模型自决外界检索的受控标记协议（2026-11-16）。 | `FETCH_CLOSE` `FETCH_OPEN` `FETCH_TAG` `LOOKUP_CAPABILITY` `MAX_QUERY` `SURF_CAPABILITY` `classifyFetchPrefix` `createFetchGate` `fetchedContext` `parseFetchRequest` `stripFetchTags` |
| `anchorResolver.mjs` | anchorResolver（确定性锚定解析，可单测） | `ACTION_ERROR_CODES` `AGENT_DESKTOP_LIMITS` `ANCHORABLE` `DEGRADATION_CODES` `DEGRADE_TO` `ELEMENT_BACKENDS` `ELEMENT_REF_SCHEMA_VERSION` `REF_BINDING_ERRORS` `V13_METRICS` `V13_THRESHOLDS` `addDeltaToArgs` `bindRefVersion` `buildTreeSelector` `checkRefBinding` `classifyActionError` `classifyAgentDesktopError` `createAnchorResolver` `createTreeCache` `decideDegradation` `decideEscalation` `isSelfElectronWindow` `matchTreeNode` `normalizeElementRef` `normalizeElementRefWithBinding` `parseSnapshotTree` `preferSnapshotRef` `primaryPoint` `pruneSnapshotTree` `refBindingExtra` `resolveTreeNode` `treeFingerprint` `validateRefBinding` `verifyEffect` |
| `apiChannel.mjs` | API 通道的用户开关 —— 宿主侧**唯一**状态源。 | `USER_DISABLED` `createApiChannel` `defaultState` `normalizeState` |
| `appIntent.mjs` | 应用意图解析：静态能力表 + 查表函数，不猜、只查表。 | `APPS` `APP_COUNT` `CONFIDENCE_GATE` `DEEP_LINKS` `FORBIDDEN_SCHEMES` `LAUNCH_EVIDENCE` `appMatrix` `canDirectOpen` `deepLinkAudit` `extractKeyword` `findApp` `namedBrowser` `planClientLaunch` `registerDeepLink` `resolveAppAction` `resolveClientAction` `resolveDeepLink` `resolveWebLanding` `wantsClient` |
| `archiver.mjs` | 归档：.pending/<cid> → YYYY-MM-DD/<cid> 同卷 rename（跨卷/失败退化 copy 并记入 manifest）。 | `createArchiver` |
| `artifactLayout.mjs` | ESM 侧入口：实现只有 desktop/artifactLayout.cjs 一份，这里做转发。 | — |
| `artifactStore.mjs` | 产物登记：相对路径校验、按天 jsonl 追加、manifest 绝不存绝对路径。 | `ALLOWED_EXT` `DENIED_FILES` `createArtifactStore` |
| `artifactView.mjs` | 产物浮层的数据整形层：纯函数，零 Electron 依赖、零目录扫描。 | `MEDIA_EXTS` `PREVIEW_EXTS` `STATUSES` `STATUS_META` `dayFromTs` `inferRel` `isMedia` `isPreviewable` `productRel` `rootKeyOf` `statusOf` `truncatePreview` `viewRow` `viewRows` |
| `attachPlan.mjs` | 大附件采样计划（attachPlan）：给出"这个附件大概要花多少、怎么读才不烧穿"的确定性答案。 | `CAPS` `RATES` `kindOf` `planFor` `verdictOf` |
| `audioGate.mjs` | audioGate.mjs — 声学门 + ASR 幻觉证伪（V-03） | `CODE` `NOSPEECH_THRESHOLD` `UNIQUE_RATIO_MIN` `VERDICT` `checkOrder` `createAudioGate` `judgeSpeech` |
| `autoOutcome.mjs` | 独立结果判定（autoOutcome / OutcomeGate） | `EVIDENCE_LEVEL` `OUTCOME_SIGNALS` `REASON` `VERDICT` `buildSpec` `checkPostcondition` `isSample` `judge` `toRunStatus` |
| `autoPolicy.mjs` | 自动化升降级判据（autoPolicy） | `DEFAULT_THRESHOLDS` `MODES` `decideTransition` `evaluatePolicy` |
| `autoRetry.mjs` | 失败分类与有限重试（autoRetry） | `DEFAULT_RETRY` `RISK` `argsFingerprint` `backoffMs` `classifyRetryability` `riskOf` `shouldRetry` `stepIdemKey` |
| `autoTrace.mjs` | 逐步执行轨迹（autoTrace） | `createAutoTrace` |
| `backgroundEngine.mjs` | 后台任务模型通道判定（2026-11-17） | `CUSTOM_SENTINEL` `ENGINE` `ROUTE` `decide` `fail` `receipt` `snapshot` |
| `batchA.mjs` | 报告B §7 批次A 第 5、6 项 —— 纪律层纯函数（单一真相源）。 | `DEGRADE_CODES` `SEARCH_LIKE_KEYS` `UNTRUSTED_SOURCES` `V12_CONTRACT` `authorizeDomain` `classifyDegrade` `degradeRecord` `isPrivateHost` `isSearchLike` `isUntrustedSource` `searchExemptAudit` `structuredMarker` |
| `bridge.mjs` | ORB 桥：面板（Electron 渲染进程）与外部能力之间的唯一进出通道。 | — |
| `browserProvider.mjs` | 浏览器操控 Provider 协议：ORB 侧纯逻辑状态机。 | `BROWSER_METHODS` `BROWSER_PROTOCOL_VERSION` `createBrowserProvider` |
| `browserReadFallback.mjs` | browserReadFallback —— 网页正文抓取失败时的「本机浏览器扩展」兜底（2026-11-22）。 | `BROWSER_READ_METHOD` `readRenderedPage` `shouldFallback` |
| `budgetGuard.mjs` | budgetGuard.mjs — 全量落地后的四条成本硬条件（可断言，不靠自觉） | `CODE` `CONDITIONS` `HARD` `checkCadence` `checkInjection` `checkLongTask` `checkModelCalls` `checkTrigger` `createBudgetGuard` `ledgerIo` |
| `capabilityFlow.mjs` | M3 capabilityFlow —— 值级污点 + sink 策略表 + 注册统一准入（构建期内建，零外部依赖）。 | `DANGEROUS_CAPABILITIES` `DENY` `READ_ONLY_SINKS` `SINKS` `TAINT` `createCapabilityFlow` `derive` `parseUntrusted` `tag` |
| `capabilityRegistry.mjs` | 能力清单（capabilityRegistry） | `AGENT_DESKTOP_VERSION` `CAPABILITIES` `ELEMENT_REF_SCHEMA_VERSION` `authorizedByOf` `capabilityManifestEntry` `confirmRequiredSet` `governWrite` `isReadOnly` `isStopExempt` `manifestFor` `requiresConfirmOf` `revocableOf` `revocableSet` `stopExemptSet` `table` `toMarkdown` |
| `characterPack.mjs` | C-3 characterPack —— 可安装角色包的契约与校验（2026-11-13）。 | `DENY` `EXPR` `EXPR_IDS` `EXPR_OPTIONAL` `LIMITS` `MODEL_KEYS` `RENDERER` `SCHEMA` `builtinManifest` `checkCompleteness` `checkEntry` `checkPack` `detectVrmVersion` `locateManifest` `looksLikeMoc3` `looksLikeVrm` `namesHaveManifest` `parseManifest` `parseModel3Refs` `safeRel` `summaryOf` |
| `characterStore.mjs` | C-3 角色包存储与生命周期（2026-11-13）。 | `ACTIVE_FILE` `BUILTIN_ANIME25D_ID` `BUILTIN_ID` `ROOT_DIRNAME` `STAGING_DIR` `builtinAnime25dManifest` `createCharacterStore` `mimeOf` |
| `chartOps.mjs` | chartOps.mjs — 图表 op → 原子绘图 op 的确定性展开（2026-11-16）。 | `CHART_OPS` `DEFAULT_COLORS` `MAX_SERIES` `MAX_TICKS` `expandChartOp` `expandCharts` |
| `chatGrounding.mjs` | 对话接地（chat grounding）：把记忆 / 情感域 / 模拟状态**由服务端**拼进伙伴态 system。 | `FOOTER` `HEADER` `LIMIT` `RESERVED_LEVELS` `RESERVED_LIMIT` `STATIC_GUIDE` `buildGroundingBlock` `deriveCaps` `eligible` `neutralizeText` |
| `chromaKey.mjs` | 零依赖色键（chroma key）模块 —— 2026-11-21 | `DEFAULT_FEATHER` `DEFAULT_KEY_COLOR` `DEFAULT_TOLERANCE` `MAX_PIXELS` `applyChromaKey` `guessKeyColor` `isPng` |
| `cmdDanger.mjs` | 命令通道危险判定（硬闸） | `commandChannelArgs` `hardDangerOp` |
| `cmdGuard.mjs` | 命令通道准入闸门（纯逻辑，便于单测；bridge 直接调用）。 | `createCommandGate` |
| `cmdchan.mjs` | （无头部说明） | `buildOpenWith` `classifyApp` `copyEntry` `launchApp` `moveEntry` `normalizeCmdOp` `renameEntry` `runCommandOp` `writeTextFile` |
| `companionEngine.mjs` | companionEngine.mjs — 「这一轮到底由谁回答」（2026-11-16） | `ENGINE` `PANEL_CUSTOM_SENTINEL` `PANEL_DEFAULT_SENTINEL` `engineOf` `previewChain` `snapshot` |
| `companionMode.mjs` | 伙伴形态可信内核（构建期内建，零外部依赖）。 | `CAPABILITY_MAX` `CHAT` `COMPANION_READ_CALL_TOOLS` `DENY` `GROUNDING_MAX` `MODE` `OUTPUT_RULE_LEAD` `OUTPUT_RULE_MAX` `READ_ONLY_METHODS` `READ_ONLY_SINKS` `SIDE_EFFECT_GET_PATHS` `SINKS` `STATE` `createCompanionMode` `sanitizeChatPayload` `withOutputRule` `withStaticGuide` |
| `companionPersona.mjs` | 伙伴形态人格规格（构建期内建，服务端权威，零外部依赖）。 | `CHAT_RULES` `DEFAULT_PERSONA` `DRAW_CAPABILITY` `PERSONA_IDS` `PERSONA_OFF` `PERSONA_SPEC` `VOICE_RULES` `buildChatSystemPrompt` `normalizePersonaId` `personaSummary` `withCapability` `withGrounding` |
| `companionPlugins.mjs` | companionPlugins.mjs — 10 维差距的原生只读插件（2026-11-13） | `AMBIENT_EVENTS` `companionPluginDefs` `createAmbientSignalSourcePlugin` `createAuditExportPlugin` `createEcosystemExportPlugin` `createGroundingSourcePlugin` `createIdleConsolidationPlugin` `createObservationBudgetPlugin` `createProspectiveIntentPlugin` `createRecallPolicyPlugin` `createScreenTextStructPlugin` |
| `companionStrategy.mjs` | 表达策略层（expression strategy）—— 让情绪影响**说什么**，而不只是说不说。 | `FRESH_MS` `LABEL` `PERIOD_QUIET` `STRATEGY` `TEXT` `chooseStrategy` |
| `confabulationGuard.mjs` | 确定性「自信编造」终检（epistemic grounding gate） | `CODES` `MAX_TEXT` `createConfabulationGuard` `inspectReply` |
| `consequenceModel.mjs` | 个人世界模型 / 后果预测（consequence model）—— G3 的收敛版。 | `AMBIENT_EVENTS` `DECISION_LOSS_SILENT` `EVENT_BASE_COST` `EVENT_FRESH_BONUS` `EVENT_FRESH_MS` `EVENT_IDS` `EVENT_STALE_COST` `JUST_SPOKE_MS` `JUST_SPOKE_PENALTY` `PERSONA_NEUTRAL` `PERSONA_PROFILE` `PRESSURE_FULL_MS` `PRESSURE_WEIGHT` `PRIOR` `REASON` `VERDICT` `createConsequenceModel` `personaProfile` |
| `consolidationGate.mjs` | consolidationGate.mjs — 睡眠巩固的调度闸门（2026-11-13） | `GATE` `createGate` |
| `contentQuality.mjs` | 检索结果内容抽检（讲义 P0-2，2026-11-17） | `CODE` `applyToL4` `applyToResult` `filterResults` `inspectItem` `inspectText` |
| `contextStore.mjs` | contextStore.mjs — 对话上下文的分层压缩与召回（2026-11-20） | `LIMITS` `buildContext` `contentOf` `contextBlock` `roleOf` `tokenize` |
| `contextTax.mjs` | 上下文税统计（PART A.1）。 | `CATEGORIES` `estTokens` `measure` |
| `coopanionSafety.mjs` | Coopanion 安全直觉（PART B.3）。 | `GRANT_EXPLAIN` `HARD_REJECT_KEYWORDS` `USER_INPUT_FREEZE` `assess` `directiveOnUserInput` `explainGrant` |
| `costLedger.mjs` | 成本账本（costLedger） | `DEFAULT_PRICING` `createCostLedger` `estimateTokens` |
| `credentialGovernance.mjs` | 凭据治理：日志 / 文档 / 回执三处共用一套「只留摘要、不留原值」的口径。 | `CODE` `SENSITIVE_KEYS` `findCredentials` `redactText` `sanitizeReceipt` `selfTest` `validateCliArgs` |
| `creditLedger.mjs` | creditLedger.mjs — 收益分配：把「有用」记到具体动作与记忆条目上（2026-11-13） | `CHANNEL` `OUTCOME` `createCreditLedger` |
| `crossTurnNudge.mjs` | 跨轮去 AI 味观察（cross-turn style nudge）—— 纯逻辑模块，可单测。 | `DEFAULT_OPTS` `createCrossTurnNudge` |
| `descriptorSpec.mjs` | Skill descriptor「书脊」规范（2026-11-17 P2-2）。 | `CODE` `selfTest` `validateDescriptor` `validateSkillMd` `versionDiff` |
| `desktopAgent.mjs` | desktopAgent.mjs — 伙伴形态电脑操纵的原生执行适配器（2026-11-13） | `ACTIONS` `DEFAULT_GRANT_TOKENS` `DESKTOP_OPS` `DESKTOP_SINKS` `createDesktopAgent` `sanitizeAction` |
| `digitalLife.mjs` | 数字生命编排层：把 M2 / M3 / M4 / M5 / M6 与情感域串成一条链。 | `DENY` `MODULES` `createDigitalLife` |
| `dispatcher.mjs` | 任务派发器（dispatcher） | `createDispatcher` `keywords` |
| `dreamConsolidator.mjs` | Dream 记忆整理层（桥侧纯逻辑，可单测） | `CONSOLIDATION_PHASES` `DEFAULT_QUOTA` `TRUST_LEVELS` `UNVERIFIED_PREFIX` `createDreamConsolidator` `isEligible` `similarity` |
| `dreamPeakGuard.mjs` | dreamPeakGuard.mjs — 空闲巩固的峰时抑制（2026-11-15） | `MIN_IDLE_MS` `PEAK_WINDOWS` `WHY` `createDreamPeakGuard` `inPeak` `localHour` `peakWaitMs` |
| `dsh-mcp-launcher.mjs` | dsh-mcp 启动器 | — |
| `dshAdapter.mjs` | dshAdapter.mjs — DeepSeek Harness 插件 → ORB 控制台的「转译适配层」 | `DSH_CLI_DEFAULT_CMD` `DSH_STORE_FILE` `downloadBuffer` `extractTarGz` `findDshManifest` `installDshPlugin` `installFromDshLocalDir` `parseDshCliList` `probeDshCli` `readPersistedDsh` `resolveDshSource` `translateDshManifest` `writePersistedDsh` |
| `ecosystemReplay.mjs` | ecosystemReplay.mjs — 整包导出 / 导入重放（2026-11-13） | `MAX_ITEMS` `MAX_PACK_CHARS` `MAX_STR` `PACK_FORMAT` `TICKET_TTL_MS` `buildEcosystemPack` `createEcosystemReplay` `packDigest` `sanitizeManifest` `stableStringify` `verifyPack` |
| `emotionRegulation.mjs` | emotionRegulation.mjs — 情绪自主调节（2026-11-13） | `FAMILY` `LABEL` `RUMINATION_TURNS` `choose` |
| `episodicLog.mjs` | 会话内「所见台账」（episodic log of what was seen）——把短命的屏幕观察描述 | `BLOCK_MAX_CHARS` `FOOTER` `HEADER` `KEEP` `MAX_CHARS` `MIN_SIM_SCORE` `RECALL_MAX` `createEpisodicLog` |
| `epoch.mjs` | 能力时钟：给「一次副作用」签发 capability，执行前后校验是否仍属当代。 | `createEpochClock` |
| `events.mjs` | 事件记录：采样/限流、UIA 退化、脱敏转义、凭据不进日志、events.jsonl 幂等 flush。 | `REASON_CODES` `createEventRecorder` |
| `evidencePipeline.mjs` | evidencePipeline.mjs — 视频理解三路互校与确定性 Gate 顺序（V-01/V-02/V-06 + 社区实践五级优先级） | `DEFAULT_MAX_CHARS` `GRADE` `HEADER` `NO_INFO` `PRIORITY` `ROUTE` `arbitrate` `buildEvidenceBlock` `createEvidencePipeline` `gateOrder` `gradeEvidence` `quoteText` `replayDecision` |
| `executionBridge.mjs` | 执行桥接层：把治理层决策翻译成两条执行通道的真实指令形态。 | `planExecution` `runPlan` `toBrowserCall` `toDesktopCall` |
| `executionVerdict.mjs` | 三段判定与 stop 回执的统一口径（2026-11-17 P1-3）。 | `ADOPTION` `CODE` `decide` `pending` `selfTest` `stopReceipt` `withVerdict` |
| `expertContract.mjs` | 专家契约（expertBook）：把"这个专家能做什么"从散落的代码变成一份可校验的声明。 | `DEFAULT_BOOK` `DEFAULT_CONTRACT` `SCOPES` `arbitrate` `createExpertBook` `defaultBookPath` `normalizeContract` `toMarkdown` |
| `expertTeam.mjs` | 专家团模式 = 任务分配机制（orchestrator-workers），**不是**审查/复核机制。 | `LEAD` `WORKER_ROLES` `WORKER_STATUS` `createExpertTeam` |
| `exporter.mjs` | 导出器：各格式纯函数 + 原子落盘。零三方依赖，fs/时间均可通过 opts 注入。 | `CSV_BOM` `EXPORT_SECTIONS` `buildSource` `createExporter` `evidenceSection` `markTempDisposition` `sectionToggle` |
| `expressionMap.mjs` | M5 expressionMap —— 结构事件 → 姿态 / 气泡白名单映射（构建期内建，零外部依赖）。 | `DENY` `EVENT` `EVENT_IDS` `STATE` `STATE_IDS` `VISUAL_IDS` `createExpressionMap` |
| `externalEvents.mjs` | 不可信外部事件源（ComBodied 的事件式感知，ORB 收敛版）。 | `ACTOR_EXTERNAL` `SOURCES` `TAINT_UNTRUSTED` `createExternalEvents` |
| `fastPath.mjs` | 快速筛查：大文件/录屏音轨绝不进模型输入，只给 header/时长/内容哈希/采样窗口。 | `REASON_CODES` `createFastPath` |
| `fatigue.mjs` | fatigue.mjs — 用精力项判生理疲劳，并按时段决定要不要提醒休息（2026-11-13 用户口径） | `STAGES` `assess` `energyDrag` `isRestPeriod` |
| `fileRead.mjs` | fileRead —— 只读、有界、可解释的「按本地路径读全文」（2026-11-20）。 | `BINARY_SAMPLE` `MAX_BYTES` `MAX_PATH_CHARS` `MAX_TEXT_CHARS` `checkPath` `checkResolved` `looksBinary` `readFile` |
| `frameStream.mjs` | frameStream.mjs —— 本地 WebSocket 帧总线（2026-11-21） | `ALLOWED_MIME` `FRAME_PORT_DEFAULT` `MAX_CONNECTIONS` `MAX_FPS` `MAX_FRAME_BYTES` `MAX_HANDSHAKE_BYTES` `MAX_MESSAGE_BYTES` `WS_GUID` `acceptKey` `createFrameStreamServer` `encodeFrame` `makeRateLimiter` `parseFrames` `parseHandshake` `validateMessage` |
| `freetier.mjs` | 自由路由（FreeTier） | `createFreeTier` `intentToCmdOp` `normalizeIntent` `parseOpenIntent` |
| `governanceCore.mjs` | 治理总闸：四档矩阵的唯一真相源。 | `MODES` `TIERS` `describeMode` `enabledGovernance` `isTierAEnabled` `isTierBEnabled` `resolveMode` |
| `greetingVariety.mjs` | ══════════ 开场问候的多样性：别再每进一次伙伴态都是一句「在呢」 ══════════ | `FALLBACK` `SESSION_GREETINGS` `SLOT` `pickGreeting` `slotOf` `snapshot` |
| `groundingReinject.mjs` | groundingReinject.mjs — 压缩后重注入 + 已见 id 按会话记录（2026-11-15） | `DEFAULT_MAX_CHARS` `DISCLAIMER` `FOOTER` `HEADER` `KINDS` `KIND_QUOTA` `createReinject` `reinjectEligible` `rowId` |
| `guiLock.mjs` | GUI 独占锁（guiLock） | `createGuiLock` |
| `hostCapture.mjs` | hostCapture.mjs —— 外部渲染 host 窗口的屏幕捕获状态机（2026-11-21） | `createCaptureGate` `frameHash` `listHostWindows` `matchWindow` |
| `hostDataApi.mjs` | API 通道宿主侧实现：补齐《综合性方案》§3.2 的唯一功能缺口。 | `API_ENDPOINTS` `createHostDataApi` `listEndpoints` |
| `imageGen.mjs` | 绘图双通道判定与契约（2026-11-17）。 | `CHANNEL` `CODE` `DRAW_FIDELITY` `IMAGE_FIDELITY` `SIZES` `authorize` `hostOf` `normalizeSize` `requestBody` `schemeError` `selfTest` `separateText` `suggestChannel` |
| `injectable.mjs` | 可注入纪律条款汇总 —— 单一真相源。 | `SECTIONS` `render` |
| `intentFallback.mjs` | 意图兜底：schema 约束的「只能选、不能造」（2026-11-07） | `FALLBACK_CACHE_MAX` `buildIntentSystemPrompt` `buildIntentUserPrompt` `createIntentFallback` `extractJson` `needsFallback` `validateIntentResult` |
| `intentMissLog.mjs` | 意图未命中日志（2026-11-07 · 数据驱动扩词表） | `MAX_MISS_ENTRIES` `MAX_MISS_TEXT` `createMissLog` `missKey` `missLog` |
| `interoception.mjs` | interoception.mjs — 内感受：把「身体状态」变成**判断语境**，而不只是一堆数字 | `TONE` `feel` `proactivityScale` |
| `interruptRecovery.mjs` | interruptRecovery.mjs — 打断恢复：被打断的那一轮怎么收尾、下一轮怎么接 | `KIND` `STALE_MS` `WINDOW_MS` `asksToResume` `classify` `createInterruptTracker` |
| `interventionPolicy.mjs` | 可接受的介入政策（ComBodied arXiv:2608.10915 的 admissible intervention policy 落地）。 | `DENY` `POLICY_FIELDS` `STAGE` `createInterventionPolicy` |
| `intrinsicMotives.mjs` | 内在动机 / 自生成目标（intrinsic motives）—— G4 的收敛版。 | `DENY` `GOAL` `GOAL_IDS` `GOAL_TEXT` `NEED` `NEED_IDS` `SIGNAL` `SIGNAL_IDS` `createIntrinsicMotives` |
| `lifeAdvance.mjs` | 进阶能力编排层：介入政策 / 生命度量 / 不可信外部事件源。 | `DENY` `SHADOW` `createLifeAdvance` `policyContextFromForm` |
| `lifeIdle.mjs` | 空闲巩固（sleep-time compute 的 ORB 收敛版） | `IDLE_MS` `TICK_MS` `createLifeIdle` |
| `lifeMetrics.mjs` | 生命度量：把「像不像生命」从口号变成可断言的指标。 | `METRIC` `createLifeMetrics` |
| `lifeModels.mjs` | 成长日志 / 只读自我模型 / 技能候选批准链。 | `CANDIDATE` `DENY` `createLifeModels` |
| `lifeProactivity.mjs` | 常驻主动开口（resident proactivity）—— 让伙伴「不是只有被问才回应」。 | `DEFAULT_TTL_MS` `DENY` `EVENT` `EVENT_DEDUPE_MS` `EVENT_IDS` `EVENT_MIN_GAP_MS` `GRANT_SCOPE` `MAX_LOG` `MAX_TTL_MS` `MODE` `REASON_TEXT` `TOUCH_HEAD_DEDUPE_MS` `TOUCH_MIN_GAP_MS` `TOUCH_ZONE_DEDUPE_MS` `createLifeProactivity` `senseTime` |
| `lifeTopics.mjs` | ══════════ 话题素材池：让「主动开口」手里有具体的事 ══════════ | `ALL_TAGS` `BASIS` `CATEGORY` `SITE` `buildDailyCandidates` `createTopicPool` `listTemplates` `tagsFromText` `topicChain` |
| `lifeTraces.mjs` | 生活痕迹层（life traces）——「人设能写，生活痕迹写不出来」的 ORB 收敛版。 | `DENY` `GENESIS` `KIND` `KIND_IDS` `MAX_ENTRIES` `SOURCE` `createLifeTraces` |
| `live2dServer.mjs` | 桌宠渲染用的本地静态服务（2026-11-21）。 | `createLive2dServer` |
| `liveLookup.mjs` | liveLookup.mjs — 「这句话值得去外面查一下吗」的纯逻辑判定。 | `contextBlock` `queryOf` `wantsLookup` |
| `locationSlot.mjs` | locationSlot.mjs — 伙伴态的「位置槽位」纯逻辑。 | `CITY_FACT_KEY` `CITY_SOURCE` `CITY_TITLE` `LOCATION_TTL_MS` `cityFromRows` `decide` `extractCity` `isLocationQuery` `memoryDraft` `normalizeCity` |
| `logBus.mjs` | 日志总线：枚举校验 + 白名单 + 脱敏转义 + 限流 + 按天分类 jsonl 轮转。 | `CATEGORIES` `LEVELS` `RETENTION_DAYS` `createLogBus` |
| `lookupFollowup.mjs` | lookupFollowup.mjs —— 「我这就去查」承诺的后台检索回灌登记（2026-11-23）。 | `createLookupFollowup` `normalizeQuery` |
| `lookupJudge.mjs` | lookupJudge.mjs — 检索决策的「确定性判定器」（2026-11-20）。 | `JUDGE_KIND_KEY` `JUDGE_MAX_TOKENS` `JUDGE_NEED_KEY` `JUDGE_QUERY_KEY` `JUDGE_SYSTEM` `KIND_LOOKUP` `KIND_NONE` `KIND_SURF` `KIND_VIDEO` `MAX_JUDGE_QUERY` `parseJudgeVerdict` |
| `ltrr.mjs` | LTRR（Long-Term Retention & Recall）—— 跨周记忆保持率，可测但不伪造。 | `REASON` `WEEK_MS` `createLtrr` |
| `mdEscape.mjs` | ESM 侧入口：实现只有 desktop/mdEscape.cjs 一份，这里做转发。 | — |
| `measureManifest.mjs` | measureManifest.mjs — 时间真源与量测不可用的诚实降级（V-01） | `KIND` `NO_INFO` `UNAVAILABLE` `authorityOf` `buildTimeline` `createMeasureManifest` `parseProbe` `timeFromManifest` |
| `memoryAuthority.mjs` | 跨存储单一权威体检（2026-11-15，记忆层优化） | `checkAuthority` `factKeyOf` `textOf` |
| `memoryBudget.mjs` | I-08 动态记忆预算 | `BASE_BUDGET` `BUDGET_MODES` `HARD_CAP` `MEMORY_TIERS` `budgetFor` `createMemoryBudget` |
| `memoryCorrection.mjs` | memoryCorrection.mjs —— 确定性纠错通道（2026-12-01） | `CORRECTION_RE` `MAX_TARGETS` `MIN_SCORE` `detectCorrection` `planCorrection` |
| `memoryDecay.mjs` | memoryDecay.mjs — 艾宾浩斯遗忘曲线（记忆逐时间遗忘，2026-11-13） | `HITS_MAX` `TIERS` `createHitStore` `evictable` `powerRetention` `retention` `retentionOf` `score` `stabilityOf` `tierFor` `trimRanked` |
| `memoryLayering.mjs` | memoryLayering.mjs — 记忆自动分层：确定性路由 + 结构化校验 + 归纳提案。 | `ANCHOR_LEVELS` `CODE` `EVIDENCE_SOURCES` `HUMAN_ONLY_LEVELS` `LEVELS` `PROFILE_LEVELS` `STATIC_LEVELS` `evidenceId` `proposeProfile` `routeDeterministic` `snapshot` `validateProposal` |
| `memoryTrust.mjs` | 外部记忆库信任门（2026-11-15，DSH 元仓库解析后的记忆层优化） | `createMemoryTrust` `isExternalOrigin` `originOf` |
| `memoryView.mjs` | 桥侧只读记忆视图（memory view）—— 把七层记忆库接进伙伴态链路。 | `LEVEL_TIER` `WEEK_MS` `createMemoryView` `isCurrent` |
| `memoryWriteGate.mjs` | 记忆写回判据闸门（2026-11-15，DSH 元仓库解析后的记忆层优化） | `WRITE_LIMIT` `checkWriteback` `measureWriteback` `readableText` |
| `memoryWriteRouter.mjs` | memoryWriteRouter.mjs —— 分层写回决策器（2026-12-01） | `CONTEXT_LEVELS` `LEVELS` `WEB_SAFE_LEVELS` `levelForContextKind` `routeBatch` `routeWrite` |
| `mindWander.mjs` | mindWander.mjs — 走神 / 默认模式网络（DMN），2026-11-13 | `ENGINE` `POLICY` `PROMPT` `plan` `quotaLeft` |
| `moodCongruence.mjs` | moodCongruence.mjs — 心境一致性检索 + 去偏（mood-congruent retrieval, 2026-11-13） | `DEBIAS_AT` `MOOD_VALENCE` `debias` `moodDelta` `valenceOf` |
| `mousehook.mjs` | ══════════ 全局鼠标钩子 ══════════ | `hookState` `mouseHookRunning` `startMouseHook` `stopMouseHook` `suppressMouseHook` |
| `narrativeSelf.mjs` | 叙事自我 / 自传索引（narrative self）—— 回答「我是谁」不再只靠一张静态人格卡。 | `DENY` `KIND` `KIND_IDS` `MAX_ENTRIES` `OUTCOME` `OUTCOME_IDS` `PERSONA_IDS` `PERSONA_NAME` `SHARED_PERSONA` `createNarrativeSelf` |
| `observeRouter.mjs` | Observe 路由：只记录判定，绝不建 Ticket、绝不执行任何动作。 | `REASON_CODES` `createObserveRouter` |
| `openThreads.mjs` | C-1 openThreads —— 未完成线程（分支森林）· 纯逻辑，零模型、零 IO、零随机。 | `ANCHOR_MAX` `DUE` `MAX_HITS` `MAX_THREADS` `OPEN_DUE_MS` `ORB_DUE_MS` `ORIGIN` `STAKE` `STATE` `STATE_IDS` `TTL` `clampAnchor` `createOpenThreads` `hints` `stakeWeight` |
| `orb-mcp-server.mjs` | orb-mcp-server —— 把 ORB 的原生能力包成一个标准 MCP server。 | — |
| `outboundAudit.mjs` | 外传审计（2026-11-17，讲义 P0-1） | `FIELD_CLASS` `KIND` `createOutboundAudit` `hostOf` `makeEvent` `messageOf` |
| `outbox.mjs` | 发件箱（outbox） | `createOutbox` `dedupeKeyOf` |
| `outcomeEvidence.mjs` | 界面证据候选（outcomeEvidence） | `diffLines` `stabilize` |
| `outcomeSuggest.mjs` | 判据归纳建议（outcomeSuggest） | `KNOWN_KINDS` `buildOutcome` `describeSuggestion` `suggestOutcomes` |
| `outputProfile.mjs` | 输出配置：七键 profile 的默认值、归一、校验与派生工具。纯函数，零 IO。 | `DEFAULT_PROFILE` `FORMATS` `normalizeProfile` `redactValue` `resolveName` `retentionCutoff` `shouldInclude` `validateProfile` |
| `p0Discipline.mjs` | P0 轻治理纪律：代价路由 / 证据标注 / 协作红线 / 家规。 | `COST_LEVELS` `EVIDENCE_TAGS` `INJECTABLE_DISCIPLINE` `RED_LINES` `admissibleForSeal` `checkHouseRule` `checkRedLine` `routeByCost` `tagEvidence` |
| `p1FileChannel.mjs` | P1 文件化机间信道：派工包 / 当前状态 / 修复台 三件套。 | `CHANNEL_FILES` `INJECTABLE_CHANNEL_RULE` `createFileChannel` |
| `p2SealReview.mjs` | P2 · Tier A 重治理：独立复核评审 + 多 agent 带上下文。 | `INJECTABLE_SEAL_RULE` `SEAL_GROUNDS` `buildContextBag` `createSealReview` `defaultTeamFactory` |
| `p2SiteAdapter.mjs` | P2 · 站点适配器：capability 表 + actionGate 闸门 + 通用兜底。 | `CHANNELS` `CONFIDENCE_THRESHOLD` `DEEP_ADAPTED_SITES` `GENERIC_FALLBACK` `INJECTABLE_ADAPTER_RULE` `SITE_CAPABILITIES` `SITE_STATS` `actionGate` `assertVisionDecisionOnly` |
| `p3VerifyLite.mjs` | P3 · 亲测验收 Lite + 五段验收引擎。 | `INJECTABLE_VERIFY_RULE` `STAGES` `STAGE_CHECKS` `VERIFY_SIGNALS` `checkStage` `claimDone` `verifyLite` |
| `perfBaseline.mjs` | 性能基线：只生成 20×3 采样计划与采集/统计机制，不产生任何结果。 | `createBaseline` |
| `personaAffect.mjs` | ══════════ 每个人格有自己的心境基准点，而不是共用一套九维 ══════════ | `ANCHOR_BLEND` `BIG5` `DEFAULT_PERSONA_ID` `IPC` `MOOD_PAD` `anchorsFor` `baselineOf` `describeBaseline` `describePAD` `hasProfile` `ipcAxesOf` `overview` `pad` `padRaw` `profileOf` |
| `personaDraft.mjs` | 人格共创草稿（descriptor，不是运行时注入通道） | `DENY` `FIDELITY` `STATUS` `createPersonaDraft` |
| `personaMemory.mjs` | 人格专属记忆（character private memory）—— 激活某个人格时，只带出这个人的自我、规矩与常谈。 | `ALL_LEVELS` `HEADER` `OWNER_SHARED` `PRIVATE_LEVELS` `SEED` `SEED_IDS` `SHARED_LEVELS` `blockFor` `filterRows` `isPrivate` `seedFor` `snapshot` |
| `personaSlots.mjs` | 语气三槽（personaSlots）：给五个性格再叠一层"此刻该用什么温度说话"。 | `SLOTS` `createPersonaSlots` `targetSlot` |
| `pluginAdapters.mjs` | pluginAdapters.mjs — 跨生态「插件消费层」（已进 orb/，与 pluginHost / pluginArtifactGate 同目录） | `ARTIFACT_ORIGINS` `adaptAgentPack` `adaptDeepseekArtifact` `adaptMcpConnector` `adaptSkill` `adaptWorkbuddyPlugin` `createArtifactGate` `createDemoHostAsync` `createPluginHost` `detectPluginKind` `mcpToolAdapter` `safeId` |
| `pluginArtifactGate.mjs` | pluginArtifactGate.mjs — ORB 生成物「纯逻辑验收闸门」 | `ACCEPTANCE_SECTIONS` `ARTIFACT_ORIGINS` `CANDIDATE_STATUS` `GATE_CODES` `createArtifactGate` |
| `pluginEcosystem.mjs` | pluginEcosystem.mjs — 共享插件生态（统一摄入层，已进 orb/，桥侧 plugin.install 直接调用） | `ARTIFACT_ORIGINS` `FIDELITY` `adaptBrowserExtensionDescriptor` `adaptUnknownDescriptor` `createArtifactGate` `createPluginHost` `detectPluginKind` `dryRunManifest` `ingestPlugin` `installAll` `installManifest` `mcpToolAdapter` |
| `pluginHooks.mjs` | pluginHooks.mjs — 原生只读插件的注册与调度（2026-11-13） | `HOOKS` `HOOK_IDS` `createPluginHooks` |
| `pluginHost.mjs` | pluginHost.mjs — 插件转化底座（方案条目 I-23 窄版：协议底座 + 前 2 项 S 级工具） | `BUILTIN_PLUGINS` `createPluginHost` |
| `pluginMarket.mjs` | pluginMarket.mjs — WorkBuddy 插件市场的只读索引（离线、真实数据） | `DSH_MARKETPLACES` `MANIFEST_CANDS` `PLUGIN_ROOT` `fetchDshCatalog` `mergeDshCatalog` `readSource` `safeId` `scanMarket` `searchMarket` |
| `pluginPack.mjs` | pluginPack.mjs — 本地插件包的拆包与落盘（「把插件包拖进来」的后端） | `PACK_LIMITS` `locateRoot` `looksLikeZip` `packHash` `readZip` `safeRelPath` `synthesizeSkillManifest` `unpackTo` `zipNames` |
| `pngDraw.mjs` | 确定性绘图 → PNG（deterministic drawing to PNG）——「AI 能真的画出东西」。 | `DENY` `FONT_GLYPHS` `LIMIT` `encodePng` `renderDrawing` |
| `policyTransition.mjs` | 策略换代纯逻辑状态机：先投递收敛通知，待在途 ticket 完成 checkpoint 或干净回滚并静默后再提交换代；自维护 policyEpoch，与带外急停完全正交，全程不触发即时终止动作。 | `POLICY_CHANGE_KINDS` `POLICY_ERRORS` `POLICY_PHASES` `assertSeparateFromStop` `createPolicyTransition` `drainPlan` |
| `proactiveLookupPref.mjs` | proactiveLookupPref.mjs —— 「主动开口是否可自决检索」开关（2026-11-23）。 | `createProactiveLookupPref` `fileOf` `proactiveLookupPref` |
| `probe.mjs` | 环境探测器（probe） | `createProber` |
| `recallCadence.mjs` | recallCadence.mjs — 首轮不跑关键词命中（2026-11-15） | `REASON` `STATIC_LEVELS` `STATIC_MAX` `createTurnCounter` `recallForTurn` |
| `recallIndex.mjs` | M6 recallIndex —— BM25 + 时间窗本地召回（构建期内建，零外部依赖）。 | `REFUSE` `createRecallIndex` `tokenize` |
| `receipts.mjs` | 效果收据：幂等键绝不重复发、settle 落结果、内存归属带 interruption。 | `createReceipts` |
| `rectest.mjs` | 录屏模块实机验证（rectest） | — |
| `refBinding.mjs` | ref 版本绑定（11-07 增量简报 §1）：agent-desktop v1.1.0 已证实、当前 v1.2.0。 | `AGENT_DESKTOP_LIMITS` `AGENT_DESKTOP_VERSION` `ELEMENT_REF_SCHEMA_VERSION` `REF_BINDING_ERRORS` `bindRefVersion` `capabilityManifestEntry` `classifyAgentDesktopError` `refBindingExtra` `validateRefBinding` |
| `relationalMetrics.mjs` | 关系能力影子指标（CompanionBench 四能力的 ORB 收敛版） | `CAPABILITY` `createRelationalMetrics` `signals` |
| `releaseManifest.mjs` | 发布安装清单：签名 / 来源 / 新鲜度「分列判定」+ 组件分组 + 体积评估（纯模块，可单测）。 | `COMPONENT_GROUPS` `MANIFEST_SCHEMA_VERSION` `ZIP_TARGET_BYTES` `assessTrust` `classifyFreshness` `classifySignature` `classifySource` `componentGroupOf` `evaluateSize` `summarizeComponents` |
| `repairLoop.mjs` | repairLoop.mjs — 冲突与修复（2026-11-13 必须补的一项） | `ACTION` `INCIDENT` `SEVERITY` `classify` `createRepairLoop` `plan` |
| `repetitionGuard.mjs` | 退化重复熔断（degenerate repetition circuit breaker）—— 纯函数模块，可单测。 | `DEFAULT_OPTS` `detectRepetition` `isDegenerate` `splitSegments` |
| `replyIntegrityGuard.mjs` | 回复完整性终检（layered output boundary 的「落地前」一层） | `ACTION` `CODES` `createReplyIntegrityGuard` `inspectReplyIntegrity` |
| `ruleCompliance.mjs` | 规则「当轮是否被真的遵守」反例检查（2026-11-15，记忆层优化） | `RULE_CHECKS` `activeRules` `auditReply` `selfTest` |
| `ruleFileGovernance.mjs` | 共享规则文件治理：源只读、挂载副本可写、测试后强制 diff。 | `CODE` `assertWritableTarget` `classifyPath` `diffSnapshots` `fileFacts` `hashBytes` `isUnder` `selfTest` `snapshotFiles` `stripVolatile` `validateManifest` |
| `runtime.mjs` | 前台通道运行时（windows-mcp 的宿主）——**单一真相源**。 | `PROC_KIND_MATCHERS` `RUNTIME_DIR` `RUNTIME_PY` `hasWindowsMcp` `matchProcKind` `resolvePython` `windowsMcpArgs` `windowsMcpEnv` |
| `runtimeBoundary.mjs` | runtimeBoundary.mjs — 权限边界落在环境层（Super-agent 社区实践提取） | `BORROW_CODE` `BORROW_TTL_MS` `CODE` `MERGE_MAX_DIFF_LINES` `OBSERVE_MIN_DAYS` `bindGuard` `createBorrowRegistry` `createRuntimeBoundary` `dirtyState` `externalGrant` `mergeBoundary` `observeShadow` `upgradePolicy` |
| `safetyOverview.mjs` | 安全子菜单的只读概览。 | `OVERVIEW_LABELS` `containsNumeric` `safetyOverview` |
| `screenAware.mjs` | 屏幕与剪贴板观察层（screen & clipboard awareness）——「看见变化，不是看见你」。 | `DENY` `GRID` `KEEP_REASON` `MODE` `SCOPE` `SCOPES` `THRESHOLD` `createScreenAware` `score` `toGrid` |
| `screenCadence.mjs` | screenCadence.mjs — 屏幕感知的「什么时候看、看哪一层、多久看一次」 | `APP_CACHE_MAX` `APP_PROFILES` `CADENCE` `classifyApp` `createScreenCadence` |
| `screenEvidence.mjs` | screenEvidence.mjs — 屏幕证据层：「提问那一刻手上已经有什么」 | `CACHE_MAX` `FRESHNESS` `createScreenEvidence` `freshnessOf` `gate` `keyOf` `normExe` `wantsScreen` `wantsVisual` |
| `screenLayers.mjs` | screenLayers.mjs — 「看得到屏幕，却读不出文字」时，哪一层断了（2026-11-16） | `CODE` `LAYERS` `LAYER_INFO` `classifyAttempt` `diagnose` `explain` `reasonOf` `snapshot` |
| `screenPercept.mjs` | 屏幕观察的「看见了什么」（screen perception notes）——常驻描述环形缓冲 + 调用预算 + 注入块。 | `BLOCK_MAX_CHARS` `BUDGET` `DENY` `FOOTER` `HEADER` `KEEP` `MAX_CHARS` `createScreenPercept` |
| `searchCredentials.mjs` | 批次C · 外部检索的**可插拔凭据来源**（默认 inert）。 | `CREDENTIAL_SOURCES` `DEFAULT_CREDENTIAL_SOURCE` `createCredentialProvider` |
| `searchL4.mjs` | 报告B §7 批次B 第8项：V-06 **L4 契约层**。 | `L4_FIELDS` `L4_REASON_CODES` `L4_SCHEMA_VERSION` `l4Schema` `l4Unavailable` `normalizeL4` |
| `searchOrchestrator.mjs` | 批次C · 结果回填编排（报告 §7 第 10 项）。 | `ACTIONS` `DOC_REASON_CODES` `INTENT_VERBS` `MAX_DOC_ENTRIES` `MAX_DOC_ENTRIES_LIMIT` `MAX_QUERY_LEN` `SEARCH_DOC_SCHEMA_VERSION` `buildSearchDoc` `firstRealSearchVerb` `intentVerbs` `normalizeText` `orchestratorSchema` `parseProduceIntent` `parseSearchToClipboardIntent` `parseSearchToDocIntent` `realSearchVerbs` `safeResultUrl` `splitClauses` `toHalfWidth` `trimQueryEdges` |
| `searchProvider.mjs` | 外部检索 REST 的可测试逻辑层：默认关闭、凭证绝不外泄、失败绝不静默回落到截图/视觉循环。 | `SEARCH_SCHEMA_VERSION` `createSearchProvider` |
| `searchProviderAdapters.mjs` | 批次C · 外部检索 provider 适配器注册表（2026-11-06；2026-11-06 晚扩展）。 | `ADAPTERS` `ADAPTER_IDS` `DEFAULT_ADAPTER_ID` `getAdapter` `listAdapters` |
| `searchUrl.mjs` | 开窗原语：把用户输入规范化为可安全交给系统浏览器打开的 http(s) URL。 | `SEARCH_ENGINE_NAMES` `SEARCH_MAX_LEN` `isKnownEngine` `searchEngineUrl` `searchUrl` |
| `selftest.mjs` | Orb 全链路自检 | — |
| `semanticPrecheck.mjs` | 受限语义前置（2026-11-17 P2-1）。 | `CODE` `HARD_GATES` `TASKS` `createSemanticPrecheck` |
| `semanticRecall.mjs` | 语义召回增强（concept-level recall）—— 补上「换个说法就找不到」的缺口。 | `CONCEPTS` `createSemanticRecall` `expandConcepts` |
| `semanticRouter.mjs` | 语义路由（方案 I-26）——只做「这句话该走哪一档」的判定，不调模型、不改调度。 | `TIERS` `createSemanticRouter` |
| `serve_verify.mjs` | （无头部说明） | — |
| `serve_vrm_verify.mjs` | （无头部说明） | — |
| `session.mjs` | 会话生命周期：起止 / lastActive / 跨午夜归结束日 / stop 冻结只读快照。 | `createSessionManager` |
| `sessionHandoff.mjs` | sessionHandoff.mjs — 会话切换交接提示（2026-11-15） | `HANDOFF_MAX_BYTES` `HANDOFF_SECTIONS` `LEVEL` `checkHandoff` `checkHandoffNote` `createSessionHandoff` `missingNextSteps` |
| `siteCapabilityData.mjs` | 站点能力数据表（规模化登记 · 诚实版） | `CATEGORIES` `DATA_SOURCE` `DEEP_ADAPTED_SITES` `SITE_ENTRIES` `SITE_STATS` `TIERS` `VERIFIED_SITES` `assertNoInventedSelectors` `buildCapabilityTable` `classify` `lookupSite` |
| `siteLibrary.mjs` | 本地站点库：把「用户自己的浏览痕迹」变成最快的站名 → 官网解析器。 | `createSiteLibrary` `normalizeSiteName` |
| `sleepNudge.mjs` | ══════════ 劝睡额度：可以说，但一晚一次，或者他问时间的时候 ══════════ | `NIGHT` `clockText` `createSleepLedger` `isNight` `nightKey` `sleepGate` |
| `sourceContract.mjs` | sourceContract.mjs — SourceKind 契约、health 独占、幂等键（Super-agent 社区实践提取） | `CODE` `createIdempotency` `createSourceRegistry` `outboxReceipt` `triggerKey` `validateSourceKind` |
| `span.mjs` | Span 采集器：只提供打点/统计机制，样本不足在 sixMetrics().complete 明确为 false，绝不补假样本。 | `METRICS` `createSpanCollector` |
| `speechShapeGuard.mjs` | 主动开口「台词形态」终检（落地前最后一道确定性门禁） | `CODES` `createSpeechShapeGuard` `inspectSpeechShape` |
| `stateWriters.mjs` | 状态单一写者（新增通道用）。 | `RANK` `STATE_WRITERS` `SUCCESS_STATES` `TERMINAL` `createStateWriter` |
| `surfLoop.mjs` | surfLoop.mjs —— 多步自主「网上冲浪」的会话状态机（2026-11-30）。 | `ACTION` `BUDGET_DEFAULT` `STATUS` `TTL_MS` `createSurfLoop` `normalizeQuery` `normalizeUrl` `validQuery` |
| `surfStep.mjs` | surfStep.mjs —— 多步冲浪的「下一步决策器」（2026-11-30）。 | `ACTION` `MAX_QUERY` `STEP_MAX_TOKENS` `STEP_SYSTEM` `parseStep` `validQuery` |
| `sync-agent-key.mjs` | 同步可用的 API Key 到我们自己的 DSH 凭据副本。 | — |
| `taskReflection.mjs` | taskReflection.mjs — 任务后反思触发（2026-11-15） | `PROMPT` `REFLECT_THRESHOLD` `createTaskReflection` `isCountableStep` `isMemoryStep` |
| `taskRouter.mjs` | 任务 → 通道 分类器（taskRouter） | `HIGH_CONFIDENCE` `MID_CONFIDENCE` `classifyCommandable` `planTask` `planTaskProbed` `probeCommandable` |
| `team.mjs` | 专家团（阶段一形态）：单模型多视角 + 确定性校验器。 | `BUILTIN_EXPERTS` `createTeam` |
| `telemetry.mjs` | 机器遥测（方案 I-12a）——只读一次性快照。 | `createTelemetry` |
| `temporalGap.mjs` | temporalGap.mjs — 时间感：不只是「现在几点」，而是「隔了多久、这次和上次比是什么样」 | `CLOCK_RULE` `DAYPARTS` `GAPS` `clock` `dayPart` `describe` `gapBand` `humanize` |
| `temporalStore.mjs` | M2 temporalStore —— 双时态 append-only 存储（构建期内建，零外部依赖）。 | `KIND` `REFUSE` `createTemporalStore` |
| `textGate.mjs` | 文本闸门：零模型调用、纯确定性规则。 | `createTextGate` |
| `ticketControl.mjs` | 工单急停 / 引导：global 暂停只挡新工单，在跑的 isBlocked 永远 false。 | `createTicketControl` |
| `ticketStore.mjs` | 工单存储（ticketStore） | `TERMINAL` `createTicketStore` |
| `timingGate.mjs` | M4 timingGate —— 纯逻辑时机判定（构建期内建，零外部依赖，零模型调用）。 | `ACTION` `AGING` `INTENT` `REASON` `USER_STATE` `createBudget` `createTimingGate` |
| `trajectory.mjs` | 工单轨迹（trajectory） | `createTrajectory` |
| `understandingView.mjs` | understandingView.mjs —— 轻量理解视图（2026-12-01） | `SUBJECTIVE_MAX` `UNCERTAIN_HINT` `buildUnderstanding` `disputedFactor` `matchText` |
| `upgrade.mjs` | 升级器（upgrade）：把"从哪升到哪、为什么升、属于哪个世代"收敛成一种形状。 | `LADDERS` `createUpgrade` |
| `userModelView.mjs` | 用户模型 / 心智理论只读投射（user model）—— G2 的收敛版。 | `DEPTH` `FORBIDDEN` `PERIOD` `PRIVATE_USER_FACT_KEYS` `createUserModelView` |
| `userMood.mjs` | userMood.mjs — 按用户说的话判定此刻心情（确定性、零模型、不存原话） | `analyze` `eventsFrom` `feedbackHint` |
| `v13LoopGuard.mjs` | V-13 / C-07 降级纪律 + 视觉循环预算（纯模块，可单测）。 | `DEGRADATION_CODES` `DEGRADE_TO` `V13_METRICS` `V13_THRESHOLDS` `createVisualLoopBudget` `decideDegradation` `isSelfElectronWindow` |
| `v13Metrics.mjs` | V-13 / C-07 落地：五项指标 + 降级阈值 + 记录表（纯模块，可单测）。 | `DANGER_LABEL_RE` `V13_METRICS` `V13_THRESHOLDS` `computeTreeMetrics` `createV13RecordingTable` `evaluateMetric` |
| `videoPluginDescriptors.mjs` | videoPluginDescriptors.mjs — V-07 插件接入边界：只登记 descriptor，不注入运行时 | `DESCRIPTORS` `ROUTE` `noRuntimeInjection` `registrationReport` |
| `vidxSynth.mjs` | 看视频产物 → 「内容提要 + 关键截图」MD 合成器。 | `findVidxJob` `synthesizeVidxMd` |
| `vidxSynthOnce.mjs` | 一次性补交脚本：把某条历史「看视频」任务（在旧存储根）合成「内容提要 + 关键截图」MD， | — |
| `visualAnchor.mjs` | 视觉锚定后端（方案 C 的 C0 / C1 两档） | `captureVisualCrop` `cosineSim` `createClipMatcher` `createVisualAnchor` `decodePng` `templateMatch` |
| `visualTiers.mjs` | 视觉档位选择 + 可取消预读 + 双路健康预探测。 | `NO_BATCH_ACTIONS` `TIERS` `createVisualTiers` |
| `vmcOsc.mjs` | VMC / OSC 反向参数通道 —— 2026-11-21 | `EMOTION_BLENDS` `VMCPORT_MIN` `VMC_PORT_DEFAULT` `blendPackets` `createVmcSender` `encodeOsc` `eyePacket` `lipBlends` `okPacket` `oscF` `oscI` `oscS` `rootPacket` `timePacket` |
| `voiceGuard.mjs` | 确定性「八股骨架」终检（de-slop gate） | `AI_PER1K` `BANDS` `CODES` `FRAMES` `HUMAN_PER1K` `MARKS` `MARK_LINES` `MIN_DENSITY_HITS` `REGISTERS` `SKIP_OVER_CHARS` `SOFT_MIN_CHARS` `cluster` `createVoiceGuard` `density` `frameHits` `inspectVoice` `markDensity` `quotaFor` `registerOf` |
| `watchPosition.mjs` | watchPosition.mjs — 播放位置只读语境（V-05 + 原生扩展档 1） | `HEADER` `MAX_AGE_MS` `NO_INFO` `SOURCE_STATE` `asContext` `createWatchPosition` `isFresh` `normalizeSample` `numOrNull` `sourceState` |
| `watchdog.mjs` | 本地看门狗（watchdog） | `createWatchdog` `decideAbsentAction` `hasExpectedEvent` `normalizeExpectedContract` |
| `webFetch.mjs` | webFetch —— 只读、有界、可解释的「按 URL 取网页正文」（2026-11-19）。 | `ABORT_MS` `MAX_BYTES` `MAX_REDIRECTS` `MAX_TEXT_CHARS` `MIN_TEXT_CHARS` `extractText` `fetchPage` `isFetchableUrl` |
| `webNoteHarvest.mjs` | webNoteHarvest.mjs —— 把网页检索要点萃取成「可召回的证据草稿」（2026-11-23）。 | `harvestNotes` `isStale` |
| `webNoteStore.mjs` | webNoteStore.mjs —— 本次运行内「网上冲浪记下的要点」台账（2026-11-23）。 | `BLOCK_MAX_CHARS` `FOOTER` `HEADER` `KEEP` `MIN_SIM_SCORE` `RECALL_MAX` `createWebNoteStore` |
| `webReadRetry.mjs` | webReadRetry.mjs —— 「读取失败 → 授权开页 → 开页后自动重读」的待读登记（2026-11-23）。 | `createWebReadRetry` `normalizeUrl` |
| `wfCheckpoint.mjs` | 断点续跑（wfCheckpoint） | `RESUME_BLOCK` `canResume` `createCheckpoints` `isLinearRecipe` `recipeDigest` |
| `wfDag.mjs` | 受限编排（wfDag） | `MAX_EDGES` `MAX_NODES` `NODE_KINDS` `evalCond` `normalizeGraph` `planOrder` `topoOrder` `validateGraph` |
| `wfPreflight.mjs` | 回放前预检（wfPreflight） | `PREFLIGHT` `SEVERITY` `preflight` `snapshotWindows` `summarizePreflight` `windowState` |
| `wfRecipeVersions.mjs` | 配方版本（wfRecipeVersions） | `createRecipeVersions` |
| `wfRunLedger.mjs` | 自动化运行账本（wfRunLedger） | `createWfRunLedger` |
| `wfTrash.mjs` | 自动化回收站（wfTrash） | `createWfTrash` |
| `workbuddyCatalog.mjs` | WorkBuddy 当前模型目录（2026-12-05） | `readCliCustomIds` `readWorkbuddyCatalog` |
| `workerPool.mjs` | Worker 池（workerPool） | `createWorkerPool` |
| `zhipuAuth.mjs` | zhipuAuth —— 智谱 BigModel v4 端点的 JWT 鉴权适配（2026-11-20）。 | `JWT_TTL_MS` `REFRESH_SKEW_MS` `bearerFor` `isZhipuKey` `isZhipuUrl` `jwtExpMs` `signZhipuJwt` |

## 二、急停豁免能力（安全边界）

清单在 `orb/capabilityRegistry.mjs`，共 6 条，其中 6 条在急停期间放行。
完整说明见 [`capabilities.md`](./capabilities.md)（同样自动生成）。

| server | tool | 急停放行 | 它到底做了什么 |
|---|---|---|---|
| orb | cursor_position | 是 | 读鼠标坐标；不动鼠标、不点任何东西 |
| orb | ocr | 是 | 截屏后离线取词；只读屏幕像素，不操作窗口 |
| orb | subtitle | 是 | 查实时字幕状态；启停字幕仍受急停拦截 |
| windows | Screenshot | 是 | 截一张屏；不移动焦点 |
| windows | Snapshot | 是 | 读当前窗口与控件树；不改任何状态 |
| windows | DisplayInventory | 是 | 枚举显示器信息；纯查询 |

## 三、状态写入器（STATE_WRITERS）

这些位置是**允许写任务状态**的地方。清单外的代码直接改 status 就是越权，
`stateWriters.mjs` 的等级规则（RANK）会挡住「降级回写」。

| 名字 | 说明 |
|---|---|
| `ticketStore.transition` | 工单终态；bridge/settleJobTicket；CAS + RANK，done 不给 allowStale |
| `ticketStore.openTicket` | 工单创建；bridge/startJob；开局带当前 epoch |
| `ticketStore.bumpEpoch` | 全量作废；bridge/doStop；世代号唯一来源 |
| `ticketStore.resumeTicket` | 恢复；POST /api/tickets?action=resume；不回退 epoch |
| `jobs.set` | 面板任务镜像；bridge/runBody / abortJob / doStop；只镜像，不反向覆盖工单 |
| `createStateWriter.commit` | 新通道状态；新增通道（observe / 导出 / 归档）；RANK 单调，终态不得回写 success |
| `policyTransition.commit` | 策略世代；POST /api/ops policy.commit；仅在 draining 全清后才 +1；绝不调用 bumpEpoch / doStop |
| `policyTransition.rollback` | 策略回退；POST /api/ops policy.rollback；policyEpoch 不变，history 追加 rolled_back |
| `dreamConsolidator.consolidate` | 离线记忆整理；POST /api/ops dream.consolidate；仅空闲时跑；不可信输入不进记忆；只作候选不建 Ticket |
| `memoryBudget.setMode` | 记忆预算档位；POST /api/ops memory.setMode；普通模式零开销；Max 才启用动态预算，受 HARD_CAP 约束 |
| `createArtifactGate.accept` | 插件生成物收据；POST /api/ops artifact.accept；三段式验收全过后才签 receipt；restart-required 不算成功 |

## 四、指标（METRICS）

共 6 个。名字进这里是契约：改名字等于改监控面板的查询。

| 指标 | 类型 | 说明 |
|---|---|---|
| `eventToTaskMs` |  |  |
| `queueMs` |  |  |
| `e2eMs` |  |  |
| `costPerEffectiveWork` |  |  |
| `misrouteRate` |  |  |
| `interruptCost` |  |  |

## 五、日志分类与级别

分类（12）：`task`、`trigger`、`tool`、`gui`、`media`、`memory`、`persona`、`safety`、`cost`、`artifact`、`plugin`、`system`

级别（5）：`debug`、`info`、`warn`、`error`、`audit`

新增分类必须同步面板的筛选项，否则日志会写进去但没人看得到。
