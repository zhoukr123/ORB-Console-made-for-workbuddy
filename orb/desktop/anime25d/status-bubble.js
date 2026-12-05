/* ORB 能力状态气泡（2026-12-03 重写）
 *
 * 根因修复：上一版 sbInit()/init() 依赖 window.__orbBline.onAvatarStatus，
 * 但 onAvatarStatus 实际挂在 preload 暴露的 window.orb 上（preload.js:411）；
 * 且脚本用 defer + DOMContentLoaded 时序，与页面内联脚本的对象定义存在竞态，
 * 监听器永远注册不上 → 气泡从未显示。
 *
 * 本版设计：
 *   · 自包含，只用 window.orb.onAvatarStatus（通道 avatar-status，主进程 sendToAvatar）；
 *   · 脚本标签放在正文 script 之后、同步执行（不用 defer），此时 DOM 节点已存在；
 *   · 同时把 showStatus/hideStatus/getState 暴露到 window.__orbBline 供验收探针调用，
 *     用 Object.assign 合入，不覆盖页面内联脚本先定义的字段。 */
(function(){
  'use strict';

  var STATUS_META = {
    think:    {label:'在想',    color:'#b9a6ff', cls:'sb-think',   icon:'<circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/>'},
    chat:     {label:'正在回复', color:'#8fd3ff', cls:'sb-chat',    icon:'<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 3v-3H6.5A2.5 2.5 0 0 1 4 14.5z"/><path d="M8 10h.01M12 10h.01M16 10h.01"/>'},
    voice:    {label:'在听你说', color:'#ffb3c7', cls:'sb-voice',   icon:'<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M9 21h6"/><path class="wave" d="M18.5 8.5c1.2 1.6 1.2 3.4 0 5"/>'},
    screen:   {label:'在看屏幕', color:'#9fe6c4', cls:'sb-screen',  icon:'<rect x="3" y="4" width="18" height="13" rx="2"/><path class="scan" d="M5 9h14"/><path d="M8 20h8"/>'},
    capture:  {label:'在截屏',   color:'#ffd39b', cls:'sb-capture', icon:'<rect x="3" y="6" width="18" height="13" rx="2"/><circle cx="12" cy="12.5" r="3.2"/><circle class="rec" cx="18" cy="9" r="1.1" fill="currentColor" stroke="none"/>'},
    video:    {label:'在看视频', color:'#ff9f9f', cls:'sb-video',   icon:'<rect x="3" y="5" width="18" height="14" rx="2"/><path class="film" d="M7 5v14M17 5v14" stroke-dasharray="3 3"/><path d="M10.5 9.5l4 2.5-4 2.5z"/>'},
    search:   {label:'在检索',   color:'#a8c7ff', cls:'sb-search',  icon:'<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/>'},
    web:      {label:'在读网页', color:'#c7b3ff', cls:'sb-web',     icon:'<path class="flip" d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h4"/>'},
    file:     {label:'在读文件', color:'#9fe0e6', cls:'sb-file',    icon:'<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><path class="scan" d="M9 11h6M9 15h4"/>'},
    write:    {label:'在写文件', color:'#ffc9a3', cls:'sb-write',   icon:'<path class="tip" d="M4 19l4.5-1 10-10-3.5-3.5-10 10z"/><path d="M14 5.5l3.5 3.5M4 22h16"/>'},
    image:    {label:'在画图',   color:'#b7e59b', cls:'sb-image',   icon:'<rect x="3" y="4" width="18" height="16" rx="2"/><circle class="sun" cx="16" cy="8.5" r="1.6"/><path d="M4.5 18l5-5 3.5 3.5 3-3 4 4.5"/>'},
    browser:  {label:'在浏览网页', color:'#8ecbff', cls:'sb-browser', icon:'<rect x="3" y="4" width="18" height="16" rx="2"/><path class="tab" d="M3 9h18M7 6.5h4"/><circle cx="6.5" cy="6.5" r=".7" fill="currentColor" stroke="none"/>'},
    desktop:  {label:'在操作电脑', color:'#ffb0a8', cls:'sb-desktop', icon:'<path d="M6 3l12 9-6 1-2.5 6z"/><circle class="ripple" cx="6" cy="3" r="3"/>'},
    memory:   {label:'在回想',   color:'#d3b8ff', cls:'sb-memory',  icon:'<path d="M12 4a4 4 0 0 0-7 2.6A3.5 3.5 0 0 0 4 13a4 4 0 0 0 4 6.5A3.5 3.5 0 0 0 12 21z"/><path d="M12 4a4 4 0 0 1 7 2.6A3.5 3.5 0 0 1 20 13a4 4 0 0 1-4 6.5A3.5 3.5 0 0 1 12 21z"/><path class="spark" d="M18 3v4M16 5h4"/>'},
    workflow: {label:'在执行工作流', color:'#a9d8ff', cls:'sb-workflow', icon:'<circle class="gear" cx="12" cy="12" r="3.2"/><path class="gear" d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/>'},
    plugin:   {label:'在装插件', color:'#f2c6a0', cls:'sb-plugin',  icon:'<path class="piece" d="M4 8h4V6a2 2 0 1 1 4 0v2h4a2 2 0 0 1 2 2v3h-2a2 2 0 1 0 0 4h2v3H8v-2a2 2 0 1 0-4 0v2H4z"/>'},
    team:     {label:'专家团讨论中', color:'#c2c6ff', cls:'sb-team', icon:'<circle cx="7" cy="9" r="2.5"/><circle cx="17" cy="9" r="2.5"/><circle cx="12" cy="16" r="2.5"/>'},
    stop:     {label:'已急停',   color:'#ff8f8f', cls:'sb-stop',   icon:'<path d="M8 3h8l5 5v8l-5 5H8l-5-5V8z"/><path d="M12 8v5M12 16h.01"/>'},
    idle:     {label:'放空中',   color:'#c8ccd6', cls:'sb-idle',   icon:'<path d="M4 17a8 8 0 1 1 16 0"/><circle cx="8" cy="19" r="1"/><circle cx="12" cy="20" r="1"/><circle cx="16" cy="19" r="1"/>'}
  };

  var el = document.getElementById('orbStatusBubble');
  var sbIcon = el && el.querySelector('.sb-icon');
  var sbTitle = el && el.querySelector('.sb-text b');
  var sbDetail = el && el.querySelector('.sb-text span');
  /* ── 多状态并存（2026-12-05）──
     旧实现只有一个 sbKind，任何新状态都会顶掉旧状态：用户说话显示「在回复」时，
     30s 一次的 motion-decide 发个 think 再 clear，就把对话状态抹掉了，看起来
     「状态乱跳 / 同时只有一个」。现在改成状态表：每个 kind 独立 TTL，主状态
     按优先级选，detail 行并列显示其余存活状态——真正同时显示多个状态。 */
  /* 类型审计（2026-12-05）：实际可达 12 类（think/chat/voice/screen/capture/
     video/search/file/write/image/memory/plugin）。
     web/browser/desktop/workflow/team/idle/stop 共 7 类目前无任何触发源——
     预留给面板 orb.statusBubble() 上报（preload.js:413），面板尚未接入，先保留。
     surprise 不在主进程白名单，是死条目，已从优先级表删除。 */
  var PRIORITY = { voice:9, chat:9, screen:8, capture:8, video:8, search:8,
    workflow:8, team:8, think:6, file:5, write:5, web:5, browser:5, desktop:5,
    image:5, memory:4, plugin:4, idle:2, stop:10 };
  var DEFAULT_TTL = 8000;
  var states = {};              // kind -> {detail, until}
  var sbKind = null, sbPrev = null, sbSince = 0;
  var tickTimer = null;

  function liveKinds(){
    var now = Date.now(), out = [];
    for(var k in states){
      var s = states[k];
      if(!s){ delete states[k]; continue; }
      if(s.until <= now){ delete states[k]; continue; }
      /* think 延迟期内不参与选主、也不删除：延迟内被 clear 就整个不显示。 */
      if(s.pendingAt && now < s.pendingAt) continue;
      out.push(k);
    }
    return out;
  }
  function pickPrimary(kinds){
    if(!kinds.length) return null;
    var best = kinds[0];
    for(var i=1;i<kinds.length;i++){
      var a = PRIORITY[kinds[i]]||3, b = PRIORITY[best]||3;
      if(a > b || (a===b && states[kinds[i]].until > states[best].until)) best = kinds[i];
    }
    return best;
  }
  function paint(kind, kinds){
    var m = STATUS_META[kind];
    if(!m || !el) return;
    var wasShown = el.classList.contains('show');
    /* 必须保留 sb-flip（屏幕右半边时的镜像定位），整体赋值 className 会把它擦掉。 */
    var flipped = el.classList.contains('sb-flip');
    el.className = m.cls + (wasShown ? ' show' : '') + (flipped ? ' sb-flip' : '');
    /* 主色优先取主题 --accent（主进程已把主题变量推到本窗）；
       主题缺席时退回该能力自己的语义色，保证灰度环境下 19 类仍可区分。 */
    var themeAccent = '';
    try {
      themeAccent = (getComputedStyle(document.documentElement).getPropertyValue('--accent') || '').trim();
    } catch {}
    el.style.setProperty('--sb-accent', themeAccent || m.color);
    if(sbIcon) sbIcon.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">'+m.icon+'</svg>';
    if(sbTitle) sbTitle.textContent = m.label;
    /* detail 行：主状态文本 + 其余并存状态的小标签（· 分隔），让多个状态同屏可见。 */
    var parts = [];
    var d = states[kind] && states[kind].detail;
    /* 主状态 detail 与 label 同义时不重复显示（如 voice 传「在听你说」）。 */
    if(d && d !== m.label) parts.push(d);
    kinds.forEach(function(k){
      if(k === kind || !STATUS_META[k]) return;
      parts.push(STATUS_META[k].label);
    });
    var detailText = parts.join(' · ');
    if(sbDetail){ sbDetail.textContent = detailText; sbDetail.style.display = detailText ? 'block' : 'none'; }
    el.setAttribute('aria-label', 'ORB '+m.label+(detailText?'：'+detailText:''));
    if(kind !== sbPrev){ el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop'); }
    sbPrev = kind; sbKind = kind; sbSince = Date.now();
    el.classList.add('show');
  }
  function redraw(){
    var kinds = liveKinds();
    if(!kinds.length){ hide(); return; }
    place();
    paint(pickPrimary(kinds), kinds);
  }
  function hide(){
    if(!el) return;
    el.classList.remove('show','pop');
    sbKind = null;
  }
  function clear(kind){
    if(kind){ delete states[kind]; }
    else { states = {}; }
    redraw();
  }
  function show(kind, detail, ttl){
    if(!el || !STATUS_META[kind]) return hide();
    var now = Date.now();
    var rec = states[kind];
    if(!rec){
      rec = {detail: detail || '', until: now + (ttl || DEFAULT_TTL)};
      /* think 延迟 600ms 上屏：motion-decide 常在几百 ms 内返回，
         立即显示会「在想」闪一下又消失；延迟内被 clear 则完全不显示。 */
      if(kind === 'think'){
        rec.pendingAt = now + 600;
        /* 周期重绘是 500ms 一跳，到点再单独补一次，保证延迟精确到 ~600ms。 */
        setTimeout(redraw, 620);
      }
      states[kind] = rec;
    } else {
      rec.detail = detail || '';
      rec.until = now + (ttl || DEFAULT_TTL);
    }
    place();
    redraw();
    /* 单一周期定时器：到期自动清理过期状态并重绘，保证多状态各自独立过期。 */
    if(!tickTimer) tickTimer = setInterval(redraw, 500);
  }
  function getState(){
    var kinds = liveKinds();
    return {kind: sbKind, title: sbTitle && sbTitle.textContent,
      detail: sbDetail && sbDetail.textContent, shown: !!(el && el.classList.contains('show')),
      states: kinds.map(function(k){ return {kind:k, label:STATUS_META[k].label, detail:states[k].detail}; })};
  }

  /* 气泡锚定到角色【头部实际位置】旁 + 随模型左右镜像（2026-12-05 二次修复）。
     旧版 bug：锚到 #viewport（fit 后的方形舞台）的整条左/右边缘。PSD 立绘四周
     有大量透明留白，角色头部只在画布中间约 44% 宽的区域，于是气泡被甩到舞台
     边缘、离头部很远（截图里隔了大半个屏幕）。
     分区依据：页面命中分区 hitZone() 明确定义头部为 nx∈[0.28,0.72]、ny∈[0.16,0.38]，
     与 PSD 实际立绘布局一致。所以气泡改为贴【头部区域的左/右缘】，而不是画布边缘：
       · 垂直锚点 = viewport 顶部 + 画布高 × 额头比例（0.18，落在额头/太阳穴高度）；
       · 水平：角色在屏幕左半边 → 贴头部右缘（nx≈0.72，箭头朝左指回角色）；
         在右半边 → 贴头部左缘（nx≈0.28，.sb-flip 箭头朝右）；
       · 每 300ms 复算，拖动模型/缩放窗口都能实时跟随。 */
  /* 2026-12-05 四次修复：上一版 HEAD_L/R=0.42/0.60、FOREHEAD_RATIO=0.20 全是猜的，
     实测（_probe_anchor4.cjs 直接解析 PSD，1440×1920）：
       脸左缘 646/1440=0.449、脸右缘 824/1440=0.572
       额顶 253/1920=0.132、脸心 306/1920=0.160、下巴 378/1920=0.197
     旧值 0.20 落在画布 y=384 —— 比下巴(378)还低 6px，气泡挂在脖子/肩上，
     截图里"气泡偏低"就是这个原因；水平 0.42/0.60 也宽出了脸的真实边缘。
     现在直接用实测归一化值；水平留 1px 余量避免发丝遮挡。
     注意：place() 里 r.width/r.height 就是 fit 后的画布宽高（viewport 与画布等比），
     所以这些以画布为分母的归一比值可以直接相乘，无需再换算。 */
  var FOREHEAD_RATIO = 0.138;  // 额顶(0.132)略下 0.006，落在眉心上方，视觉最贴额头
  var HEAD_L = 0.446;          // 脸的真实左缘（PSD 646/1440，留 4px 余量）
  var HEAD_R = 0.575;          // 脸的真实右缘（PSD 824/1440，留 4px 余量）
  var BUBBLE_GAP = 6;          // 气泡与脸缘的间距 px（贴脸）
  function place(){
    if(!el) return;
    try{
      var vp = document.getElementById('viewport');
      var vw = window.innerWidth || (window.screen && screen.width) || 1920;
      if(!vp){ el.classList.remove('sb-flip'); return; }
      var r = vp.getBoundingClientRect();
      if(!r.width || !r.height){
        /* viewport 未就绪：保持上一帧的镜像态，不猜（旧代码写成 (vw/2)>vw/2 恒 false）。 */
        return;
      }
      var cx = r.left + r.width/2;            // 模型画布中心（视口坐标）
      var flip = cx > vw/2;                    // 模型在右半边 → 镜像到左侧
      el.classList.toggle('sb-flip', flip);

      /* 气泡是 #stage 的子节点，left/top 相对 stage 左上角；而 r 是视口坐标。
         必须换算：stage 在桌宠态是居中的方形，不是从 (0,0) 起。 */
      var stage = document.getElementById('stage');
      var sr = stage ? stage.getBoundingClientRect() : {left:0, top:0, width:vw, height:vw};
      var relLeft = r.left - sr.left, relTop = r.top - sr.top;

      /* 气泡自身宽度（含 padding）。首帧未布局时给个保守值，后续用实测。 */
      var bw = el.offsetWidth || 168;
      /* 贴头部边缘：右半屏放头部左缘，左半屏放头部右缘。 */
      var headEdgeX = flip ? (relLeft + r.width * HEAD_L) : (relLeft + r.width * HEAD_R);
      var left = flip ? (headEdgeX - bw - BUBBLE_GAP) : (headEdgeX + BUBBLE_GAP);
      /* 夹在 stage 内：左右各留 6px，避免贴边被裁。 */
      left = Math.max(6, Math.min(left, sr.width - bw - 6));
      var top = relTop + r.height * FOREHEAD_RATIO;
      el.style.left = Math.round(left) + 'px';
      el.style.top  = Math.round(top)  + 'px';
    }catch(e){}
  }
  place();
  setInterval(place, 300);
  window.addEventListener('resize', place);
  window.addEventListener('focus', place);

  /* 关键修复：挂到 window.orb（preload 暴露），不是 window.__orbBline。 */
  var orb = window.orb || {};
  if(typeof orb.onAvatarStatus === 'function'){
    orb.onAvatarStatus(function(s){
      if(!s) return clear();
      /* clear:true 只清指定 kind（motion-decide 用来收自己的 think，不误杀对话状态）。 */
      if(s.clear) return clear(s.kind || null);
      if(!s.kind) return clear();
      show(s.kind, s.text || '', s.ttl);
    });
  }

  /* 暴露给验收探针；Object.assign 合入，不覆盖页面已定义的字段。 */
  window.__orbBline = Object.assign(window.__orbBline || {}, {
    showStatus: show, hideStatus: hide, clearStatus: clear, placeStatus: place,
    getState: function(){ var s = getState(); s.flipped = !!(el && el.classList.contains('sb-flip')); return s; },
    getCapabilities: function(){ return Object.keys(STATUS_META); }
  });
})();
