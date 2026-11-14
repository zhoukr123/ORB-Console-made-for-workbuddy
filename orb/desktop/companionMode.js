/* 伙伴形态前端：主开关、按功能分组的子菜单、无气泡对话主体。
 *
 * 独立 classic script（在 panel.html 末尾加载，共享主脚本的 api() / post() 全局函数）。
 * 不往两万行内联主脚本里堆逻辑；新增 HTML 引用必须同步 pack.cjs 的 APP_FILES。
 *
 * 诚实原则：**桥没连上时绝不宣称「安全闸门已生效」**。
 * 伙伴态默认受限、按 token 逐项授权，闸门在桥侧 handle()；前端只是形态与授权的投影。
 * 桥不可达时只保留 UI 形态（无气泡等），并明确写出「闸门未生效」。
 */
(function () {
  'use strict';

  var KEY = 'orb.companionMode';
  var CHAR_KEY = 'orb.character';
  var DEFAULT_PERSONA = 'gentle';
  /* 只用于「服务端还没回显」时的占位显示；确认后一律用服务端返回的 personaName。 */
  var PERSONA_NAMES = {
    gentle: '温柔守护者', genki: '元气开心果', comrade: '上进小战友',
    guide: '智慧小向导', tsundere: '正能量傲娇', off: '纯工具（无人格）',
  };
  var ASSISTANT = 'assistant';
  var COMPANION = 'companion';
  var st = {
    mode: ASSISTANT, bridge: false, state: '', quiet: false, frozen: false,
    persona: DEFAULT_PERSONA, personaConfirmed: null,
  };

  function $(id) { return document.getElementById(id); }
  function readMode() {
    try { return localStorage.getItem(KEY) === COMPANION ? COMPANION : ASSISTANT; } catch (e) { return ASSISTANT; }
  }
  function writeMode(m) { try { localStorage.setItem(KEY, m); } catch (e) {} }
  /* 注意：cmMsg 已被「自定义模型」弹窗占用（panel.html 第 56 行），这里另起一个 id。 */
  function setMsg(s) { var el = $('cmModeMsg'); if (el) el.textContent = s || ''; }

  /* ---------- 按功能把现有开关收进子菜单 ----------
     只在运行时搬 DOM，不改原有 HTML 结构：id 不变，主脚本里按 id 绑定的事件全部照常工作。
     匹配 slothead 的文本前缀；没匹配上的统一进「其他设置」，绝不丢控件。 */
  var RULES = [
    ['expression', ['个性', 'AI 台词', '图标动图']],
    ['voice', ['声音', 'AI 在线语音合成', '实时字幕窗']],
    ['look', ['界面主题', '主题色', '渐变色搭配', '毛玻璃', '动效', '文字']],
  ];
  function groupName(label) {
    for (var i = 0; i < RULES.length; i++) {
      for (var j = 0; j < RULES[i][1].length; j++) {
        if (label.indexOf(RULES[i][1][j]) === 0) return RULES[i][0];
      }
    }
    return 'other';
  }

  /* ---------- 形态分区（2026-11-11 晚，按用户要求） ----------
     开伙伴模式只展示伙伴模式能调的内容，开助理模式只展示助理模式的。
     按 slothead 前缀匹配；没匹配到的默认 both —— 宁可多显示，也不要让用户找不到开关。
     这只是显示层取舍，安全不靠它：只读是桥侧 handle() 的强制闸门。 */
  var BOX_MODE = [
    ['AI 台词', 'assistant'],          /* 伙伴态不生成 persona_bundle，改了没有效果 */
    /* 设置项双模式共用（2026-11-12 按用户要求）：图标动图 / 声音 / 字幕都要能在
       伙伴态调。伙伴态「不发声」是发声链上的独立不变量（panel.html 的
       ttsCompanionMuted 四道闸 + 跃迁时 window.ttsStop），不靠把开关藏起来实现 ——
       藏起来只会让人以为设置丢了、切回助理态后又不知道声音为什么突然冒出来。
       ⚠️ 这条不变量和「出声授权」不是一回事：后者只有「声音」一个开关，
          前者是无条件静默，删一个不能顺手删另一个（2026-11-14 踩过）。 */
    ['图标动图', 'both'],
    ['声音', 'both'],
    ['AI 在线语音合成', 'both'],
    ['按人格指定音色', 'both'],
    ['实时字幕窗', 'both'],
    ['个性', 'both'],                   /* 人格两边都要选：助理态定气泡语气，伙伴态定对话人格 */
    ['界面主题', 'both'],
    ['主题色', 'both'],
    ['渐变色搭配', 'both'],
    ['毛玻璃', 'both'],
    ['动效', 'both'],
    ['文字', 'both'],
  ];
  function boxModeOf(label) {
    for (var i = 0; i < BOX_MODE.length; i++) {
      if (label.indexOf(BOX_MODE[i][0]) === 0) return BOX_MODE[i][1];
    }
    return 'both';
  }

  function arrange() {
    var pane = document.querySelector('.setpane[data-pane="persona"]');
    if (!pane) return;
    var boxes = Array.prototype.slice.call(pane.children).filter(function (el) {
      return el.classList && el.classList.contains('slotbox') && !el.classList.contains('cm-master');
    });
    boxes.forEach(function (box) {
      var head = box.querySelector('.slothead');
      var label = head ? String(head.textContent || '').trim() : '';
      box.setAttribute('data-cm-mode', boxModeOf(label));
      var slot = pane.querySelector('.cm-slot[data-group="' + groupName(label) + '"]');
      if (slot) slot.appendChild(box);
    });
    /* 个性页只有五块原有设置，按功能分完之后必然有空组；空子菜单不留空壳。
       分组规则仍保留，将来个性页新增区块会自动落进对应子菜单。 */
    Array.prototype.forEach.call(pane.querySelectorAll('.cm-submenu'), function (d) {
      var slot = d.querySelector('.cm-slot');
      var hasContent = slot && (slot.querySelector('.slotbox') || slot.querySelector('.field') || slot.querySelector('.note'));
      d.hidden = !hasContent;
    });
  }

  /* 形态分区：组级 mode + 组内单项 mode 一起决定显隐。
     组里所有内容都被藏掉时，整组也藏起来 —— 不留空壳子菜单。 */
  function applyModeVisibility() {
    var pane = document.querySelector('.setpane[data-pane="persona"]');
    if (!pane) return;
    var mode = st.mode;
    Array.prototype.forEach.call(pane.querySelectorAll('.cm-submenu'), function (d) {
      var gm = d.getAttribute('data-cm-mode') || 'both';
      var groupOk = (gm === 'both') || (gm === mode);
      var items = d.querySelectorAll('[data-cm-mode]');
      if (!items.length) {
        /* 组里没有带 mode 的单项（observe / affect / companion 这类静态控件组）：
           整组跟组级 mode 走。 */
        d.classList.toggle('cm-mode-off', !groupOk);
        return;
      }
      var any = false;
      Array.prototype.forEach.call(items, function (el) {
        var em = el.getAttribute('data-cm-mode') || 'both';
        var vis = groupOk && ((em === 'both') || (em === mode));
        el.classList.toggle('cm-mode-off', !vis);
        if (vis) any = true;
      });
      d.classList.toggle('cm-mode-off', !any);
    });
  }

  function applySnapshot(s) {
    if (!s || typeof s !== 'object') return;
    if (s.mode === ASSISTANT || s.mode === COMPANION) st.mode = s.mode;
    st.state = typeof s.state === 'string' ? s.state : '';
    st.quiet = st.state === 'companion-hidden';
    st.frozen = st.state === 'freeze';
  }

  /* 人格只以「枚举 id」发给服务端，人格文本由服务端按 id 查内置表拼进 system。
     这里读的是主脚本 charSave() 落的 orb.character，不碰主脚本内部变量。 */
  function readPersona() {
    try {
      var o = JSON.parse(localStorage.getItem(CHAR_KEY) || '{}');
      return (o && typeof o.persona === 'string' && o.persona) ? o.persona : DEFAULT_PERSONA;
    } catch (e) { return DEFAULT_PERSONA; }
  }

  function refreshPersonaLine(confirmed) {
    var line = $('cmPersonaLine'), val = $('cmPersonaValue');
    if (!line || !val) return;
    line.hidden = st.mode !== COMPANION;
    if (st.mode !== COMPANION) return;
    var local = readPersona();
    var c = confirmed;
    var rejected = !!(c && c.rejected);
    /* 用户在别处换了人格 → 旧的服务端回显已过期，回到「待确认」，不误报不一致。 */
    if (!rejected && c && c.id && c.id !== local) c = null;
    var name = (c && c.name) ? c.name : (PERSONA_NAMES[local] || '未知人格');
    val.textContent = name + (rejected ? ' · 请求的人格被服务端拒绝，已回退'
      : (!c ? ' · 待服务端确认' : ' · 服务端已确认'));
    line.classList.toggle('warn', rejected);
    st.persona = (c && c.id) || local;
  }

  /* 形态安全徽标：默认受限 / 已下放 N 项。授权集合以桥回读的 lastGranted 为准，
     这里不造第二份真相；读取失败时保留上次值（按更保守的受限口径显示）。 */
  function renderLockLine() {
    var lock = $('cmLockLine');
    if (!lock) return;
    if (st.mode !== COMPANION) { lock.hidden = true; return; }
    lock.hidden = false;
    lock.classList.toggle('warn', !st.bridge);
    var badge = lock.querySelector('.cm-lock-badge');
    var tip = lock.querySelector('.cm-lock-tip');
    if (!st.bridge) {
      if (badge) badge.textContent = '闸门未生效';
      if (tip) tip.textContent = '桥未连接，写操作不会被拦截。请勿在此形态下依赖安全保护，或先启动控制台后端。';
      return;
    }
    var n = lastGranted.length;
    if (badge) badge.textContent = n ? '已授权 ' + n + ' 项' : '默认受限';
    if (tip) tip.textContent = n
      ? '已按能力下放 ' + n + ' 项授权，其余行为仍受限；授权不落盘，重启回到默认受限。'
      : '未下放任何能力，此时等价于只读；可在下方「授权管理」逐项或按场景下放，无需切回助理形态。';
  }

  /* 上一次 paint 画出的形态。paint() 会被状态刷新反复调用，
     但「切入伙伴态要掐掉助理态残留音频」只该做一次。 */
  var prevPaintedMode = null;

  function paint() {
    /* 助理态已经入队 / 正在响的播报，切形态后不能继续念完。
       主脚本是普通 <script>，ttsStop() 挂在 window 上；这里不引入第二个
       音频状态，只负责在跃迁那一刻把发声权收回去。 */
    if (prevPaintedMode !== st.mode) {
      var entering = st.mode === COMPANION;
      prevPaintedMode = st.mode;
      /* 跃迁到伙伴态：掐掉正在响的音频并清空残留队列。
         出声链上另有四道总闸（ttsSpeak / ttsEnqueue / ttsPump / ttsStart），
         这里只负责「已经在响的那一句」—— 闸门拦不住半句已经开始的播报。 */
      if (entering) { try { if (typeof window.ttsStop === 'function') window.ttsStop(); } catch (e) {} }
      if (!entering) { try { stopCamera(); } catch (e) {} }
      try { renderCam(); } catch (e) {}
    }
    document.documentElement.setAttribute('data-companion', st.mode === COMPANION ? 'on' : 'off');
    /* 形态分区：伙伴态只留伙伴能调的，助理态只留助理能调的。 */
    applyModeVisibility();
    var a = $('cmAssistant'), c = $('cmCompanion');
    if (a && c) {
      a.classList.toggle('on', st.mode === ASSISTANT);
      c.classList.toggle('on', st.mode === COMPANION);
      a.setAttribute('aria-pressed', String(st.mode === ASSISTANT));
      c.setAttribute('aria-pressed', String(st.mode === COMPANION));
    }

    renderLockLine();

    var status = $('cmStatusLine');
    if (status) {
      status.textContent = '桥状态：' + (st.bridge ? '已连接' : '未连接')
        + ' · 形态：' + (st.mode === COMPANION ? '伙伴' : '助理')
        + (st.state ? ' · ' + st.state : '');
      status.classList.toggle('offline', !st.bridge);
    }

    var q = $('cmQuiet'), f = $('cmFreeze');
    if (q) {
      q.textContent = st.quiet ? '静默在场 开' : '静默在场 关';
      q.classList.toggle('on', st.quiet);
      q.disabled = st.mode !== COMPANION || !st.bridge || st.frozen;
    }
    if (f) {
      f.textContent = st.frozen ? '急停 开 · 点击解冻' : '急停 关';
      f.classList.toggle('on', st.frozen);
      f.disabled = !st.bridge;
    }
    refreshPersonaLine(st.personaConfirmed);
    paintProactive();
    /* 形态 / 急停任何一项变了，采集循环都要重新收敛 —— 非伙伴态一律不留定时器。 */
    applyWatchLoops();
  }

  /* ---------- 生命节律刷新（2026-11-12 裁剪） ----------
     「数字生命状态」21 行总览已下架：那些是内部计数，不是人机交互必需，
     用户不需要看见。桥里的状态量照常工作，这里只保留一件事 ——
     领取已签发的主动开口。名字沿用 refreshLife 是为了不改动 greet / setMode /
     init / refreshPanels 四处调用点，避免裁展示层时把主动开口一起砍断。 */
  function refreshLife() {
    drainProactive();
  }

  /* ---------- 伙伴形态 · 观察授权（2026-11-12 归并进授权管理） ----------
     两个开关默认关，值存在桥侧的 .companion-observe.json（重启保持）。
     开关本身写在闸门前的控制面：它是用户对自己设置的支配权，不是对数据的写。
     统计行（收帧 / 留帧 / 跳过 / 预算）已下架：内部计数不向用户摊开，
     桥侧仍照常统计与限流，只是面板不再展示。 */
  var OBSERVE_SCOPES = { screen: 'screen.observe', clipboard: 'clipboard.observe' };
  var observeState = { screen: false, clipboard: false, busy: false };

  function refreshObserve() {
    var bs = $('cmWatchScreen'), bc = $('cmWatchClip');
    if (!bs && !bc) return;
    if (typeof window.api !== 'function') return;
    window.api('/api/companion/life/observe').then(function (s) {
      if (!s || typeof s !== 'object') return;
      var prefs = s.prefs || {};
      observeState.screen = prefs[OBSERVE_SCOPES.screen] === 'auto';
      observeState.clipboard = prefs[OBSERVE_SCOPES.clipboard] === 'auto';
      /* 观察授权与上方逐项能力同款浅色卡片：开启时整行跟按钮一起变强调色。 */
      var sr = $('cmWatchScreenRow'), cr = $('cmWatchClipRow');
      if (bs) {
        bs.textContent = '全程查看 ' + (observeState.screen ? '开' : '关');
        bs.classList.toggle('on', observeState.screen);
        bs.disabled = observeState.busy || !st.bridge || st.frozen;
        if (sr) sr.classList.toggle('on', observeState.screen);
      }
      if (bc) {
        bc.textContent = '剪贴板观察 ' + (observeState.clipboard ? '开' : '关');
        bc.classList.toggle('on', observeState.clipboard);
        bc.disabled = observeState.busy || !st.bridge || st.frozen;
        if (cr) cr.classList.toggle('on', observeState.clipboard);
      }
      /* 开关的真实值来自桥（不是本地记忆），拉回来之后按它重启 / 停掉采集循环。 */
      applyWatchLoops();
    }).catch(function () { /* 桥不可达时安静降级，不把旧值伪装成新值 */ });
  }

  function toggleObserve(scope) {
    if (observeState.busy || !st.bridge || st.frozen) return;
    var cur = scope === OBSERVE_SCOPES.screen ? observeState.screen : observeState.clipboard;
    observeState.busy = true;
    refreshObserve();
    window.post('/api/companion/life/observe', { scope: scope, mode: cur ? 'off' : 'auto' })
      .then(function (r) {
        observeState.busy = false;
        if (!r || r.ok !== true) {
          setMsg('观察开关未生效：' + String((r && r.error) || '写入失败') + '，已回读真实状态');
          refreshObserve();
          return;
        }
        /* 真的写进去了才更新界面；写失败时 refreshObserve 会把界面拉回真实状态。 */
        refreshObserve();
        if (scope === OBSERVE_SCOPES.screen) {
          if (!observeState.screen) stopScreenWatch(); else startScreenWatch();
        } else if (!observeState.clipboard) {
          stopClipWatch();
        } else {
          pollClipboard();
        }
      }).catch(function () { observeState.busy = false; refreshObserve(); });
  }

  /* ---------- 摄像头（2026-11-13 用户授权项，2026-11-14 合并为单开关） ----------
     摄像头：开关本身就是授权 —— 打开时 grant sink:camera.observe，关闭时 revoke，
     和屏幕 / 剪贴板同一个口径。只取一帧 → 视觉模型描述 → 桥只收那句描述，
     **像素不出渲染进程、不落盘、不留帧**。
     出声不在这里管：唯一开关是「设置 声音与字幕 声音」。 */
  var camState = { on: false, stream: null, video: null, canvas: null, lastAt: 0, fails: 0, timer: null };
  var CAM = { minGapMs: 60 * 1000, maxFails: 3, width: 480, height: 360 };
  var CAM_PROMPT = '这是用户电脑摄像头拍到的一帧。用不超过 40 字中文客观描述：人是否在镜头前、'
    + '大概在做什么（比如看着屏幕、离开座位）。不要推测情绪、不要评价外貌、不要给建议，一条写完。看不清就直说看不清。';


  function renderCam() {
    var b = $('cmWatchCam'), row = $('cmWatchCamRow');
    /* 文案叫「看一眼」，和录屏那块叠画面的「摄像头小框」区分开 ——
       两处都叫「摄像头」时，用户没法判断自己开的是哪一个。 */
    if (b) { b.textContent = '看一眼 ' + (camState.on ? '开' : '关'); b.classList.toggle('on', camState.on); }
    if (row) row.classList.toggle('on', camState.on);
  }
  function toggleCamera() {
    if (camState.on) {
      stopCamera();
      /* 关闭即收回授权：和屏幕 / 剪贴板一个口径 —— 开关本身就是授权，
         不留一个「已经同意了、但没在用」的悬空许可。 */
      window.post('/api/companion/grant', { action: 'revoke', perm: 'sink:camera.observe' })
        .then(function () { return refreshGrants(); })
        .catch(function () {});
      note('摄像头已关，授权一并收回。');
      return;
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      note('这个环境没有摄像头采集能力。');
      return;
    }
    /* 打开即授权（2026-11-14）：以前要先去逐项清单里下放一次 sink:camera.observe，
       再回来点这个开关 —— 两处都写着「只看一眼不录像」，看起来像两个功能，
       实际是同一件事被拆成了两层。现在和屏幕 / 剪贴板统一成单一开关。 */
    window.post('/api/companion/grant', { action: 'grant', perm: 'sink:camera.observe' })
      .then(function () { return refreshGrants(); })
      .then(autoEnableProactive)
      .then(function () { startCamera(); })
      .catch(function (e) { note('摄像头授权失败：' + String((e && e.message) || e)); });
  }
  function startCamera() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      note('这台机器拿不到摄像头（没有可用的采集接口）。');
      return;
    }
    camState.on = true;
    camState.fails = 0;
    renderCam();
    tickCamera();
    if (camState.timer) { try { clearInterval(camState.timer); } catch (e) {} }
    camState.timer = setInterval(tickCamera, CAM.minGapMs);
  }
  function stopCamera() {
    camState.on = false;
    if (camState.timer) { try { clearInterval(camState.timer); } catch (e) {} camState.timer = null; }
    try { if (camState.stream) camState.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
    camState.stream = null;
    renderCam();
  }
  function tickCamera() {
    if (!camState.on || st.frozen || st.mode !== COMPANION) return;
    if (Date.now() - camState.lastAt < CAM.minGapMs) return;
    if (camState.fails >= CAM.maxFails) { stopCamera(); note('摄像头连着失败，先关掉了。'); return; }
    if (typeof window.askVlm !== 'function') return;
    /* 设备由设置页的「摄像头」选择决定，与摄像头小框读同一份 OrbCamPick 偏好；
       模块缺席时回退到原来的默认约束，行为不打折。 */
    var camConstraint = (window.OrbCamPick && typeof window.OrbCamPick.video === 'function')
      ? window.OrbCamPick.video({ width: 640, height: 480 })
      : { width: 640, height: 480 };
    var getStream = camState.stream ? Promise.resolve(camState.stream)
      : navigator.mediaDevices.getUserMedia({ video: camConstraint, audio: false });
    getStream.then(function (s) {
      camState.stream = s;
      if (!camState.video) {
        camState.video = document.createElement('video');
        camState.video.muted = true;
        camState.video.playsInline = true;
      }
      camState.video.srcObject = s;
      return camState.video.play().catch(function () {});
    }).then(function () {
      return new Promise(function (res) { setTimeout(res, 220); });
    }).then(function () {
      if (!camState.canvas) camState.canvas = document.createElement('canvas');
      var c = camState.canvas;
      c.width = CAM.width; c.height = CAM.height;
      var ctx = c.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(camState.video, 0, 0, CAM.width, CAM.height);
      var url = c.toDataURL('image/jpeg', 0.7);
      return window.askVlm([{ role: 'user', content: [
        { type: 'text', text: CAM_PROMPT },
        { type: 'image_url', image_url: { url: url } },
      ] }]);
    }).then(function (r) {
      var txt = r && (typeof r === 'string' ? r : (r.text || ''));
      if (!txt) return null;
      camState.lastAt = Date.now();
      camState.fails = 0;
      return window.post('/api/companion/life/camera', { text: String(txt), at: camState.lastAt });
    }).catch(function () { camState.fails += 1; });
  }

  /* ---------- 屏幕采帧：授权即全程 ----------
     用户把「全程查看」打开之后，伙伴在**伙伴形态存续期间一直在看** —— 不是「看一眼」按钮，
     也不是「点一次才看一帧」。节奏自适应：
       · 静止：4 秒一帧，只算变化分（零模型、零外发、零落盘）；
       · 一旦判定画面真的换了（突变 / 运动 / 首帧）：接下来 9 秒提到 1.5 秒一帧，
         把「刚换过去那几秒发生了什么」看全，然后自动退回慢档。
     像素在喂给桥算完分之后立刻丢弃 —— 这里没有任何地方保存过截图。

     真正「看见内容」的是 describeFrame()：只对**留下来的那一帧**调一次视觉模型，
     拿回不超过 60 字的客观描述，交给桥存进内存环形。这一步有硬预算
     （12 秒最小间隔 / 10 分钟最多 8 次），因为「每一步都截图喂视觉」那条路子的
     成本会高出两个数量级（Reflex 2026 基准：550,976 vs 12,151 input tokens，45×）。 */
  var screenTimer = null;
  /* 兜底节拍：桥不可达时用它，保证「不因为一次 HTTP 失败就永久停摆」。 */
  var SCREEN_FALLBACK_MS = 4000;
  var SCREEN_MIN_MS = 1000;
  var SCREEN_MAX_MS = 30000;
  var SCREEN_BOOST_MS = 1500;
  var BOOST_WINDOW_MS = 9000;
  var boostUntil = 0;
  var shotState = { fed: 0, kept: 0, boost: 0, described: 0, layer: { uia: 0, ocr: 0, vlm: 0 } };
  /* 事件驱动的观测量。prevIdleMs 用来抓「idle 突然归零」这个信号 —— 没有键盘钩子的
     机器上，这是「用户刚动过」最可靠的等价物（鼠标钩子只覆盖鼠标，键盘靠它兜）。 */
  var cadState = { idleMs: 0, prevIdleMs: -1, inputAt: 0, exe: '', title: '', digest: '', plan: null, loops: 0 };

  /* 视觉描述预算（前端这份是「别发出去」，桥侧那份是「收不收」）。
     窗口内超了就不发 —— 不排队，因为没有哪条描述值得晚 5 分钟才进上下文。 */
  var VIS = { minGapMs: 12000, windowMs: 600000, windowMax: 8 };
  var visState = { lastAt: 0, stamps: [], calls: 0, fails: 0, lastError: '' };

  /* 视觉闸门统计：L0 结构化优先，L0 拿不到才落 OCR，再拿不到才落视觉。
     layer 三档计数直接进 getObserve，界面能看出「这次看的是哪一层」。 */
  var visionGate = {
    vision: 0, structured: 0, ocr: 0,
    record: function (k) {
      if (k === 'vision') this.vision += 1;
      else if (k === 'ocr') this.ocr += 1;
      else this.structured += 1;
    },
  };

  var SEE_PROMPT = '这是一张用户当前的屏幕截图（已缩小）。用不超过 60 字中文客观描述画面里'
    + '最显眼的内容：主要是什么窗口、正在做什么、有没有报错或异常。'
    + '不要推测用户意图，不要评价，不要给建议，不要用格式符号，一条写完。'
    + '看不清就直说看不清。';

  function visAllowed(t) {
    while (visState.stamps.length && t - visState.stamps[0] > VIS.windowMs) visState.stamps.shift();
    if (visState.lastAt && t - visState.lastAt < VIS.minGapMs) return false;
    if (visState.stamps.length >= VIS.windowMax) return false;
    return true;
  }

  /* BGRA → JPEG data URL。只在这一步短暂驻留内存，转完就交给下一次请求，
     函数返回后没有任何变量还引用着像素。 */
  function bgraToDataUrl(b64, w, h) {
    try {
      var raw = atob(String(b64 || ''));
      if (!raw || raw.length < w * h * 4) return '';
      var cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      var ctx = cv.getContext('2d');
      var img = ctx.createImageData(w, h);
      var d = img.data;
      for (var i = 0, j = 0; i < w * h; i += 1, j += 4) {
        d[j] = raw.charCodeAt(j + 2);      /* R ← B */
        d[j + 1] = raw.charCodeAt(j + 1);  /* G ← G */
        d[j + 2] = raw.charCodeAt(j);      /* B ← R */
        d[j + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
      return cv.toDataURL('image/jpeg', 0.7);
    } catch (e) { return ''; }
  }

  function trimText(s, max) {
    var t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return t.length > max ? t.slice(0, max) : t;
  }

  /* 距上一次真实输入过了多久。idle 突然变小 = 用户刚动过。 */
  function probeIdle() {
    var orb = window.orb || {};
    if (typeof orb.inputIdleMs !== 'function') return Promise.resolve(-1);
    return Promise.resolve(orb.inputIdleMs()).then(function (r) {
      if (!r || r.ok !== true || typeof r.idleMs !== 'number') return -1;
      var idle = r.idleMs;
      if (cadState.prevIdleMs >= 0 && idle + 300 < cadState.prevIdleMs) cadState.inputAt = Date.now();
      cadState.prevIdleMs = idle;
      cadState.idleMs = idle;
      return idle;
    }).catch(function () { return -1; });
  }

  /* 前台应用：per-app 感知哈希缓存的 key。读不到就留空，桥会按 other 档处理。 */
  function probeApp() {
    var orb = window.orb || {};
    if (typeof orb.screenAppInfo !== 'function') return Promise.resolve(null);
    return Promise.resolve(orb.screenAppInfo()).then(function (r) {
      if (!r || r.ok !== true) return null;
      cadState.exe = String(r.exe || '');
      cadState.title = trimText(r.title, 120);
      return r;
    }).catch(function () { return null; });
  }

  /* 问桥「下一步该不该看、看哪层、隔多久」。桥不可达时返回 null，调用方走兜底节拍。 */
  function askPlan(at, changed, boost) {
    var body = {
      exe: cadState.exe, title: cadState.title,
      idleMs: cadState.idleMs, inputAt: cadState.inputAt || undefined,
      changed: changed === true, digest: cadState.digest, boost: boost === true, at: at,
    };
    return window.post('/api/companion/life/observe/plan', body).then(function (p) {
      return (p && p.ok === true) ? p : null;
    }).catch(function () { return null; });
  }

  /* L0：UIA 无障碍树直读。零截图 / 零 OCR / 零视觉，最快也最省。 */
  function tryUia() {
    var orb = window.orb || {};
    if (typeof orb.screenAxText !== 'function') return Promise.resolve('');
    return orb.screenAxText().then(function (stx) {
      return (stx && stx.ok && stx.text) ? trimText(stx.text, 240) : '';
    }).catch(function () { return ''; });
  }

  /* L1：本地 OCR。UIA 拿不到（画布 / 图片 / 自绘界面）时用它。
     比视觉便宜两个数量级，但比 UIA 贵，所以有独立最小间隔（8 秒）别把 CPU 摁死。 */
  var ocrState = { lastAt: 0, calls: 0, fails: 0 };
  var OCR_MIN_GAP_MS = 8000;
  function tryOcr(t) {
    var orb = window.orb || {};
    if (typeof orb.screenOcrText !== 'function') return Promise.resolve('');
    if (ocrState.lastAt && t - ocrState.lastAt < OCR_MIN_GAP_MS) return Promise.resolve('');
    ocrState.lastAt = t;
    ocrState.calls += 1;
    return Promise.resolve(orb.screenOcrText({ width: 1280, height: 720 })).then(function (r) {
      if (r && r.ok === true && r.text) return trimText(r.text, 240);
      ocrState.fails += 1;
      return '';
    }).catch(function () { ocrState.fails += 1; return ''; });
  }

  /* L2：视觉兜底。只在 L0 / L1 都拿不到时才走，且受视觉预算约束（12s / 10min 8 次）。
     返回描述文本（拿不到就返回空串），**不在这里发请求** —— 发不发由 describeFrame 统一决定。 */
  function visionFallback(v, t) {
    if (typeof window.askVlm !== 'function') return Promise.resolve('');
    if (!visAllowed(t)) return Promise.resolve('');
    visionGate.record('vision');
    visState.lastAt = t;
    visState.stamps.push(t);
    visState.calls += 1;
    var orb = window.orb || {};
    /* 重抓一张大的：算分用 320×180 够便宜，看图要 960×540 才可能看清大致内容。 */
    return orb.capFrame({ width: 960, height: 540 }).then(function (big) {
      if (!big || big.ok !== true) return '';
      var url = bgraToDataUrl(big.bgra, big.w, big.h);
      if (!url) return '';
      return window.askVlm([{ role: 'user', content: [
        { type: 'text', text: SEE_PROMPT },
        { type: 'image_url', image_url: { url: url } },
      ] }]);
    }).then(function (r) {
      var txt = r && (typeof r === 'string' ? r : (r.text || ''));
      return txt ? trimText(txt, 240) : '';
    }).catch(function (e) {
      visState.fails += 1;
      visState.lastError = String((e && e.message) || e).slice(0, 120);
      return '';
    });
  }

  /* 一次解析，两处落地（2026-11-13 用户口径「解析优先」）：
     ① 描述环形（给主动开口当素材，受预算约束）；
     ② 证据缓存（按内容哈希备好，提问那一刻直接可引用，零额外模型调用）。
     解析永远先做完 —— 要不要说、说什么，是后面策略层的事。 */
  function postNote(text, v, layer) {
    shotState.described += 1;
    if (shotState.layer[layer] != null) shotState.layer[layer] += 1;
    var via = layer === 'ocr' ? 'ocr-screen' : layer === 'vlm' ? 'vlm-screen' : 'uia-screen';
    /* 证据缓存：只存文本 + 当前帧指纹，不存像素、不落盘。 */
    window.post('/api/companion/life/observe/evidence', {
      digest: cadState.digest, exe: cadState.exe, title: cadState.title,
      uiaText: layer === 'uia' ? String(text) : '',
      ocrText: layer === 'ocr' ? String(text) : '',
      vlmText: layer === 'vlm' ? String(text) : '',
      layer: layer, at: Date.now(),
    }).catch(function () { return null; });
    return window.post('/api/companion/life/observe/note', {
      text: String(text), score: v && v.score, reason: v && v.reason, via: via, at: Date.now(),
    }).catch(function () { return null; });
  }

  /* 三层阶梯：按桥给的起始层开始，拿不到就往下一层掉。
     任何一层成功就停 —— 不再为「同一件事」多花一分钱。 */
  function describeFrame(v, startLayer) {
    var t = Date.now();
    var order = startLayer === 'ocr' ? ['ocr', 'vlm'] : ['uia', 'ocr', 'vlm'];
    function step(i) {
      if (i >= order.length) return Promise.resolve(null);
      var layer = order[i];
      var p;
      if (layer === 'uia') p = tryUia();
      else if (layer === 'ocr') p = tryOcr(t);
      else p = visionFallback(v, t);
      return p.then(function (txt) {
        if (txt) {
          if (layer !== 'vlm') visionGate.record(layer);
          return postNote(txt, v, layer);
        }
        return step(i + 1);
      }).catch(function () { return step(i + 1); });
    }
    return step(0);
  }

  function grabFrame() {
    var orb = window.orb || {};
    if (typeof orb.capFrame !== 'function') return Promise.resolve(null);
    return orb.capFrame({ width: 320, height: 180 }).then(function (r) {
      if (!r || r.ok !== true || !r.bgra || !r.w || !r.h) return null;
      return window.post('/api/companion/life/observe/frame', {
        w: r.w, h: r.h, bgra: r.bgra, at: Date.now(), ref: r.ref || '',
      });
    }).catch(function () { return null; });
  }

  function onFrame(res, plan) {
    if (!res || res.ok !== true) return null;
    shotState.fed += 1;
    if (res.digest) cadState.digest = String(res.digest);
    if (res.kept !== true) return null;
    shotState.kept += 1;
    /* 画面真的换了：提频盯几秒，把「换过去之后发生了什么」看全。 */
    boostUntil = Date.now() + BOOST_WINDOW_MS;
    shotState.boost += 1;
    /* 这时才值得再问一次「要不要看内容」——changed=true 能绕过 per-app 的 TTL，
       但过不了 per-app 的指纹缓存（同一应用同一画面切来切去不重复看）。 */
    return askPlan(Date.now(), true, true).then(function (p2) {
      var use = p2 || plan;
      if (!use || use.describe === false) return null;
      return describeFrame(res, use.layer);
    }).catch(function () { return null; });
  }

  /* 采集循环：每一轮先问桥「下一步」，再按答复决定截不截、隔多久。
     节奏完全由服务端裁定 —— 事件驱动（刚有输入就提频）、per-app 档位、
     人走开降频这三条都写在 screenCadence.mjs 里，渲染层只执行。 */
  function screenLoop() {
    if (!observeState.screen || st.mode !== COMPANION || st.frozen) { screenTimer = null; return; }
    var at = Date.now();
    cadState.loops += 1;
    return Promise.all([probeIdle(), probeApp()]).then(function () {
      return askPlan(at, false, at < boostUntil);
    }).then(function (plan) {
      cadState.plan = plan;
      var delay = plan ? Number(plan.delayMs) : SCREEN_FALLBACK_MS;
      if (!isFinite(delay) || delay <= 0) delay = SCREEN_FALLBACK_MS;
      delay = Math.max(SCREEN_MIN_MS, Math.min(SCREEN_MAX_MS, delay));
      if (plan && plan.capture === false) {
        screenTimer = setTimeout(screenLoop, delay);
        return null;
      }
      return grabFrame().then(function (res) {
        onFrame(res, plan);
        var next = (res && res.kept && Date.now() < boostUntil) ? SCREEN_BOOST_MS : delay;
        screenTimer = setTimeout(screenLoop, Math.max(SCREEN_MIN_MS, next));
      });
    }).catch(function () {
      screenTimer = setTimeout(screenLoop, SCREEN_FALLBACK_MS);
    });
  }

  function startScreenWatch() {
    if (screenTimer || st.mode !== COMPANION) return;
    var orb = window.orb || {};
    if (typeof orb.capFrame !== 'function') return;   /* 没有抓帧能力就不假装在观察 */
    screenLoop();
  }
  function stopScreenWatch() {
    if (screenTimer) { clearTimeout(screenTimer); screenTimer = null; }
    /* 停采就清感知节奏缓存：否则下次打开会以为「刚才看过」而跳过第一眼。 */
    cadState.digest = '';
    cadState.plan = null;
    cadState.prevIdleMs = -1;
  }

  /* ---------- 剪贴板 ----------
     读的是当前剪贴板文本，读到就**立刻**转成指纹交出去；原文不落在任何变量之外。
     只在开关开着的时候读，关掉即停。 */
  var clipTimer = null;
  var CLIP_INTERVAL_MS = 3000;

  function pollClipboard() {
    if (st.mode !== COMPANION || !observeState.clipboard || st.frozen) return;
    var orb = window.orb || {};
    if (typeof orb.readClipboard !== 'function') return;   // 没有直读通道就不猜
    var p = null;
    try { p = orb.readClipboard(); } catch (e) { p = null; }
    if (!p || typeof p.then !== 'function') return;
    p.then(function (text) {
      var t = typeof text === 'string' ? text : '';
      if (!t) return;
      /* 只把文本交给桥转成指纹；这里不留副本、不写变量、不打日志。 */
      window.post('/api/companion/life/observe/clipboard', { text: t, at: Date.now() }).catch(function () {});
    }).catch(function () {});
  }
  function startClipWatch() {
    if (clipTimer || st.mode !== COMPANION) return;
    clipTimer = setInterval(pollClipboard, CLIP_INTERVAL_MS);
    pollClipboard();
  }
  function stopClipWatch() {
    if (clipTimer) { clearInterval(clipTimer); clipTimer = null; }
  }

  /* 采集循环的唯一开关点：形态 / 急停 / 两个开关任何一项变了，都从这里重新收敛。
     非伙伴态、急停、开关关 —— 三个条件任意一个成立就不采，不留后台定时器。 */
  function applyWatchLoops() {
    if (st.mode !== COMPANION || st.frozen) {
      stopScreenWatch(); stopClipWatch();
      return;
    }
    if (observeState.screen) startScreenWatch(); else stopScreenWatch();
    if (observeState.clipboard) startClipWatch(); else stopClipWatch();
  }

  /* ---------- 伙伴形态 · 情绪与状态 ----------
     九维 + 快变量是模拟状态量，心境与数值条完整展示、恒显示（2026-11-12）。
     「状态显示」开关已下架：它与本区展示职责重叠，且会把状态藏成假关。
     数值条只用 textContent + style.width，不拼 innerHTML。 */
  var DIM_LABEL = {
    closeness: '亲近', trust: '信任', energy: '精力', calm: '平静', curiosity: '好奇',
    warmth: '温度', playfulness: '玩心', guard: '戒备', steadiness: '稳定',
    arousal: '唤醒', impulse: '冲动',
  };

  function affectBar(key, v) {
    var row = document.createElement('div');
    row.className = 'cm-affect-bar';
    var k = document.createElement('span'); k.className = 'k';
    k.textContent = DIM_LABEL[key] || key;
    var track = document.createElement('span'); track.className = 'track';
    var fill = document.createElement('span'); fill.className = 'fill';
    /* 值域按 -1..1 处理（模拟参数可能变负），映射到 0..100% 只为好看。 */
    var pct = Math.round(Math.max(0, Math.min(1, (Number(v) + 1) / 2)) * 100);
    fill.style.width = pct + '%';
    track.appendChild(fill);
    var num = document.createElement('span'); num.className = 'v';
    num.textContent = (Number(v) || 0).toFixed(2);
    row.appendChild(k); row.appendChild(track); row.appendChild(num);
    return row;
  }

  /* 五档心境的用户调整入口：只绑一次监听（refreshAffect 会被 refreshPanels 反复调）。 */
  var moodSelectBound = false;
  function syncMoodSelect(s) {
    var sel = $('cmMoodSelect'), hint = $('cmMoodHint');
    if (!sel) return;
    if (!moodSelectBound) {
      moodSelectBound = true;
      sel.addEventListener('change', function () {
        if (typeof window.post !== 'function') return;
        /* 只传档位，不传任何"时效" —— 一次调整就是一次真实位移，没有到期这回事。 */
        window.post('/api/companion/life/affect-mood', {
          mood: String(sel.value || ''),
        }).then(function () { refreshAffect(); }).catch(function () {});
      });
    }
    var o = s.userMood || null;
    sel.value = o && o.label ? String(o.label) : '';
    if (hint) {
      if (o && o.label) {
        hint.textContent = o.settled
          ? '你上次调到「' + o.label + '」，之后已经由对话接管 ' + (Number(o.eventsSince) || 0) + ' 次'
          : '已调成「' + o.label + '」，之后照常随对话与背景变化';
      } else if (o) {
        hint.textContent = '已拉回基线，之后照常随对话与背景变化';
      } else {
        hint.textContent = '自动：说的话、时段、久离、屏幕与关系变化都会影响心境';
      }
    }
  }

  function refreshAffect() {
    var mood = $('cmAffectMood'), bars = $('cmAffectBars');
    if (!mood && !bars) return;
    if (typeof window.api !== 'function') return;
    window.api('/api/companion/life/affect-state').then(function (s) {
      if (!s || s.ok !== true) return;
      var m = s.mood || {};
      syncMoodSelect(s);
      if (mood) {
        mood.textContent = (m.label || '平稳')
          + (m.userSet === true ? ' · 你刚调成' : (m.settled === true ? ' · 已由对话接管' : ' · 自动'))
          + ' · 日志 ' + ((s.journal && s.journal.entries) || 0) + ' 条'
          + (s.simulated === true ? ' · 模拟量' : '');
      }
      if (!bars) return;
      bars.textContent = '';
      var dims = s.dims || {}, fast = s.fast || {};
      Object.keys(dims).forEach(function (k) { bars.appendChild(affectBar(k, dims[k])); });
      Object.keys(fast).forEach(function (k) { bars.appendChild(affectBar(k, fast[k])); });
    }).catch(function () {});
  }

  /* ---------- 生活痕迹 → 七层记忆 ----------
     桥把痕迹导出成 fact 条目（只含 kind / source / ref / 时间，绝无叙述），
     这里按 seq 增量写进渲染进程的七层记忆库。已同步到哪个 seq 记在 localStorage：
     重复同步不会产生重复条目（fact_key = life-trace:<seq> 幂等）。 */
  var TRACE_SEQ_KEY = 'orb.traceMemSeq';

  function syncTraces() {
    if (typeof window.memoryAdd !== 'function' || typeof window.api !== 'function') return;
    var since = 0;
    try { since = Math.max(0, Number(localStorage.getItem(TRACE_SEQ_KEY)) || 0); } catch (e) {}
    window.api('/api/companion/life/traces?memory=1&since=' + since).then(function (s) {
      if (!s || !Array.isArray(s.memoryRows) || !s.memoryRows.length) return;
      var maxSeq = since;
      var i = 0;
      function step() {
        if (i >= s.memoryRows.length) {
          try { localStorage.setItem(TRACE_SEQ_KEY, String(maxSeq)); } catch (e) {}
          return;
        }
        var row = s.memoryRows[i];
        i += 1;
        var seqNum = Number(String(row.fact_key || '').replace('life-trace:', '')) || 0;
        if (seqNum > maxSeq) maxSeq = seqNum;
        try {
          var p = window.memoryAdd({
            level: row.level, title: row.title, content: row.content,
            fact_key: row.fact_key, keywords: row.keywords, importance: row.importance,
          });
          if (p && typeof p.then === 'function') p.then(step).catch(step);
          else step();
        } catch (e) { step(); }
      }
      step();
    }).catch(function () {});
  }

  /* ---------- 绘图：把 ```orb-draw 代码块渲染成真 PNG ----------
     模型只写指令；渲染在服务端确定性完成（不是文生图模型）。
     失败时**明确说失败**，绝不悄悄删掉代码块假装图已经出来了。 */
  var DRAW_RE = /```orb-draw\s*([\s\S]*?)```/;

  function drawBlock(text) {
    var m = DRAW_RE.exec(String(text || ''));
    if (!m) return null;
    var spec = null;
    try { spec = JSON.parse(m[1]); } catch (e) { spec = null; }
    return { raw: m[1], spec: spec, before: String(text).slice(0, m.index), after: String(text).slice(m.index + m[0].length) };
  }

  function mountDraw(container, spec) {
    if (!container || !spec) return;
    window.post('/api/companion/draw', { spec: spec }).then(function (r) {
      var box = document.createElement('div');
      box.className = 'cm-draw';
      if (!r || r.ok !== true) {
        var err = document.createElement('div');
        err.className = 'cm-draw-bar';
        err.textContent = '图画不出来：' + String((r && (r.code || r.error)) || '未知原因');
        box.appendChild(err);
        container.appendChild(box);
        return;
      }
      var img = document.createElement('img');
      img.alt = 'AI 绘制的图';
      img.src = 'data:' + (r.mime || 'image/png') + ';base64,' + r.png;
      box.appendChild(img);
      var bar = document.createElement('div');
      bar.className = 'cm-draw-bar';
      var info = document.createElement('span');
      info.textContent = r.w + '×' + r.h + ' · ' + Math.round((r.bytes || 0) / 1024) + ' KB'
        + (r.unsupportedGlyphs ? ' · ' + r.unsupportedGlyphs + ' 个字符画不出（中文请在正文说明）' : '')
        + ' · 确定性渲染非文生图';
      var sp = document.createElement('span'); sp.className = 'sp';
      var btn = document.createElement('button');
      btn.type = 'button'; btn.textContent = '保存 PNG';
      btn.onclick = function () {
        try {
          var a = document.createElement('a');
          a.href = img.src;
          a.download = 'orb-draw-' + Date.now() + '.png';
          document.body.appendChild(a); a.click(); document.body.removeChild(a);
        } catch (e) {}
      };
      bar.appendChild(info); bar.appendChild(sp); bar.appendChild(btn);
      box.appendChild(bar);
      container.appendChild(box);
    }).catch(function () {});
  }

  /* 一条已完成的消息：把代码块从正文里摘掉，正文照常显示，图挂在下面。 */
  function attachDrawTo(node, text) {
    if (!node || !text) return;
    var d = drawBlock(text);
    if (!d) return;
    var body = node.querySelector ? node.querySelector('.body') : null;
    if (body) body.textContent = (d.before + d.after).trim() || '（图见下）';
    if (d.spec) mountDraw(node, d.spec);
    else {
      var box = document.createElement('div');
      box.className = 'cm-draw';
      var err = document.createElement('div');
      err.className = 'cm-draw-bar';
      err.textContent = '绘图指令不是合法 JSON，图没有生成。';
      box.appendChild(err); node.appendChild(box);
    }
  }

  /* 常驻主动表达：领取宿主已签发 GRANT 且过完 M4/政策的白名单模板文本。
     默认 observe 模式队列恒空 —— 不会凭空弹话；只有用户显式切到 auto 并授权后才有。
     文本一律 textContent 落地，绝不 innerHTML（防注入）。领取即出队，不重复投放。 */
  function drainProactive() {
    if (st.mode !== COMPANION || !st.bridge || typeof window.post !== 'function') return Promise.resolve();
    try {
      return window.post('/api/companion/life/proactivity', { action: 'drain' }).then(function (r) {
        if (!r || r.ok !== true || !Array.isArray(r.items)) return;
        r.items.forEach(function (it) {
          if (!it || typeof it.text !== 'string' || !it.text || !it.id) return;
          say(it);
        });
      }).catch(function () {});
    } catch (e) { return Promise.resolve(); }
  }

  /* 常驻领取：以前只在 init / 形态切换 / 问候 三个瞬间领一次，桥侧 5 分钟节律
     新签发的候选根本没人取 —— 表现就是「除了开场第一句再不主动开口」。
     这里挂 30 秒轮询：形态不对 / 桥断 / 上一轮没回来就安静跳过，不叠请求。 */
  var proactiveTimer = null, proactiveBusy = false, proactiveOn = false;
  var proactiveBusyAt = 0;
  var proactiveGrantId = '', proactiveRenewAt = 0;
  /* 桥回给的最后一条候选理由（人类可读），只用于按钮 title 的解释。 */
  var proactiveLastWhy = '';
  /* 用户一旦手动关掉主动开口，就不再自动替他打开（尊重显式选择）。 */
  var proactiveUserOff = false;

  /* 点不动的原因要说出来（2026-11-14）。以前这里直接 b.disabled = true，
     但全站没有 [disabled] 的样式 —— 按钮看起来和可点的一模一样，点下去
     一点反馈都没有，用户只能得出"按键坏了"这个结论。现在改成永不 disabled：
     只要点得到，就一定给一句人话解释为什么现在开不了。

     2026-11-14 补两条（用户第二次反馈「点主动开口又没反应」）：
     桥侧对 proactivity 的 mode/grant 写入要求 !isReadOnly()，而 isReadOnly()
     = 急停 || (伙伴态 && 一个授权都没有)。也就是说**只读态下点这个键必然 403**，
     以前只在顶部飘一行技术错误，看起来就是"没反应"。现在点击前就把原因写在
     按钮上，并且明说下一步该做什么 —— 否则用户只会反复点。 */
  function proactiveBlocker() {
    if (st.mode !== COMPANION) return '主动开口只在伙伴形态下有效：先在左上角切到伙伴形态';
    if (!st.bridge) return '控制台还没连上本地服务，等它连上再点';
    if (st.frozen) return '急停状态下开不了：先解冻，再点';
    if (!lastGranted || lastGranted.length === 0) {
      return '只读态下开不了：先在「授权管理」里下放任意一项能力（一项就够），再回来点';
    }
    return '';
  }

  /* 点下去「没反应」的最后一环：解释文案写在顶部的 #cmModeMsg 里，
     而按钮在下面的子菜单中 —— 用户的视线在手指上，不在页面顶上。
     所以被拦时先在按钮自己身上说一句短的，2.6 秒后恢复，保证「点了就有变化」。 */
  var proactiveFlashTimer = null;
  function flashProactive(msg) {
    var b = $('cmProactive');
    if (!b) return;
    if (proactiveFlashTimer) { clearTimeout(proactiveFlashTimer); proactiveFlashTimer = null; }
    b.textContent = msg;
    b.classList.add('blocked');
    proactiveFlashTimer = setTimeout(function () {
      proactiveFlashTimer = null;
      paintProactive();
    }, 2600);
  }

  function paintProactive() {
    var b = $('cmProactive');
    if (!b) return;
    b.textContent = '主动开口 ' + (proactiveOn ? '开' : '关');
    b.classList.toggle('on', proactiveOn);
    var why = proactiveLocked() ? '正在切换…' : proactiveBlocker();
    b.classList.toggle('blocked', !!why);
    b.setAttribute('aria-disabled', why ? 'true' : 'false');
    /* 开着却一直不出声时，用户最想知道「刚才为什么没说」。
       桥回给的 recent 里每条都带 reasonText（价值不足 / 正在专注 / 刚说过话…），
       把它挂到 title 上，不必去翻日志。 */
    var tail = proactiveLastWhy ? '最近一次判定：' + proactiveLastWhy : '';
    b.title = why || ('开启后伙伴才会在授权在场、非静默、非急停时按节律主动说一句'
      + (tail ? '。' + tail : ''));
  }

  /* busy 看门狗：请求挂住（桥半死 / 系统休眠唤醒）时 proactiveBusy 会永远为真，
     按钮就永久停在「正在切换…」，点也点不动 —— 又是一条「没反应」。
     20 秒还没回来就当它失败放行，用户能再点一次。 */
  function proactiveLocked() {
    if (!proactiveBusy) return false;
    if (Date.now() - proactiveBusyAt < 20000) return true;
    proactiveBusy = false; proactiveBusyAt = 0;
    return false;
  }
  function markProactiveBusy(on) {
    proactiveBusy = on;
    proactiveBusyAt = on ? Date.now() : 0;
  }

  function refreshProactive() {
    if (typeof window.api !== 'function') return Promise.resolve();
    return window.api('/api/companion/life/proactivity').then(function (s) {
      proactiveOn = !!(s && s.autoEmit === true && s.grants && s.grants.active > 0);
      var last = (s && Array.isArray(s.recent) && s.recent.length) ? s.recent[s.recent.length - 1] : null;
      proactiveLastWhy = last && last.reasonText ? String(last.reasonText) : '';
      paintProactive();
    }).catch(function () { proactiveOn = false; paintProactive(); });
  }

  async function issueProactiveGrant() {
    var g = await window.post('/api/companion/life/proactivity', { action: 'grant' });
    if (!g || g.ok !== true) throw new Error((g && (g.reason || g.error)) || '签发被拒绝');
    proactiveGrantId = (g.grant && g.grant.id) || '';
    var m = await window.post('/api/companion/life/proactivity', { action: 'mode', mode: 'auto' });
    if (!m || m.ok !== true) throw new Error((m && (m.reason || m.error)) || '切换被拒绝');
    proactiveRenewAt = Date.now() + 20 * 60 * 1000;   // GRANT 默认 30 分钟，提前续
  }

  /* 主动开口默认自动开启（2026-11-13 用户要求）：进入伙伴形态且已下放任意能力
     （非只读）时自动签发 GRANT + 切 auto；用户可一键关掉，关掉后不再自动恢复。
     fail-closed 仍由后端守：只读态改配置会被 403，未签发 GRANT 时 auto 一律拒绝。 */
  async function setProactive(on) {
    proactiveUserOff = !on;
    /* 已经在切换：不能静默 return —— 那是最典型的「点了没反应」。 */
    if (proactiveLocked()) { setMsg('上一步还没回来，稍等一下再点。'); flashProactive('稍等一下'); return; }
    markProactiveBusy(true); paintProactive();
    try {
      if (on) {
        await issueProactiveGrant();
        setMsg('主动开口已开启：只在授权在场、非静默、非急停时按节律说一句。');
      } else {
        await window.post('/api/companion/life/proactivity', { action: 'mode', mode: 'observe' });
        if (proactiveGrantId) {
          await window.post('/api/companion/life/proactivity', { action: 'revoke', id: proactiveGrantId });
        }
        proactiveGrantId = ''; proactiveRenewAt = 0;
        setMsg('主动开口已关闭。');
      }
    } catch (e) {
      /* 桥的 403 原文是给开发者看的（"配置 / GRANT 签发 / 事件注入未开放授权"）。
         用户看的是「我点了按钮」，所以要翻译成下一步动作，而不是贴一段内部术语。 */
      var raw = String((e && e.message) || e);
      if (/readOnly|只读|伙伴形态默认受限|未开放授权/.test(raw)) {
        setMsg('只读态下开不了主动开口：先在「授权管理」里下放任意一项能力，再回来点。');
      } else {
        setMsg('主动开口设置失败：' + raw);
      }
    } finally {
      markProactiveBusy(false);
    }
    await refreshProactive();
  }

  /* 轮询里顺手续期：GRANT 过期后 auto 会被 revalidate 打回，不续就会「开一阵又不出声」。
     只在用户主动开过的情况下续，绝不替用户打开。 */
  function proactiveTick() {
    if (st.mode !== COMPANION || !st.bridge || proactiveLocked()) return;
    markProactiveBusy(true);
    Promise.resolve(drainProactive())
      .then(function () {
        if (!proactiveOn || Date.now() < proactiveRenewAt) return null;
        return issueProactiveGrant();
      })
      .catch(function () {})
      .then(function () { markProactiveBusy(false); paintProactive(); });
  }

  function startProactiveLoop() {
    if (proactiveTimer) return;
    proactiveTimer = setInterval(proactiveTick, 30000);
  }

  /* 默认自动开口：进伙伴形态 / 刚下放能力时自动尝试开启，用户手动关过就不再自动开。
     只读（未下放任何能力）时后端会 403，这里静默跳过——不打扰、不报错。
     幂等：已开 / 正在开 / 用户已关 / 形态不对，都直接返回。 */
  async function autoEnableProactive() {
    if (proactiveUserOff || proactiveOn || proactiveLocked()) return;
    if (st.mode !== COMPANION || !st.bridge || st.frozen || st.quiet) return;
    if (!lastGranted || lastGranted.length === 0) return;   // 只读 → 后端会拒绝，跳过
    markProactiveBusy(true); paintProactive();
    try {
      await issueProactiveGrant();
      await refreshProactive();
      if (proactiveOn) setMsg('主动开口已默认开启（可随时点「主动开口」关掉）。');
    } catch (e) {
      /* 只读 / 桥拒绝：保持关闭，不弹错。 */
      await refreshProactive().catch(function () {});
    } finally {
      markProactiveBusy(false); paintProactive();
    }
  }

  /* 「该不该说」已经由 proactivity 的确定性 Gate 判定完了（零模型、可核对），
     这里只负责「说出来」：把模板事实交给模型说成人话，并且**带着此刻屏幕上的理解** ——
     屏幕内容不是被念出来的，而是融进它这句话里的。
     失败就退回模板文本：宁可朴素，也不能没声音，更不能自己编一句。 */
  /* 面板侧模型档：#wbmodel 首项「默认（跟随 CLI）」的 value 是空串。
     空值必须显式声明成哨兵，后端才知道「这是面板，接受 CLI 默认档」；
     裸 HTTP 请求不带 model 仍按 fail-closed 拒绝（见 sanitizeModelId）。
     聊天与主动开口两条链路共用，避免只修一条、另一条继续报 companion-no-model。 */
  function currentModelId() {
    try {
      var wm = document.getElementById('wbmodel');
      var v = wm && wm.value ? String(wm.value) : '';
      /* 自定义项按用户起的名字生成，可能含中文 / 空格；sanitizeModelId 只收 ASCII。
         配置存在时后端直接走 custom 分支、忽略 model 档；配置读不到时也不能让
         这个非法 id 把请求打回 companion-no-model —— 统一回 CLI 默认档。 */
      if (!v || v === '__custom__' || v.indexOf('custom-local:') === 0
          || !/^[a-z0-9][a-z0-9._:-]{0,63}$/.test(v)) return 'cli-default';
      return v;
    } catch (e) { return 'cli-default'; }
  }

  /* 当前会话 id：来自面板的历史记录（ctxHistId）。读不到就回空串，
     桥那边会当作「还没绑定」——不假装有会话、也不写到别人的会话上。 */
  function currentSessionId() {
    try {
      if (typeof ctxHistId === 'string' && ctxHistId) return ctxHistId;
      return '';
    } catch (e) { return ''; }
  }

  function say(it) {
    var fallback = function () {
      try { window.addMsg('Orb', escText(it.text), 'orb'); } catch (e) {}
    };
    if (typeof window.post !== 'function') { fallback(); return; }
    window.post('/api/companion/chat', {
      proactive: true, utteranceId: it.id, persona: readPersona(),
      model: currentModelId(), sessionId: currentSessionId(),
    }).then(function (r) {
      if (r && r.ok === true && typeof r.text === 'string' && r.text.trim()) {
        try { window.addMsg('Orb', escText(r.text), 'orb'); } catch (e) {}
        return;
      }
      fallback();
    }).catch(fallback);
  }

  /* 伙伴形态的主动表达：结构事件先过 M4 时机判定，放行才由 M5 给一句白名单文本。
     它作为对话主体的一条消息出现（无气泡），不是额外浮层。 */
  function greet() {
    if (st.mode !== COMPANION || !st.bridge || typeof window.post !== 'function') return;
    try {
      window.post('/api/companion/life/event', {
        event: 'session.greet', intent: 'ambient', value: 0.9, interruption: 0, userState: 'idle',
      }).then(function (r) {
        if (r && r.ok === true && r.admitted === true && r.text) {
          try { window.addMsg('Orb', escText(r.text), 'orb'); } catch (e) {}
        }
        refreshLife();
      }).catch(function () { refreshLife(); });
    } catch (e) { refreshLife(); }
  }

  function bridgePost(path, body) {
    if (typeof window.post !== 'function') return Promise.reject(new Error('面板 API 尚未就绪'));
    return window.post(path, body);
  }

  async function setMode(next) {
    if (next !== ASSISTANT && next !== COMPANION) return;
    try {
      var r = await bridgePost('/api/companion/mode', { mode: next });
      if (!r || r.ok !== true) throw new Error((r && (r.error || r.reason)) || '桥拒绝了形态切换');
      st.bridge = true;
      /* 先以控制面确认的形态为准，再用 snapshot 补细粒度状态；
         老版本桥 / 测试桩不返回 snapshot 时也不会出现「提示进了伙伴、UI 还是助理」。 */
      st.mode = next;
      st.state = '';
      st.quiet = false;
      st.frozen = false;
      applySnapshot(r.snapshot);
      writeMode(st.mode);
      setMsg(next === COMPANION ? '已进入伙伴形态 · 授权形态 · 对话即主体' : '已回到助理形态');
      refreshLife();
      syncMic();
      refreshGrants();
      if (next === COMPANION) {
        greet(); autoEnableProactive();
        /* 进伙伴态先轻预热 CLI：把二进制冷启动摊在此刻，而不是用户第一句话。 */
        try { window.post('/api/wb-prewarm', {}).catch(function () {}); } catch (e) {}
      }
    } catch (e) {
      /* 桥不可达：本地 UI 形态照常切换，但不宣称只读生效。 */
      st.bridge = false;
      st.mode = next;
      st.state = '';
      st.quiet = false;
      st.frozen = false;
      writeMode(next);
      setMsg('桥未连接：安全闸门未启用，形态仅在本地界面生效。'
        + (e && e.message ? '（' + e.message + '）' : ''));
      refreshLife();
    }
    paint();
  }

  async function stateAction(action) {
    try {
      var r = await bridgePost('/api/companion/state', { action: action });
      if (!r || r.ok !== true) throw new Error((r && (r.error || r.reason)) || '桥拒绝了状态切换');
      st.bridge = true;
      applySnapshot(r.snapshot);
      writeMode(st.mode);
      setMsg(action === 'hide' ? '已进入静默在场：后台合法任务不暂停，也不补发隐藏期表达'
        : action === 'show' ? '已恢复在场'
        : action === 'freeze' ? '已急停：不产生新副作用'
        : '已解冻，回到中性助理态');
    } catch (e) {
      setMsg('状态切换失败：' + String((e && e.message) || e));
    }
    paint();
  }

  /* ---------- 授权管理 ----------
     把可下放给伙伴的「部分行为」列成开关，点击授权 / 收回（后端 /api/companion/grant）。
     授权不落盘，重启回到受限；每项只放开一个具体能力，不提供「完全权限」。 */
  var GRANT_CATALOG = [
    { perm: 'sink:plugin.install', label: '安装 / 卸载插件', desc: '从市场或本地包安装插件（安装本身仍过真实闸门）', danger: 'mid' },
    { perm: 'op:plugin.market.install', label: '触发「市场安装」动作', desc: '允许伙伴发起 plugin.market.install', danger: 'mid' },
    { perm: 'op:plugin.pack.install', label: '触发「本地包安装」', desc: '允许伙伴发起 plugin.pack.install', danger: 'mid' },
    { perm: 'sink:file.write', label: '写文件', desc: '允许伙伴写本地文件', danger: 'high' },
    { perm: 'sink:shell.exec', label: '执行命令', desc: '允许伙伴执行命令 / 脚本', danger: 'high' },
    { perm: 'sink:outbox.send', label: '代发消息 / 邮件', desc: '允许伙伴以你的名义外发', danger: 'high' },
    { perm: 'sink:api_call_register', label: '注册外部 API 调用', desc: '允许伙伴登记外部接口调用', danger: 'high' },
    { perm: 'sink:persona.write', label: '修改人格配置', desc: '允许伙伴改人格参数', danger: 'mid' },
    { perm: 'sink:memory.append', label: '追加记忆', desc: '允许伙伴往记忆层追加内容', danger: 'low' },
    /* 2026-11-13：伙伴态电脑操纵。看 / 动分离，默认全部关，逐项下放。 */
    { perm: 'op:plugin.run', label: '运行已装插件', desc: '允许伙伴调用注册表里的插件（内置只读插件不需此项）', danger: 'mid' },
    { perm: 'sink:desktop.observe', label: '读取屏幕 / 窗口', desc: '只读前台窗口与屏幕文本，不碰键鼠', danger: 'mid' },
    { perm: 'sink:desktop.control', label: '操纵键鼠 / 启动应用', desc: '会真实改变桌面状态，七层风控齐备后才可执行', danger: 'high' },
    { perm: 'op:desktop.enable', label: '打开电脑操纵开关', desc: '能力开关本身也要显式授权，默认关闭', danger: 'high' },
    { perm: 'op:desktop.execute', label: '执行桌面动作', desc: '每次执行还需一次性审批票，登录 / 付款硬拒', danger: 'high' },
    { perm: 'op:desktop.observe', label: '触发只读观察', desc: '允许发起 screen.read / window.list', danger: 'mid' },
    /* 摄像头不在这张清单里（2026-11-14）：它由「看一眼」开关自己授予 / 收回，
       和屏幕、剪贴板同一个口径。清单里再放一条相同的说明，只会让人以为
       这是两个不同的功能，然后问「这两个有什么区别」。 */
  ];

  /* 场景 = 一组明确的 token，一次下发（后端 grantMany/revokeMany）。
     刻意不含「全部权限」：每个场景都只覆盖一组具名能力。 */
  var GRANT_SCENES = [
    { id: 'dev', label: '开发协作', hint: '装插件 · 跑命令 · 写文件',
      perms: ['sink:plugin.install', 'op:plugin.market.install', 'op:plugin.pack.install', 'sink:shell.exec', 'sink:file.write'] },
    { id: 'docs', label: '资料整理', hint: '装插件 · 写文件 · 记笔记',
      perms: ['sink:plugin.install', 'op:plugin.market.install', 'sink:file.write', 'sink:memory.append'] },
    { id: 'calm', label: '安静陪伴', hint: '只记笔记与人格微调，不执行不外发',
      perms: ['sink:memory.append', 'sink:persona.write'] },
    { id: 'desktop', label: '电脑协作', hint: '看屏 · 动键鼠 · 一次性审批票 · 敏感操作硬拒',
      perms: ['sink:desktop.observe', 'op:desktop.observe', 'sink:desktop.control',
        'op:desktop.enable', 'op:desktop.execute'] },
  ];
  var lastGranted = [];

  function renderGrants(granted) {
    var box = $('cmGrantList');
    if (!box) return;
    var set = new Set(granted || []);
    box.innerHTML = '';
    GRANT_CATALOG.forEach(function (g) {
      var on = set.has(g.perm);
      var row = document.createElement('div');
      row.className = 'cm-grant-row' + (on ? ' on' : '');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip' + (on ? ' on' : '') + (g.danger === 'high' ? ' danger' : '');
      btn.textContent = (on ? '已授权 · ' : '未授权 · ') + g.label;
      btn.title = g.desc + '（' + g.perm + '）';
      btn.setAttribute('data-perm', g.perm);
      var tip = document.createElement('div');
      tip.className = 'cm-grant-desc';
      tip.textContent = g.desc;
      row.appendChild(btn);
      row.appendChild(tip);
      box.appendChild(row);
    });
  }

  async function refreshGrants() {
    var box = $('cmGrantList');
    if (!box) return;
    try {
      if (typeof window.post !== 'function') throw new Error('面板 API 未就绪');
      var r = await window.post('/api/companion/grant', { action: 'list' });
      lastGranted = (r && Array.isArray(r.granted) ? r.granted : []).slice();
      renderGrants(lastGranted);
      renderGrantScenes(lastGranted);
      renderLockLine();
      /* 主动开口能不能点，取决于「有没有下放过任意一项能力」（桥侧只读判据）。
         授权一变就要重画，否则按钮还挂着上一轮的 blocked / 可点状态。 */
      paintProactive();
    } catch (e) {
      box.innerHTML = '<div class="slotmsg">授权读取失败：' + escText(String((e && e.message) || e)) + '</div>';
      renderLockLine();
    }
  }

  function renderGrantScenes(granted) {
    var box = $('cmGrantScenes');
    if (!box) return;
    var set = new Set(granted || []);
    var html = GRANT_SCENES.map(function (s) {
      var on = s.perms.every(function (p) { return set.has(p); });
      return '<button type="button" class="chip' + (on ? ' on' : '') + '" data-scene="' + s.id + '"'
        + ' title="' + escText(s.hint + '（' + s.perms.length + ' 项能力）') + '">'
        + (on ? '已启用 · ' : '') + escText(s.label) + '</button>';
    }).join('');
    html += '<button type="button" class="chip" data-act="revokeAll" title="收回当前全部授权，回到受限">全部收回</button>';
    box.innerHTML = html;
  }

  /* 场景按钮也是动态渲染的：绑在容器上一次性生效。 */
  function bindGrantSceneClicks() {
    var box = $('cmGrantScenes');
    if (!box || box.getAttribute('data-bound') === '1') return;
    box.setAttribute('data-bound', '1');
    box.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-scene],button[data-act]') : null;
      if (!btn) return;
      var body;
      if (btn.getAttribute('data-act') === 'revokeAll') {
        if (!lastGranted.length) { setMsg('当前没有任何授权'); return; }
        body = { action: 'revokeMany', perms: lastGranted.slice() };
      } else {
        var sid = btn.getAttribute('data-scene');
        var s = GRANT_SCENES.find(function (x) { return x.id === sid; });
        if (!s) return;
        var on = btn.classList.contains('on');
        body = { action: on ? 'revokeMany' : 'grantMany', perms: s.perms.slice() };
      }
      window.post('/api/companion/grant', body)
        .then(function () { return refreshGrants(); })
        .then(autoEnableProactive)   // 刚下放能力 → 默认自动开口
        .catch(function (e) { setMsg('场景授权失败：' + String((e && e.message) || e)); });
    });
  }

  /* 事件委托：chip 是动态渲染的，绑在容器上一次性生效。 */
  function bindGrantClicks() {
    var box = $('cmGrantList');
    if (!box || box.getAttribute('data-bound') === '1') return;
    box.setAttribute('data-bound', '1');
    box.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-perm]') : null;
      if (!btn) return;
      var perm = btn.getAttribute('data-perm');
      if (!perm) return;
      var on = btn.classList.contains('on');
      window.post('/api/companion/grant', { action: on ? 'revoke' : 'grant', perm: perm })
        .then(function () { return refreshGrants(); })
        .then(autoEnableProactive)   // 刚下放能力 → 默认自动开口
        .catch(function (e) { setMsg('授权操作失败：' + String((e && e.message) || e)); });
    });
  }

  async function init() {
    arrange();
    st.mode = readMode();
    paint();
    /* 桥是安全闸门与授权集合的真相源。启动时拉一次，并以上次保存的形态为准同步回桥 ——
       桥重启后默认是助理态，不把用户偏好同步过去就会出现「界面是伙伴、后端是助理」。 */
    try {
      if (typeof window.api !== 'function') throw new Error('面板 API 尚未就绪');
      var s = await window.api('/api/companion/status');
      if (!s || s.ok !== true) throw new Error('状态不可用');
      st.bridge = true;
      if (s.mode !== st.mode) {
        var r = await window.post('/api/companion/mode', { mode: st.mode });
        applySnapshot(r && r.ok === true ? r.snapshot : s);
      } else {
        applySnapshot(s);
      }
      setMsg('');
    } catch (e) {
      st.bridge = false;
      setMsg('桥未连接：安全闸门未启用，形态仅在本地界面生效。');
    }
    refreshLife();
    /* 新三块：观察开关（含统计）/ 情绪与状态 / 生活痕迹同步记忆。
       全部在桥不可达时安静降级，不影响主界面。 */
    refreshObserve();
    refreshAffect();
    syncTraces();
    syncMic();
    bindGrantClicks();
    bindGrantSceneClicks();
    refreshGrants();
    refreshProactive();
    startProactiveLoop();
    if (st.mode === COMPANION) autoEnableProactive();
    paint();
  }

  /* ---------- 伙伴形态对话分流 ----------
     只把 text / history 两个白名单字段发往 /api/companion/chat；
     展示层自己转义，不信模型返回的 HTML。 */
  function escText(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function collectHistory() {
    try {
      var nodes = document.querySelectorAll('#msgs .msg.me, #msgs .msg.orb');
      var out = [];
      /* 只带最近 8 句、每句 800 字：12×4000 会把 prefill 拉到几万字，聊越久越慢。
         服务端 CHAT.HISTORY_MAX / CONTENT_MAX 仍是安全上限，这里只是主动收窄。 */
      for (var i = Math.max(0, nodes.length - 8); i < nodes.length; i++) {
        var n = nodes[i];
        var body = n.querySelector('.body');
        var content = body ? String(body.textContent || '').trim() : '';
        if (!content) continue;
        out.push({ role: n.classList.contains('me') ? 'user' : 'assistant', content: content.slice(0, 800) });
      }
      return out;
    } catch (e) { return []; }
  }

  function note(text, cls) {
    try { if (typeof window.addMsg === 'function') window.addMsg('Orb', escText(text), cls || 'sys'); } catch (e) {}
  }

  /* 对话气泡里不准出现内部信息：命令行 / 路径 / 提示词 / 历史角色标签 / 堆栈。
     服务端已经回安全短句，这里再做一道白名单式收敛（后端升级前后都不会漏）。
     真正的原因只进状态行，不摊进对话。 */
  var CHAT_FAIL_FALLBACK = '这轮没接上话，再问一次吧。';
  function safeChatErrorText(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s || s.length > 60) return CHAT_FAIL_FALLBACK;
    if (/Command failed|codebuddy|\\|--|\/api\/|用户[:：]|助手[:：]|Error:|https?:|\.exe|系统提示|模拟值/i.test(s)) {
      return CHAT_FAIL_FALLBACK;
    }
    return s;
  }
  function noteChatFail(r) { note(safeChatErrorText(r && r.error)); }

  /* ---------- 流式消息装配 ----------
     首个 delta 到达才建消息节点，之后原地追加：不产生空气泡、不重复输出。
     textContent 天然转义，模型输出永远不当 HTML 解析。 */
  var live = null;
  function livePush(d) {
    var s = String(d == null ? '' : d);
    if (!s) return;
    try {
      if (!live) {
        window.addMsg('Orb', escText(s), 'orb');
        var nodes = document.querySelectorAll('#msgs .msg.orb');
        var node = nodes.length ? nodes[nodes.length - 1] : null;
        live = { node: node, body: node ? node.querySelector('.body') : null, text: s };
      } else {
        live.text += s;
        if (live.body) live.body.textContent = live.text;
      }
      if (live.node && live.node.__msg) live.node.__msg.text = live.text.slice(0, 4000);
      var box = document.getElementById('msgs');
      if (box) box.scrollTop = box.scrollHeight;
    } catch (e) {}
  }
  /* 流式 done 帧若带服务端终检后的安全文本，原地替换（不新增气泡、不重复输出）。
     textContent 天然转义，替换内容永远不会当 HTML 解析。 */
  function liveReplace(d) {
    var s = String(d == null ? '' : d);
    if (!live) { livePush(s); return; }
    try {
      live.text = s;
      if (live.body) live.body.textContent = s;
      if (live.node && live.node.__msg) live.node.__msg.text = s.slice(0, 4000);
    } catch (e) {}
  }
  function liveFinish() {
    /* 收尾时统一尝试把 ```orb-draw 代码块渲染成真 PNG：
       所有对话路径（流式 done / 整段回退 / 出错）都汇到这里，只接一次就够。 */
    var node = live ? live.node : null;
    var text = live ? live.text : '';
    live = null;
    try { if (typeof save === 'function') save(); } catch (e) {}
    if (node && text) attachDrawTo(node, text);
  }
  function applyPersona(r) {
    if (!r || !r.persona) return;
    st.personaConfirmed = { id: r.persona, name: r.personaName, rejected: !!r.personaRejected };
    refreshPersonaLine(st.personaConfirmed);
  }
  /* 原整段通道：流式不可用 / 桥返回普通 JSON 时回退，语义与旧版一致。 */
  function legacyChat(payload) {
    try {
      window.post('/api/companion/chat', payload).then(function (r) {
        if (!r || r.ok !== true) { noteChatFail(r); liveFinish(); return; }
        applyPersona(r);
        if (!live) livePush(r.text);   // 流式一个字都没收到才补整段，避免重复输出
        liveFinish();
      }).catch(function (e) {
        noteChatFail(e); liveFinish();
      });
    } catch (e) { noteChatFail(e); liveFinish(); }
  }
  function streamChat(payload) {
    var dec = new TextDecoder(), buf = '', settled = false;
    function fallback() {
      if (settled) return;
      settled = true;
      if (live) { note('连接中断，已保留已收到的内容'); liveFinish(); return; }
      legacyChat(payload);
    }
    function handleJson(r) {
      r.json().then(function (j) {
        settled = true;
        if (!j || j.ok !== true) { noteChatFail(j); return; }
        applyPersona(j);
        if (j.text) livePush(j.text);
        liveFinish();
      }).catch(fallback);
    }
    try {
      window.postStream('/api/companion/chat/stream', payload).then(function (r) {
        if (!r.ok) { handleJson(r); return; }
        var ct = String(r.headers && r.headers.get ? (r.headers.get('content-type') || '') : '');
        if (ct.indexOf('text/event-stream') < 0 || !r.body || typeof r.body.getReader !== 'function') {
          handleJson(r); return;
        }
        var reader = r.body.getReader();
        function pump() {
          reader.read().then(function (ev) {
            if (ev.done) { settled = true; liveFinish(); return; }
            buf += dec.decode(ev.value, { stream: true });
            var i;
            while ((i = buf.indexOf('\n')) >= 0) {
              var line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
              if (line.indexOf('data:') !== 0) continue;
              var raw = line.slice(5).trim();
              if (!raw) continue;
              var m; try { m = JSON.parse(raw); } catch (e) { continue; }
              if (m.type === 'meta') applyPersona(m);
              else if (m.type === 'delta') livePush(m.text);
              else if (m.type === 'done') {
                settled = true;
                if (!live && m.text) livePush(m.text);
                else if (live && m.guardedText) liveReplace(m.guardedText);
                liveFinish();
              } else if (m.type === 'error') {
                settled = true; noteChatFail(m); liveFinish();
              }
            }
            return pump();
          }).catch(fallback);
        }
        return pump();
      }).catch(fallback);
    } catch (e) { fallback(); }
  }

  /* ---------- 屏幕证据：**选择性**预热（2026-11-13 用户口径） ----------
     不是每轮都看，也不是一直看。只有这句话在指屏幕（「你看到什么」「我这个报错」…）
     时，才在发送前花最多 300ms 补一次**最便宜**的证据（UIA 通常 40~150ms，本地 OCR 兜底）。
     其余情况一毫秒都不等 —— 「立刻回答」的前提是「这一轮根本不需要看」。 */
  var EV = { deadlineMs: 300, minGapMs: 4000, lastWarmAt: 0, inflight: null, warmed: 0, skipped: 0 };
  var EV_HINTS = ['你看到', '你看见', '屏幕上', '屏幕里', '这个页面', '当前窗口', '这个窗口',
    '我在干嘛', '我在做什么', '我在干什么', '你看一眼', '你看一下', '帮我看看这个',
    '我这边显示', '这个报错', '这个弹窗', '这个界面', '这张图', '图标', '什么颜色',
    '长什么样', '布局', '截图'];

  /* 解析优先：判据是「手上的证据够不够新」，而不是「这句话提没提屏幕」。
     只要证据旧了（>4 秒没刷新过）就先补一次最便宜的；够新就直接用，一秒都不等。
     EV_HINTS 保留给「紧急补看」用：只有用户在问屏幕相关的事时，才允许把 deadline 放宽到 600ms。 */
  function evidenceNeeded(text) {
    var q = String(text || '');
    if (!q) return false;
    for (var i = 0; i < EV_HINTS.length; i += 1) if (q.indexOf(EV_HINTS[i]) >= 0) return true;
    return false;
  }
  function evidenceStale() {
    return !EV.lastWarmAt || (Date.now() - EV.lastWarmAt) > EV.minGapMs;
  }

  function postEvidence(uia, ocr, layer) {
    return window.post('/api/companion/life/observe/evidence', {
      digest: cadState.digest, exe: cadState.exe, title: cadState.title,
      uiaText: uia, ocrText: ocr, layer: layer, at: Date.now(),
    }).catch(function () { return null; });
  }

  /* 补一次证据。urgency='high' 时（用户在问屏幕的事）允许等更久换更准。 */
  function warmEvidence(text, urgency) {
    if (!observeState.screen || st.frozen || st.mode !== COMPANION) return Promise.resolve(false);
    if (!evidenceStale()) { EV.skipped += 1; return Promise.resolve(false); }
    var deadline = urgency === 'high' ? 600 : EV.deadlineMs;
    if (EV.inflight) return EV.inflight;
    var t0 = Date.now();
    var orb = window.orb || {};
    EV.inflight = Promise.resolve(typeof orb.screenAxText === 'function' ? orb.screenAxText() : null)
      .then(function (stx) {
        var uia = stx && stx.ok && stx.text ? trimText(stx.text, 240) : '';
        if (uia) return postEvidence(uia, '', 'uia');
        /* UIA 空了（自绘界面 / 图片 / 画布）→ 本地 OCR；超了 deadline 就不硬等。 */
        if (Date.now() - t0 > deadline) return null;
        return Promise.resolve(typeof orb.screenOcrText === 'function'
          ? orb.screenOcrText({ width: 1280, height: 720 }) : null).then(function (r) {
          var ocr = r && r.ok && r.text ? trimText(r.text, 240) : '';
          return ocr ? postEvidence('', ocr, 'ocr') : null;
        });
      })
      .catch(function () { return null; })
      .then(function (x) {
        EV.inflight = null;
        EV.lastWarmAt = Date.now();
        if (x) EV.warmed += 1;
        return !!x;
      });
    return EV.inflight;
  }

  /* send() 会同步调用：返回 true = 已接管这轮输入，不再走任务派发。 */
  function companionChat(text) {
    if (st.mode !== COMPANION) return false;
    var t = String(text == null ? '' : text).trim();
    var hasAttach = false;
    try { hasAttach = typeof attaches !== 'undefined' && attaches && attaches.length > 0; } catch (e) {}
    if (!t && !hasAttach) return false;
    var inp = $('input');
    if (inp) {
      inp.value = '';
      try { if (typeof window.autoGrow === 'function') window.autoGrow(); } catch (e) {}
    }
    /* 附件属于「要动手」的载荷，伙伴对话通道只处理文字；不静默丢，给一句说明。 */
    if (hasAttach) { note('伙伴对话通道只处理文字，不处理附件；切回助理形态后再发送。'); return true; }
    if (!t) return true;
    if (!st.bridge) {
      try { window.addMsg('我', escText(t), 'me'); } catch (e) {}
      note('桥未连接，对话通道不可用；启动控制台后端或切回助理模式。');
      return true;
    }
    /* 历史必须先收集，否则刚 addMsg 的当前句会被算进历史里重复一遍。 */
    var history = collectHistory();
    /* 只发枚举 id；人格文本由服务端查内置表拼进 system，前端不传任何提示词。 */
    var persona = readPersona();
    try { window.addMsg('我', escText(t), 'me'); } catch (e) {}
    live = null;
    var payload = { text: t, history: history, persona: persona };
    /* 会话 id：情绪按会话存 —— 同一条会话关掉控制台再打开仍然接着，
       换一条会话就是从那条会话自己的情绪继续，不串味。 */
    payload.sessionId = currentSessionId();
    /* 默认（跟随 CLI）也要显式发哨兵，否则后端拿不到 model 就回 companion-no-model，
       用户没配自定义模型也聊不了。后端据此省略 --model，走 CLI 默认档的受限纯文本调用。 */
    payload.model = currentModelId();
    /* 打断恢复：用户是不是在它**还在说话**的时候插的话 —— 这个事实只有面板知道。
       桥只拿这个布尔值去修「上一轮送到哪」，不碰任何正文。 */
    try {
      if (typeof window.ttsBusy === 'function') payload.speaking = window.ttsBusy() === true;
    } catch (e) {}
    var go = function () {
      if (typeof window.postStream === 'function') streamChat(payload);
      else legacyChat(payload);
    };
    /* 解析优先：证据够新就立刻发（0 等待）；旧了就先补最便宜的一层（UIA，40~150ms）。
       用户在问屏幕相关的事时放宽到 600ms —— 那种时候准比快更重要。 */
    var urgent = evidenceNeeded(t) ? 'high' : 'normal';
    var cap = urgent === 'high' ? 620 : 320;
    Promise.race([warmEvidence(t, urgent), new Promise(function (r) { setTimeout(r, cap); })])
      .then(go, go);
    return true;
  }

  /* ---------- 实时听（ASR 输入）----------
     伴侣模式专用：点麦克风说话，Web Speech API 转写后作为伴侣聊天输入（听，不是让伙伴说）。
     不支持的浏览器给出提示，不报错中断。 */
  var micBtn = $('companionMic');
  var micRec = null, micListening = false;
  function micSupported() { return !!(window.SpeechRecognition || window.webkitSpeechRecognition); }
  function setMicState(on) {
    micListening = on;
    if (micBtn) micBtn.classList.toggle('listening', on);
  }
  function stopListen() {
    if (micRec && micListening) { try { micRec.stop(); } catch (e) {} }
    setMicState(false);
  }
  function startListen() {
    if (!micSupported()) { note('当前浏览器不支持语音识别（Web Speech API），无法实时听。'); return; }
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    var rec = new SR();
    rec.lang = (navigator.language || 'zh-CN').slice(0, 5) || 'zh-CN';
    rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
    var acc = '';
    rec.onresult = function (ev) {
      var txt = '';
      for (var i = ev.resultIndex; i < ev.results.length; i++) txt += ev.results[i][0].transcript;
      acc = txt;
    };
    rec.onerror = function (e) {
      var m = (e && e.error) || 'error';
      if (m !== 'no-speech' && m !== 'aborted') note('语音识别出错：' + m);
      setMicState(false);
    };
    rec.onend = function () {
      setMicState(false);
      var t = String(acc || '').trim();
      if (t) companionChat(t);   // 直接作为伴侣聊天输入发送
    };
    micRec = rec;
    try { rec.start(); setMicState(true); }
    catch (e) { note('无法启动语音识别：' + String((e && e.message) || e)); setMicState(false); }
  }
  if (micBtn) {
    micBtn.addEventListener('click', function () {
      if (micListening) stopListen(); else startListen();
    });
  }
  /* 模式切换时同步麦克风按钮可见性：仅伴侣模式显示。 */
  function syncMic() {
    if (!micBtn) return;
    var show = st.mode === COMPANION;
    micBtn.hidden = !show;
    if (!show) stopListen();
  }

  function bind(id, fn) { var el = $(id); if (el) el.addEventListener('click', fn); }
  bind('cmAssistant', function () { setMode(ASSISTANT); });
  bind('cmCompanion', function () { setMode(COMPANION); });
  bind('cmQuiet', function () { stateAction(st.quiet ? 'show' : 'hide'); });
  bind('cmFreeze', function () { stateAction(st.frozen ? 'thaw' : 'freeze'); });
  bind('cmProactive', function () {
    var why = proactiveBlocker();
    if (why) {
      setMsg(why);
      /* 短句贴在按钮上：顶部那行解释用户未必看得见（视线在手指上）。 */
      flashProactive(!st.bridge ? '没连上服务'
        : st.frozen ? '先解冻'
          : st.mode !== COMPANION ? '切到伙伴形态'
            : '先下放一项能力');
      return;
    }
    setProactive(!proactiveOn);
  });
  /* 看与不看：两个开关只改自己的 scope，关掉立刻停掉面板侧的采集定时器。 */
  bind('cmWatchScreen', function () { toggleObserve(OBSERVE_SCOPES.screen); });
  bind('cmWatchClip', function () { toggleObserve(OBSERVE_SCOPES.clipboard); });
  /* 摄像头：和屏幕分开，默认关；打开即授权、关闭即收回，不再要求两步。 */
  bind('cmWatchCam', function () { toggleCamera(); });
  /* 打开授权管理时回读桥的真实授权 / 观察状态。数字生命总览已下架，
     主动开口领取由 refreshLife() 在初始化 / 形态切换 / 问候时独立完成，
     不再依赖某个可折叠总览被打开。 */
  var grantBox = $('cmGrantBox');
  if (grantBox) grantBox.addEventListener('toggle', function () {
    if (!grantBox.open) return;
    refreshObserve(); refreshGrants();
  });
  /* 人格卡片被点击后刷新显示：selectPersona() 会 charSave() 写 localStorage，
     捕获阶段挂一个 task，等它写完再读，不侵入主脚本。 */
  document.addEventListener('click', function (e) {
    var t = e && e.target;
    if (t && t.closest && t.closest('.persona-card')) {
      setTimeout(function () { refreshPersonaLine(st.personaConfirmed); }, 0);
    }
  }, true);

  /* personaNote() 会同步调用它：伙伴形态下不额外生成台词气泡，对话本身就是主体。 */
  window.__orbCompanion = Object.freeze({
    isActive: function () { return st.mode === COMPANION; },
    suppressBubble: function () { return st.mode === COMPANION; },
    /* 伙伴形态下 send() 改走只读纯对话通道，不派发任务。 */
    companionChat: companionChat,
    getMode: function () { return st.mode; },
    /* 与内核 isReadOnly() 同口径：伙伴态 + 桥可达 + 未下放任何能力。 */
    isReadOnlyEffective: function () { return st.bridge && st.mode === COMPANION && lastGranted.length === 0; },
    getStatus: function () { return Object.freeze({ mode: st.mode, bridge: st.bridge, state: st.state, quiet: st.quiet, frozen: st.frozen, persona: st.persona }); },
    /* 观察层：给自检用。观察开关只从桥的真实偏好读，本地不做第二份真相。 */
    getObserve: function () { return Object.freeze({ screen: observeState.screen, clipboard: observeState.clipboard, watching: !!screenTimer || !!clipTimer, visionGate: Object.freeze({ vision: visionGate.vision, structured: visionGate.structured, ocr: visionGate.ocr }), cadence: Object.freeze({ exe: cadState.exe, idleMs: cadState.idleMs, digest: cadState.digest, loops: cadState.loops, appClass: (cadState.plan && cadState.plan.appClass) || '', layer: shotState.layer, ocrCalls: ocrState.calls }), evidenceWarm: Object.freeze({ warmed: EV.warmed, skipped: EV.skipped, deadlineMs: EV.deadlineMs }) }); },
    /* 手动触发一次状态刷新（自检 / 调试用，不改变任何开关）。 */
    refreshPanels: function () { refreshLife(); refreshObserve(); refreshAffect(); syncTraces(); refreshGrants(); },
  });

  /* 设置页换了摄像头：丢掉旧流，下一拍按新设备重开。
     不关定时器、不改开关状态 —— 只换「看的是哪颗」。 */
  function resetCameraStream() {
    try { if (camState.stream) camState.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
    camState.stream = null;
    try { if (camState.video) camState.video.srcObject = null; } catch (e) {}
    camState.lastAt = 0;
    camState.fails = 0;
    if (camState.on) tickCamera();
  }
  try { window.addEventListener('orb-camera-device', resetCameraStream); } catch (e) {}

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
