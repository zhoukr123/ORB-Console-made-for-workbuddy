/* C-1 未完成线程（分支森林）—— openThreads 回归
 * （2026-11-13 第五轮复查 P0：ArborMem 交互状态森林 / BranchMemEval 测的正是
 *   「用户三天前那条支线回来，agent 能不能接上」。ORB 原来完全没有。）
 *
 * 全部纯逻辑：零模型、零 IO、零随机、注入 clock。
 * 重点测「做成待办清单就毁了」那四条纪律。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createOpenThreads, hints, clampAnchor, stakeWeight,
  STATE, STAKE, ORIGIN, TTL, MAX_HITS, MAX_THREADS, ANCHOR_MAX,
} from '../openThreads.mjs';

const ORB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ORB, p), 'utf8');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function makeClock(start = Date.UTC(2026, 10, 13, 10, 0, 0)) {
  let t = start;
  return Object.freeze({ now: () => t, advance: (ms) => { t += ms; } });
}
function make(over = {}) {
  const clock = over.clock || makeClock();
  const threads = createOpenThreads({ clock: clock.now, ...(over.opts || {}) });
  return { threads, clock };
}

/* ---------------- 1. 记得住，但不长成垃圾 ---------------- */

test('OT-1 同一件事反复提还是同一条，不长成三条重复记录', () => {
  const { threads, clock } = make();
  const a = threads.open({ key: 'job', title: '换工作那个 offer', origin: ORIGIN.USER, stake: STAKE.HIGH });
  assert.equal(a.ok, true);
  assert.equal(a.updated, false);

  clock.advance(HOUR);
  const b = threads.open({ key: 'job', resume: '他还没决定去不去' });
  assert.equal(b.updated, true);
  assert.equal(b.thread.openedAt, a.thread.openedAt, '首次开口时间不能被刷新');
  assert.equal(b.thread.touchedAt > a.thread.touchedAt, true);
  assert.equal(threads.list().length, 1);
});

test('OT-2 锚点只留一行、封顶 60 字（存到刚好够用就停，不存对话）', () => {
  assert.equal(clampAnchor('换工作\n那个   offer'), '换工作 那个 offer');
  const long = '他说'.repeat(80);
  const cut = clampAnchor(long);
  assert.ok(cut.length <= ANCHOR_MAX);
  assert.equal(cut.endsWith('…'), true);
  assert.equal(clampAnchor(null), '');
  assert.equal(clampAnchor('   '), '');

  const { threads } = make();
  const r = threads.open({ key: 'k', title: long });
  assert.ok(r.thread.title.length <= ANCHOR_MAX, '入库时也要截');
});

test('OT-3 自然过期：随口一提两周消失，重要的事留三个月', () => {
  const { threads, clock } = make();
  threads.open({ key: 'small', title: '随口说的', stake: STAKE.LOW });
  threads.open({ key: 'big', title: '大事', stake: STAKE.HIGH });

  clock.advance(TTL.low + HOUR);
  const left = threads.list();
  assert.deepEqual(left.map((r) => r.key), ['big'], 'low 到期消失，high 还在');
  assert.equal(threads.stats().expired, 1);
});

test('OT-4 上限满了先淘汰低优先，high 不参与淘汰', () => {
  const { threads } = make({ opts: { max: 3 } });
  threads.open({ key: 'big', title: '大事', stake: STAKE.HIGH });
  threads.open({ key: 'l1', title: '小事一', stake: STAKE.LOW });
  threads.open({ key: 'l2', title: '小事二', stake: STAKE.LOW });
  threads.open({ key: 'n1', title: '中等事', stake: STAKE.NORMAL });

  const keys = threads.list().map((r) => r.key);
  assert.equal(keys.length <= 3, true);
  assert.equal(keys.includes('big'), true, 'high 不能被挤掉');
  assert.equal(keys.includes('l1') && keys.includes('l2'), false, '先淘汰的是 low');
});

/* ---------------- 2. 不是待办清单 ---------------- */

test('OT-5 球在对方手里时永远不催：waiting-user 不进 due', () => {
  const { threads, clock } = make();
  threads.open({ key: 'think', title: '他说要想想要不要接', state: STATE.WAITING_USER });

  clock.advance(30 * DAY);
  assert.equal(threads.dueFor().length, 0, '「我想想」之后去问就是催命');
});

test('OT-6 我答应的事才轮到提醒，且要隔一天', () => {
  const { threads, clock } = make();
  threads.open({ key: 'promise', title: '帮他找开源库', origin: ORIGIN.ORB, state: STATE.WAITING_ORB, promise: '这周给你链接' });

  clock.advance(2 * HOUR);
  assert.equal(threads.dueFor().length, 0, '刚答应的事不该马上提醒自己');

  clock.advance(DAY);
  const due = threads.dueFor();
  assert.equal(due.length, 1);
  assert.equal(due[0].key, 'promise');
  assert.equal(due[0].value, stakeWeight(STAKE.NORMAL), 'due 候选带 value，交给 timingGate 定说不说');
});

test('OT-7 提过三次没人接就收声，不做复读机', () => {
  const { threads } = make();
  threads.open({ key: 'ignored', title: '他总是不接这个话' });
  for (let i = 1; i < MAX_HITS; i += 1) {
    const r = threads.noteMention('ignored');
    assert.equal(r.parked, false);
    assert.equal(r.left, MAX_HITS - i);
  }
  const last = threads.noteMention('ignored');
  assert.equal(last.parked, true);
  assert.equal(last.why, 'asked-too-many-times');
  assert.equal(threads.list().length, 0, '收声后从可见集合里退出');
  assert.equal(threads.stats().parkedByHits, 1);
});

test('OT-8 digest 带三条禁令，且说明「不要主动逐条汇报」', () => {
  const { threads, clock } = make();
  threads.open({ key: 'a', title: '换工作那事', origin: ORIGIN.USER, resume: '他卡在去不去' });
  clock.advance(3 * DAY);
  threads.open({ key: 'b', title: '找开源库', origin: ORIGIN.ORB, promise: '这周给链接' });

  const d = threads.digest();
  assert.equal(d.count, 2);
  assert.match(d.text, /\[未完成 · 事实\]/);
  assert.match(d.text, /不要主动逐条汇报/);
  assert.match(d.text, /不要从头问/);
  assert.match(d.text, /3 天前/);
  assert.match(d.text, /我答应了：这周给链接/);
  assert.equal(threads.digest({ max: 1 }).count, 1);

  /* 空的时候不给文字，避免注入一段空壳 */
  threads.eraseAll();
  assert.equal(threads.digest().text, '');
});

/* ---------------- 3. 被问起时能接上 ---------------- */

test('OT-9 他提到关键词时能把对应线程捞出来', () => {
  const { threads } = make();
  threads.open({ key: 'job', title: '换工作那个 offer' });
  threads.open({ key: 'lib', title: '帮他找开源库' });

  const hit = threads.find('对了，换工作那边怎么样了');
  assert.ok(hit.length >= 1);
  assert.equal(hit[0].key, 'job');
  assert.equal(threads.find('今天天气不错').length, 0, '不相干的话不许硬捞');
  assert.equal(threads.find('').length, 0);
});

test('OT-10 resumeFor 不知道就说不知道，不编断点', () => {
  const { threads } = make();
  assert.equal(threads.resumeFor('nope').ok, false);
  assert.equal(threads.resumeFor('nope').text, '');

  threads.open({ key: 'bare', title: '' });
  /* 只有 key 没有内容的记录，明确标「没有内容可接」 */
  const r = threads.resumeFor('bare');
  assert.equal(r.ok, true);
  assert.equal(r.text === '' && r.honest !== undefined, true);
});

test('OT-11 关闭、搁置、复活都走同一套状态', () => {
  const { threads } = make();
  threads.open({ key: 'x', title: '某件事' });
  assert.equal(threads.park('x', 'user-said-drop').state, STATE.PARKED);
  assert.equal(threads.resume('x').state, STATE.OPEN);
  assert.equal(threads.close('x').state, STATE.DONE);
  assert.equal(threads.list().length, 0, 'done 立即不可见');
  assert.equal(threads.close('x').ok, false, '不存在的 key 明确报错，不静默成功');
});

/* ---------------- 4. 词法线索只给建议 ---------------- */

test('OT-12 线索词序：收声 > 我答应 > 球在你 > 有个话头', () => {
  assert.equal(hints('这事先记着，回头再说').action, 'open');
  assert.equal(hints('我想想再答复你').action, 'waiting-user');
  assert.equal(hints('我这就去帮你查一下').action, 'waiting-orb');
  assert.equal(hints('算了不用了').action, 'park');
  /* 同一句里既像收声又像话头：收声优先，别把「不搞了」登记成新线程 */
  assert.equal(hints('算了不用了，先这样吧').action, 'park');
  assert.equal(hints('今天下午三点开会').action, 'none');
  assert.equal(hints('').action, 'none');
});

/* ---------------- 5. 快照与擦除 ---------------- */

test('OT-13 stats 只报计数，snapshot 不泄露任何内容', () => {
  const { threads } = make();
  threads.open({ key: 'a', title: '很私密的事' });
  threads.open({ key: 'b', title: '另一件' });
  const s = threads.stats();
  const json = JSON.stringify(s);
  assert.equal(json.includes('私密'), false, '快照不能带标题');
  assert.equal(s.total, 2);
  assert.equal(s.byState[STATE.OPEN], 2);
  assert.equal(s.max, MAX_THREADS);
  assert.equal(s.maxHits, MAX_HITS);
});

test('OT-14 可以只擦一条，也可以全擦；擦完不留痕', () => {
  const { threads } = make();
  threads.open({ key: 'a', title: '甲' });
  threads.open({ key: 'b', title: '乙' });
  assert.equal(threads.erase('a').erased, true);
  assert.equal(threads.list().length, 1);
  assert.equal(threads.erase('a').erased, false);
  assert.equal(threads.eraseAll().erased, 1);
  assert.equal(threads.stats().total, 0);
});

/* ---------------- 6. 接进桥 ---------------- */

test('OT-15 桥只在「被问到 / 被提到」时注入，不是每轮都塞一份清单', () => {
  const src = read('bridge.mjs');
  assert.match(src, /const openThreads = createOpenThreads\(\)/, '账本必须真的实例化');
  /* 触发条件是二选一：命中旧事线索词，或这句提到了某条线程的锚点 */
  assert.match(src, /const asked = THREAD_ASK\.test\(String\(text \|\| ''\)\)/);
  assert.match(src, /const picked = asked \? \[\] : openThreads\.find\(text\)/);
  assert.match(src, /if \(asked \|\| picked\.length\)/);
  /* 关键否定断言：不能出现「无条件 digest」这种写法 */
  assert.equal(/thBlock = openThreads\.digest/.test(src), false,
    '不允许无条件注入：那样每轮都变成待办汇报');
  /* 注入后要记账，复读机保护才生效 */
  assert.match(src, /openThreads\.noteMention\(it\.key\)/);
});

test('OT-16 两条对话出口都登记「我答应的事」，只登记不催', () => {
  const src = read('bridge.mjs');
  const orbOpen = src.match(/origin: 'orb',\s*\n\s*state: THREAD_STATE\.WAITING_ORB,/g) || [];
  assert.equal(orbOpen.length, 2, '非流式与流式出口各一处');
  assert.match(src, /let threadPromise = null;/);
  assert.match(src, /let thSlot = null;/);
  assert.match(src, /thread: threadPromise/);
  assert.match(src, /thread: thSlot/);
});

test('OT-19 流式出口的线程登记不得引用只存在于非流式作用域的 chatText', () => {
  /* 2026-11-14 修的真实 bug：流式出口写的是 `title: chatText || guarded.text`，
     而 chatText 只在非流式那个 handler 里声明过 —— ReferenceError 被外层 catch 吞掉，
     于是**默认路径**（面板默认走 SSE）从来没登记过一次「我答应的事」，
     用户听到「我这就去查」之后账本永远是空的。这类错误静态审查看不见，只能靠断言锁。 */
  const src = read('bridge.mjs');
  const lines = src.split('\n');
  /* 必须定位真正的路由声明行：12758 行的注释里也提到了这个路径字符串，
     用裸 includes 会命中注释、把整个非流式 handler 切进来，误判 title: chatText。 */
  const streamLine = lines.findIndex((l) => l.includes('if (url.pathname === "/api/companion/chat/stream"'));
  assert.ok(streamLine >= 0, '找不到流式路由');
  /* 按语义边界切到下一个路由，而非固定行数 —— handler 里每加一段逻辑都不该让断言漂移。 */
  let streamEnd = lines.length;
  for (let i = streamLine + 1; i < lines.length; i += 1) {
    if (lines[i].includes('if (url.pathname ===')) { streamEnd = i; break; }
  }
  const streamBody = lines.slice(streamLine, streamEnd).join('\n');
  assert.match(streamBody, /let thSlot = null;/, '流式出口要有线程槽位');
  assert.doesNotMatch(streamBody, /title:\s*chatText\b/,
    '流式作用域没有 chatText，引用会抛 ReferenceError 并被 catch 吞掉');
  assert.match(streamBody, /title: String\(\(b && b\.text\) \|\| ""\)/,
    '线程标题要取请求体里的用户原话');
});

test('OT-17 端点齐全：GET 查账本，POST 才能改；清空必须显式 confirm', () => {
  const src = read('bridge.mjs');
  assert.match(src, /url\.pathname === "\/api\/companion\/life\/threads" && req\.method === "GET"/);
  assert.match(src, /url\.pathname === "\/api\/companion\/life\/threads" && req\.method === "POST"/);
  assert.match(src, /if \(b && b\.confirm !== true\)/, '清空要二次确认，防手滑');
  assert.match(src, /neverAutoProactive: true/, '端点自己也要声明永不主动提');
  for (const a of ['open', 'touch', 'close', 'park', 'resume', 'erase', 'erase-all']) {
    assert.ok(src.includes(`action === "${a}"`), `缺少动作 ${a}`);
  }
});

test('OT-18 打包清单收进了新模块', () => {
  const src = read('pack.cjs');
  assert.match(src, /'openThreads\.mjs'/);
});
