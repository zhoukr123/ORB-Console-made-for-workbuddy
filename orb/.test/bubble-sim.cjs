/* 气泡逻辑模拟测试：多状态并存 / think 600ms 延迟 / 定向清 / 优先级选主 */
const fs = require('fs');
const path = require('path');

function mkClassList(){
  const set = new Set();
  return {
    add: (...c) => c.forEach(x => set.add(x)),
    remove: (...c) => c.forEach(x => set.delete(x)),
    contains: c => set.has(c),
    toggle: (c, f) => { if(f === undefined) set.has(c) ? set.delete(c) : set.add(c); else if(f) set.add(c); else set.delete(c); },
    _set: set
  };
}
function mkEl(){
  const cl = mkClassList();
  return {
    classList: cl, style: { setProperty(){}, left:'', top:'' },
    offsetWidth: 168,
    querySelector(sel){
      if(sel === '.sb-icon') return { innerHTML:'' };
      if(sel === '.sb-text') return { b: sbTitle, span: sbDetail };
      if(sel === '.sb-text b') return sbTitle;
      if(sel === '.sb-text span') return sbDetail;
      return null;
    },
    setAttribute(){}, getBoundingClientRect(){ return {left:0,top:0,width:0,height:0}; }
  };
}
const bubbleEl = mkEl();
// 修正：.sb-text b / .sb-text span 需要独立对象
const sbTitle = { textContent:'' };
const sbDetail = { textContent:'', style:{display:''} };
bubbleEl.querySelector = sel => sel === '.sb-icon' ? { innerHTML:'' }
  : (sel === '.sb-text b' ? sbTitle : (sel === '.sb-text span' ? sbDetail : null));

let avatarCb = null;
global.window = {
  innerWidth: 1920,
  addEventListener(){},
  orb: { onAvatarStatus(cb){ avatarCb = cb; } },
};
global.document = {
  getElementById(id){
    if(id === 'orbStatusBubble') return bubbleEl;
    return null; // viewport / stage 缺席 → place() 走退路
  },
  documentElement: {},
};
global.getComputedStyle = () => ({ getPropertyValue: () => '' });

const src = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'anime25d', 'status-bubble.js'), 'utf8');
eval(src);
const api = global.window.__orbBline;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
function check(name, cond){
  if(cond){ pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + '  state=' + JSON.stringify(api.getState())); }
}

(async () => {
  console.log('[1] think 延迟：show think 后立刻查——不应显示');
  api.showStatus('think', '在想动作');
  check('think 延迟期内不显示', !api.getState().shown);

  console.log('[2] think 延迟：700ms 后应显示');
  await sleep(700);
  const s2 = api.getState();
  check('think 延迟后显示', s2.shown && s2.kind === 'think');

  console.log('[3] 对话状态与 think 并存：voice 加入后主状态应为 voice（优先级 9>6），detail 含「在想」');
  api.showStatus('voice', '');
  const s3 = api.getState();
  check('voice 为主状态', s3.kind === 'voice');
  check('detail 并列显示在想', (s3.detail || '').includes('在想'));
  check('states 表含两项', s3.states.length === 2);

  console.log('[4] 定向清 think：只清 think，voice 保留');
  avatarCb({ kind: 'think', clear: true });
  const s4 = api.getState();
  check('think 被清', !s4.states.some(x => x.kind === 'think'));
  check('voice 仍在', s4.states.some(x => x.kind === 'voice'));
  check('主状态切到 voice', s4.kind === 'voice');

  console.log('[5] think 快速往返（<600ms 被清）：应完全不出现');
  api.showStatus('think', '在想动作');
  api.clearStatus('think');
  await sleep(700);
  check('think 未闪现', !api.getState().states.some(x => x.kind === 'think'));

  console.log('[6] 全清：所有状态收起');
  api.clearStatus();
  check('全清后隐藏', !api.getState().shown && api.getState().states.length === 0);

  console.log('[7] TTL 过期：8s 后自动消失（用 300ms 短 TTL 验证）');
  api.showStatus('chat', '收到任务', 300);
  await sleep(900);
  check('chat 过期自动清除', !api.getState().states.some(x => x.kind === 'chat'));

  console.log('[8] 未知类型：不崩溃且不上屏');
  api.showStatus('surprise', 'x');
  check('未知类型被忽略', !api.getState().states.some(x => x.kind === 'surprise'));

  console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
