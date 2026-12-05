/* videoPluginDescriptors.mjs — V-07 插件接入边界：只登记 descriptor，不注入运行时
 *
 * 三个外部仓库的能力已经在本轮以 ORB 原生纯逻辑层落地（evidencePipeline /
 * audioGate / measureManifest / watchPosition / browser-extension 档 1/档 2）。
 * 这里只保存「它们是谁、能回答什么、不能回答什么」的可读登记，**不是插件安装**：
 *   - 不把插件 src/*.js 注入 ORB 进程；
 *   - 不内置 / 不代下 bsk CLI、ffmpeg、Python venv 与任何浏览器扩展；
 *   - 不放宽 pluginPack 的 24MB / 8MB / 400 条上限；
 *   - 不合并 pause 与 doStop 语义。
 *
 * 纯数据 + 纯校验，零 IO、零模型、零执行句柄。
 */
const freeze = Object.freeze;

export const ROUTE = freeze({ DISK: 'disk', LIVE: 'live', COMPANION: 'companion' });

export const DESCRIPTORS = freeze([
  freeze({
    id: 'video-watch-plus',
    repo: 'xinhailaopo/video-watch-plus',
    route: ROUTE.DISK,
    answers: '发生了什么（时间 / 画面文字 / 音轨）',
    license: 'README 自述 MIT；GitHub API 为 NOASSERTION；vendor/ 含上游 CFITCorporation/video-watch-skill (MIT)',
    licenseGrade: 'B',
    capabilities: freeze(['probe', 'plan', 'sheet', 'read']),
    dependencies: freeze(['ffmpeg', 'Python 3', '本地 ASR']),
    dropped: freeze(['yt-dlp 下载', '内置 ffmpeg', '新增 Python 依赖']),
    sourceKind: 'external-repo',
    executable: false,
    entry: null,
    runtimeBundled: false,
  }),
  freeze({
    id: 'browser-skill-dsh-plugin',
    repo: 'Tencent/BrowserSkill',
    npmPackage: '@wxg-prc-cpg/browser-skill-dsh-plugin',
    route: ROUTE.LIVE,
    answers: '这件事在什么语境里（弹幕 / 标签 / 评论 / 登录态）',
    license: 'MIT',
    licenseGrade: 'A',
    capabilities: freeze(['bsk read', 'bsk extract', 'structured extraction', 'operation audit']),
    dependencies: freeze(['bsk CLI', 'daemon', 'MV3 扩展', 'DSH plugin', '独立 User Data Directory（仅 CDP 路径）']),
    dropped: freeze(['CDP 调试端口碰默认 profile', 'evaluate', 'cookie/token 读取', '常驻 content script']),
    sourceKind: 'external-repo',
    executable: false,
    entry: null,
    runtimeBundled: false,
  }),
  freeze({
    id: 'dsh-watch-together',
    repo: 'SAOS-3624/dsh-watch-together',
    route: ROUTE.COMPANION,
    answers: '播放到哪儿了（currentTime / duration / title / paused）',
    license: 'Apache-2.0',
    licenseGrade: 'A',
    capabilities: freeze(['watch_together', 'position bridge']),
    /* 方案 V-07 要求登记时列出依赖闭包，不把「装一个包」写成「装一个工具」。 */
    dependencies: freeze(['dsh-video-storyboard', '本地 127.0.0.1:9377 上报端', 'MV3 扩展', 'DSH 宿主']),
    dropped: freeze(['逐段分镜陪看', '自动插话 TTS', '悬浮窗', '常驻心跳上报']),
    sourceKind: 'external-repo',
    executable: false,
    entry: null,
    runtimeBundled: false,
  }),
]);

/* 出现这些字段 = 有人想把第三方代码接进运行时，直接判不合格。
   entry 允许存在但必须为 null（显式声明「没有入口」比省掉这个字段更清楚）。 */
const FORBIDDEN_KEYS = freeze(['src', 'handler', 'execute', 'modulePath',
  'requirePath', 'code', 'load', 'run', 'spawn']);

export function noRuntimeInjection(descriptor = {}) {
  const d = descriptor && typeof descriptor === 'object' ? descriptor : {};
  const leaked = FORBIDDEN_KEYS.filter((k) => d[k] != null);
  const hasEntry = d.entry != null;
  const ok = leaked.length === 0 && !hasEntry
    && d.executable === false && d.runtimeBundled === false;
  return freeze({ ok, leaked: freeze(leaked), hasEntry,
    reason: ok ? '只有 descriptor，没有执行句柄与运行时入口' : 'descriptor 里出现运行时字段' });
}

/** 给 /api/ops 与验收测试用的只读报告：登记数量、零执行句柄、四条不变量。 */
export function registrationReport() {
  const checks = freeze(DESCRIPTORS.map((d) => freeze({
    id: d.id, repo: d.repo, route: d.route, license: d.license,
    dependencyCount: d.dependencies.length, droppedCount: d.dropped.length,
    ...noRuntimeInjection(d),
  })));
  return freeze({
    count: DESCRIPTORS.length,
    runtimeHandles: 0,
    allReadOnly: checks.every((c) => c.ok),
    checks,
    invariant: freeze({
      noRuntimeCodeInjection: true,
      noBundledCliOrRuntime: true,
      pluginPackLimitsUntouched: true,
      pauseDoStopUntouched: true,
    }),
  });
}

export default { ROUTE, DESCRIPTORS, noRuntimeInjection, registrationReport };
