/* 字符级涂抹选择（2026-11-15）：数据层 + 交互层回归
 *
 * 用户原话拆成七个验收点，这里逐条锁死：
 *   V1 第一次滑选划出预取词范围      → toCharBoxes 给字框、commitRect 留边
 *   V2 不直接回退                    → select 态常驻、again 不再清空
 *   V3 可再次调整范围                → 空白处拖框 = pick-append，旧选中保留
 *   V4 每个字分别切出来              → CJK 等分 / 拉丁整词
 *   V5 改背景颜色                    → .ch 三档背景
 *   V6 鼠标滑过即可选中              → 涂抹区间
 *   V7 再次点击即可取消选中          → 单击翻转
 * 另外：交付文案按阅读序而非点击序、Esc 分级、UIA 精框、打包清单。
 *
 * 行为测试用最小 DOM stub 真跑 pick.html 的内联脚本（不启 Electron），
 * 这样手势矩阵不是靠「源码里有这个字符串」糊过去的。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DESKTOP = path.join(ROOT, "desktop");
const CL = require(path.join(DESKTOP, "charLayer.js"));
const html = fs.readFileSync(path.join(DESKTOP, "pick.html"), "utf8");
const main = fs.readFileSync(path.join(DESKTOP, "main.js"), "utf8");
const preload = fs.readFileSync(path.join(DESKTOP, "pick-preload.js"), "utf8");
const bridge = fs.readFileSync(path.join(ROOT, "bridge.mjs"), "utf8");
const pack = fs.readFileSync(path.join(ROOT, "pack.cjs"), "utf8");
const uiaPs = fs.readFileSync(path.join(DESKTOP, "uia-chars.ps1"), "utf8");

/* ---------------- 数据层 ---------------- */

test("CL-1 CJK 多字词按字数等分成单字；拉丁整词保留成一块", () => {
  assert.equal(CL.isCJKOnly("你好世界"), true);
  assert.equal(CL.isCJKOnly("hello"), false);
  assert.equal(CL.isCJKOnly(""), false);
  const r = CL.toCharBoxes({
    words: [
      { text: "你好", x: 0, y: 0, w: 20, h: 10 },
      { text: "hello", x: 20, y: 0, w: 50, h: 10 },
    ],
    lines: [{ text: "你好 hello", x: 0, y: 0, w: 70, h: 10 }],
  }, { x: 100, y: 200, width: 70, height: 10 }, { kx: 1, ky: 1 });
  assert.deepEqual(r.chars.map((c) => c.t), ["你", "好", "hello"]);
  assert.equal(r.chars[0].x, 100);
  assert.equal(r.chars[0].w, 10);
  assert.equal(r.chars[1].x, 110);
  assert.equal(r.chars[2].x, 120);
  assert.equal(r.chars[2].w, 50, "拉丁词不能被切成 5 个字母块");
  assert.ok(r.chars.every((c) => c.on === true), "默认全选 = 划出的范围就是预取范围");
});

test("CL-2 坐标换算：图像像素 ÷ kx + 矩形偏移 → 覆盖层窗口 CSS px", () => {
  const r = CL.toCharBoxes({
    words: [{ text: "字", x: 20, y: 40, w: 10, h: 20 }],
    lines: [{ text: "字", x: 20, y: 40, w: 10, h: 20 }],
  }, { x: 5, y: 7, width: 100, height: 100 }, { kx: 2, ky: 4 });
  assert.deepEqual(
    { x: r.chars[0].x, y: r.chars[0].y, w: r.chars[0].w, h: r.chars[0].h },
    { x: 15, y: 17, w: 5, h: 5 },
  );
  assert.equal(r.boxes[0].text, "字");
});

test("CL-3 留边外扩并 clamp 到屏幕，负坐标 / 越界都不会漏出去", () => {
  const b = { width: 800, height: 600 };
  assert.deepEqual(CL.padRect({ x: 100, y: 100, width: 50, height: 20 }, 24, b),
    { x: 76, y: 76, width: 98, height: 68 });
  assert.deepEqual(CL.padRect({ x: 2, y: 3, width: 10, height: 10 }, 24, b),
    { x: 0, y: 0, width: 36, height: 37 });
  const edge = CL.padRect({ x: 790, y: 590, width: 20, height: 20 }, 24, b);
  assert.equal(edge.x + edge.width, 800);
  assert.equal(edge.y + edge.height, 600);
  assert.equal(CL.padRect({ x: 10, y: 10, width: 0, height: 0 }, 24, b).width >= 1, true);
});

test("CL-4 交付按阅读序，不是点击序；中文取消中间字不补空格", () => {
  const chars = ["你", "好", "世", "界"].map((t, i) => ({
    t, x: 10 + i * 10, y: 10, w: 10, h: 10, on: true, line: 0,
  }));
  /* 模拟先点第 4 个、再点第 2 个 —— 把数组本身按点击序打乱，
     selectedText 必须无视数组顺序，按几何（x/y）拼回阅读序。 */
  chars[3].on = false; chars[1].on = false;
  const clickOrder = [chars[3], chars[1], chars[2], chars[0]];
  assert.equal(CL.selectedText(clickOrder), "你世", "不能按点击先后拼，也不能给中文补空格");
  const en = [
    { t: "hello", x: 0, y: 0, w: 50, h: 10, on: true, line: 0 },
    { t: "world", x: 70, y: 0, w: 50, h: 10, on: true, line: 0 },
  ];
  assert.equal(CL.selectedText(en), "hello world", "拉丁词间要有空格");
});

test("CL-5 追加区域后行号重编、换行正确，且保持原 char 对象引用", () => {
  const a = [
    { t: "上", x: 0, y: 0, w: 10, h: 10, on: true, line: 0 },
    { t: "行", x: 10, y: 0, w: 10, h: 10, on: false, line: 0 },
  ];
  const b = [
    { t: "下", x: 0, y: 40, w: 10, h: 10, on: true, line: -1 },
    { t: "行", x: 10, y: 40, w: 10, h: 10, on: true, line: -1 },
  ];
  const merged = CL.mergeChars(a, b);
  assert.equal(merged.length, 4);
  assert.equal(merged.indexOf(a[0]) >= 0, true, "合并不能换掉 char 对象（span 绑的是它）");
  assert.equal(new Set(merged.map((c) => c.line)).size, 2);
  assert.equal(CL.selectedText(merged), "上\n下行");
});

test("CL-6 涂抹区间是阅读序闭区间，反向拖也成立", () => {
  assert.deepEqual(CL.rangeIndices(1, 3, 5), [1, 2, 3]);
  assert.deepEqual(CL.rangeIndices(3, 1, 5), [1, 2, 3]);
  assert.deepEqual(CL.rangeIndices(4, 9, 5), [4]);
  assert.deepEqual(CL.rangeIndices(0, 0, 0), []);
});

test("CL-7 UIA 精框一对一替换几何，匹配不上静默跳过", () => {
  const chars = CL.toCharBoxes({ words: [{ text: "你好", x: 0, y: 0, w: 20, h: 10 }], lines: [] },
    { x: 0, y: 0, width: 20, height: 10 }, { kx: 1, ky: 1 }).chars;
  const out = CL.refineWithUia(chars, [
    { t: "你", x: 1, y: 1, w: 9, h: 9 },
    { t: "好", x: 11, y: 1, w: 9, h: 9 },
    { t: "不存在的字", x: 999, y: 999, w: 9, h: 9 },
  ]);
  assert.equal(out[0].x, 1);
  assert.equal(out[0].w, 9);
  assert.equal(out[1].x, 11);
  assert.equal(out.length, 2, "没匹配上的 UIA 块不能凭空造字");
  assert.equal(CL.refineWithUia(chars, []).length, 2);
});

test("CL-8 parseOcrOut 透传 words，兼容 PowerShell 单元素对象退化", () => {
  /* 从 bridge.mjs 抠出这个纯函数真跑，不启动整个桥 */
  const a = bridge.indexOf("function parseOcrOut(raw)");
  assert.ok(a > 0, "找不到 parseOcrOut，测试要跟着改");
  const b = bridge.indexOf("\n}\n", a);
  const ctx = vm.createContext({});
  vm.runInContext(bridge.slice(a, b + 2) + "\nthis.__f = parseOcrOut;", ctx);
  const f = ctx.__f;
  const many = f(JSON.stringify({ text: "你好", lines: [{ t: "你好", x: 0, y: 0, w: 20, h: 10 }],
    words: [{ t: "你", x: 0, y: 0, w: 10, h: 10 }, { t: "好", x: 10, y: 0, w: 10, h: 10 }] }));
  assert.equal(many.words.length, 2);
  assert.equal(many.words[0].text, "你");
  assert.equal(many.lines.length, 1);
  const one = f(JSON.stringify({ text: "字", lines: { t: "字", x: 1, y: 2, w: 3, h: 4 },
    words: { t: "字", x: 1, y: 2, w: 3, h: 4 } }));
  assert.equal(one.words.length, 1, "PS 5.1 把单元素数组序列化成对象时必须还原成数组");
  assert.equal(one.lines.length, 1);
  const legacy = f("纯文本兜底");
  assert.equal(legacy.text, "纯文本兜底");
  /* 数组来自另一个 vm realm，跨 realm 的 deepEqual 比的是原型，用长度断言 */
  assert.equal(legacy.words.length, 0, "非 JSON 不能崩，词框退化为 []");
  assert.equal(legacy.lines.length, 0);
});

test("CL-9 同行 y 抖动不得打乱阅读序（实机回归：字全对但拼成乱码）", () => {
  /* 2026-11-15 实机复现：Windows.Media.Ocr 同一行各字 bbox 的 y 有 1~3px 抖动，
     旧实现用 `(y中心) || x` 裸排序，把同行字按 y 分组，交付文本从
     「取词时不要取一整条」变成「时一整条地别词…」——长度不变、字序全乱，
     用户看到的就是「识别正确率极低」。字其实一个都没认错，是拼错了。 */
  const text = "取词时不要取一整条";
  const ys = [77, 78, 79, 78, 77, 79, 90, 78, 77];
  const hs = [29, 29, 28, 29, 28, 31, 3, 28, 29];  // 「一」是 y=90 / h=3 的扁框
  const chars = Array.from(text).map((t, i) => ({
    t, x: 65 + i * 32, y: ys[i], w: 31, h: hs[i], on: true, line: -1,
  }));
  const merged = CL.mergeChars(chars, []);
  assert.equal(new Set(merged.map((c) => c.line)).size, 1, "y 抖动不能把一行拆成多行");
  assert.equal(CL.selectedText(merged), text, "字序必须与屏幕从左到右一致");
  /* 数组本身被打乱（点击序 / 追加区域）也要拼回阅读序 */
  const shuffled = [merged[7], merged[2], merged[0], merged[5], merged[1],
    merged[8], merged[3], merged[6], merged[4]];
  assert.equal(CL.selectedText(shuffled), text);
});

/* ---------------- 行为测试：最小 DOM stub 真跑覆盖层脚本 ---------------- */

function makeEl() {
  const listeners = {};
  const el = {
    style: {}, dataset: {}, className: "", textContent: "", innerHTML: "",
    value: "", selectionStart: 0, selectionEnd: 0, disabled: false,
    classList: (() => {
      const s = new Set();
      return {
        add: (c) => s.add(c), remove: (c) => s.delete(c),
        contains: (c) => s.has(c),
        toggle: (c, on) => { const v = on === undefined ? !s.has(c) : !!on; v ? s.add(c) : s.delete(c); return v; },
      };
    })(),
    addEventListener: (t, cb) => { (listeners[t] || (listeners[t] = [])).push(cb); },
    removeEventListener: () => {},
    appendChild: () => {}, insertBefore: () => {}, remove: () => {},
    contains: () => false,
    fire: (t, ev) => { (listeners[t] || []).forEach((cb) => cb(ev)); },
    _listeners: listeners,
  };
  return el;
}

function boot() {
  const byId = {};
  const ids = ["dim", "rect", "appendRect", "hud", "tip", "shot", "chars", "peek",
    "acts", "cnt", "refine", "ok", "again", "cancel"];
  ids.forEach((id) => { byId[id] = makeEl(); });
  const document = {
    getElementById: (id) => byId[id] || (byId[id] = makeEl()),
    createElement: () => makeEl(),
    createDocumentFragment: () => makeEl(),
    body: makeEl(),
  };
  const calls = { done: [], redo: [], append: [], results: [], appends: [], resets: [] };
  const winHandlers = {};
  const win = {
    innerWidth: 1920, innerHeight: 1080,
    OrbCharLayer: CL,
    addEventListener: (t, cb) => { (winHandlers[t] || (winHandlers[t] = [])).push(cb); },
    orb: {
      pickDone: (m) => calls.done.push(m),
      pickRedo: () => calls.redo.push(true),
      pickAppend: (r) => calls.append.push(r),
      onOcrResult: (cb) => { calls.results.push(cb); },
      onAppendResult: (cb) => { calls.appends.push(cb); },
      onReset: (cb) => { calls.resets.push(cb); },
    },
  };
  const sandbox = {
    window: win, document,
    requestAnimationFrame: (cb) => { cb(); return 1; },
    cancelAnimationFrame: () => {},
  };
  const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(blocks.length, 1, "pick.html 应只有一段内联脚本（charLayer.js 走外链）");
  vm.runInNewContext(blocks[0][1], sandbox, { filename: "pick.html<script>" });
  const fire = (t, ev) => (winHandlers[t] || []).forEach((cb) => cb(ev));
  const mouse = (t, x, y, extra) => fire(t, Object.assign({
    button: 0, clientX: x, clientY: y, altKey: false, target: {},
    preventDefault() {}, stopPropagation() {},
  }, extra || {}));
  return { byId, calls, fire, mouse, win, document };
}

const four = () => ["你", "好", "世", "界"].map((t, i) => ({
  t, x: 10 + i * 10, y: 10, w: 10, h: 10, on: false, line: 0,
}));

function openSelect(env, chars) {
  env.calls.results[0]({
    img: "data:image/png;base64,AA",
    boxes: [{ text: "你好世界", x: 10, y: 10, w: 40, h: 10, on: true }],
    chars: chars || four(),
    rect: { x: 0, y: 0, width: 100, height: 100 },
    text: "你好世界",
  });
}

test("V6 字上滑过即可选中（涂抹区间），V4 每个字独立成块", () => {
  const e = boot();
  openSelect(e);
  assert.equal(e.byId.refine.value, "", "初始全不选");
  e.mouse("mousedown", 15, 15);      // 落在「你」
  e.mouse("mousemove", 35, 15);      // 拖到「世」
  e.mouse("mouseup", 35, 15);
  assert.equal(e.byId.refine.value, "你好世", "划过的三个字都要亮起来");
  assert.equal(e.calls.done.length, 0, "涂抹不是结束");
});

test("V7 单击已选中的字 = 取消选中；Esc 一次撤一笔、不立刻放弃", () => {
  const e = boot();
  openSelect(e);
  e.mouse("mousedown", 15, 15);
  e.mouse("mousemove", 35, 15);
  e.mouse("mouseup", 35, 15);
  assert.equal(e.byId.refine.value, "你好世");
  e.mouse("mousedown", 25, 15);      // 点「好」
  e.mouse("mouseup", 25, 15);
  assert.equal(e.byId.refine.value, "你世", "再点一次要取消");
  e.fire("keydown", { key: "Escape", preventDefault() {} });
  assert.equal(e.byId.refine.value, "你好世", "Esc 先撤最后一笔");
  assert.equal(e.calls.done.length, 0, "有笔可撤时 Esc 不能整体放弃");
  e.fire("keydown", { key: "Escape", preventDefault() {} });
  assert.equal(e.byId.refine.value, "", "再撤一笔回到全不选");
  e.fire("keydown", { key: "Escape", preventDefault() {} });
  assert.equal(e.calls.done.length, 1, "没有可撤的了才整体取消");
  assert.equal(e.calls.done[0].kind, "cancel");
});

test("V2/V3 空白处拖框 = 追加区域，不回退；底图与已选中原封不动", () => {
  const e = boot();
  openSelect(e);
  e.mouse("mousedown", 15, 15);
  e.mouse("mousemove", 35, 15);
  e.mouse("mouseup", 35, 15);
  const before = e.byId.refine.value;
  assert.equal(before, "你好世");
  e.mouse("mousedown", 500, 500);    // 空白处
  e.mouse("mousemove", 600, 560);
  e.mouse("mouseup", 600, 560);
  assert.equal(e.calls.append.length, 1, "空白拖框要走追加，不是重框");
  assert.equal(e.calls.done.length, 0, "追加不是结束");
  assert.equal(e.calls.redo.length, 0, "绝不能退回框选态");
  assert.equal(e.byId.shot.style.display, "block", "原底图必须还在");
  assert.equal(e.calls.append[0].width, 148, "追加矩形也要留边（100+24*2）");
  e.calls.appends[0]({
    ok: true, img: "data:image/png;base64,BB",
    rect: { x: 476, y: 476, width: 148, height: 108 },
    chars: [
      { t: "新", x: 10, y: 40, w: 10, h: 10 },
      { t: "字", x: 20, y: 40, w: 10, h: 10 },
    ],
    boxes: [],
  });
  assert.equal(e.byId.refine.value.indexOf("你好世"), 0, "旧选中一个字都不能丢");
  assert.match(e.byId.refine.value, /新字/, "新字块要并进来");
});

test("V2 全选/全不选按钮不再清空底图与范围、不再触发 pickRedo", () => {
  const e = boot();
  openSelect(e);
  e.byId.again.fire("click", { stopPropagation() {}, target: e.byId.again });
  assert.equal(e.calls.redo.length, 0, "again 不再调 pickRedo");
  assert.equal(e.byId.shot.style.display, "block", "底图不能被拆掉");
  assert.equal(e.byId.refine.value, "你好世界", "全不选状态点一下应变成全选");
  e.byId.again.fire("click", { stopPropagation() {}, target: e.byId.again });
  assert.equal(e.byId.refine.value, "", "再点变回全不选");
});

test("V1 第一次拖框自动留边并上报，单击仍然走点词", () => {
  const e = boot();
  e.mouse("mousedown", 100, 100);
  e.mouse("mousemove", 200, 160);
  e.mouse("mouseup", 200, 160);
  assert.equal(e.calls.done.length, 1);
  assert.equal(e.calls.done[0].kind, "rect");
  assert.deepEqual(e.calls.done[0].rect, { x: 76, y: 76, width: 148, height: 108 });
});

test("V1b 单击（<8px）仍然交 point，不误判成追加或拖框", () => {
  const e = boot();
  e.mouse("mousedown", 100, 100);
  e.mouse("mouseup", 100, 100);
  assert.equal(e.calls.done.length, 1);
  assert.equal(e.calls.done[0].kind, "point");
});

test("Alt + 拖 = 反向涂抹划掉，Enter 按阅读序交付", () => {
  const e = boot();
  const allOn = four().map((c) => Object.assign(c, { on: true }));
  openSelect(e, allOn);
  assert.equal(e.byId.refine.value, "你好世界");
  e.mouse("mousedown", 15, 15, { altKey: true });
  e.mouse("mousemove", 25, 15, { altKey: true });
  e.mouse("mouseup", 25, 15, { altKey: true });
  assert.equal(e.byId.refine.value, "世界");
  e.fire("keydown", { key: "Enter", preventDefault() {} });
  assert.equal(e.calls.done.length, 1);
  assert.equal(e.calls.done[0].kind, "text");
  assert.equal(e.calls.done[0].text, "世界");
});

/* ---------------- 契约 / 打包 ---------------- */

test("V5 三档背景色齐全；字块有 1px padding 吃掉块间缝隙", () => {
  assert.match(html, /\.ch:hover \{ background: rgba\(var\(--hi\), \.28\); \}/);
  assert.match(html, /\.ch\.on \{ background: rgba\(var\(--hi\), \.42\); \}/);
  assert.match(html, /\.ch\.on:hover \{ background: rgba\(var\(--hi\), \.62\); \}/);
  assert.match(html, /\.ch \{[\s\S]*?padding: 1px;/);
});

test("契约：CSP 允许同源脚本，pick.html 真的加载 charLayer.js", () => {
  assert.match(html, /script-src 'self' 'unsafe-inline'/);
  assert.match(html, /<script src="charLayer\.js"><\/script>/);
});

test("契约：主进程下发 chars、处理追加区域、可选 UIA 精框", () => {
  assert.match(main, /require\("\.\/charLayer\.js"\)/);
  assert.match(main, /chars: ex\.chars/);
  assert.match(main, /charLayer\.toCharBoxes/);
  assert.match(main, /ipcMain\.on\("pick-append"/);
  assert.match(main, /ocr-append-result/);
  assert.match(main, /uiaCharBoxes/);
  assert.match(main, /armPickTimer\(\)/);
  assert.match(main, /pickDisp = disp/);
});

test("契约：preload 暴露追加通道与回包订阅", () => {
  assert.match(preload, /pickAppend: \(rect\) => ipcRenderer\.send\("pick-append", \{ rect \}\)/);
  assert.match(preload, /onAppendResult: \(cb\) => on\("ocr-append-result", cb\)/);
});

test("契约：OCR 脚本吐 words、桥回包带 words，且不再用 JS 风格注释", () => {
  assert.match(bridge, /\$words \+= \[pscustomobject\]/);
  assert.match(bridge, /lines = @\(\$boxes\); words = @\(\$words\)/);
  assert.match(bridge, /words: r\.words \|\| \[\]/);
  assert.doesNotMatch(bridge.slice(bridge.indexOf("const OCR_PS"), bridge.indexOf("/** 对 PNG 缓冲做 OCR")),
    /\/\*/, "PowerShell 不认 /* */，会污染 stdout 让 JSON.parse 整段失效");
});

test("P2：UIA 字符精框脚本到位（逐字符 + 外接矩形 + 失败安全）", () => {
  assert.match(uiaPs, /GetBoundingRectangles\(\)/);
  assert.match(uiaPs, /MoveEndpointByUnit/);
  assert.match(uiaPs, /TextUnit\]::Character/);
  assert.match(uiaPs, /ConvertTo-Json/);
  assert.doesNotMatch(uiaPs, /\/\*/, "PowerShell 不认 JS 风格块注释");
  /* 占位符只允许出现在取值那一行，且主进程必须全局替换。
     注释里也写 __X__ 的话，单次 replace 会把数字塞进注释，脚本当场抛异常。 */
  assert.equal((uiaPs.match(/__X__/g) || []).length, 1);
  assert.equal((uiaPs.match(/__Y__/g) || []).length, 1);
  assert.match(main, /replace\(\/__X__\/g, String\(cx\)\)/);
  assert.match(main, /replace\(\/__Y__\/g, String\(cy\)\)/);
});

test("打包：新增的脚本与字层都进 APP_FILES，不许只炸便携版", () => {
  assert.match(pack, /'charLayer\.js', 'uia-chars\.ps1'/);
});

test("覆盖层内联脚本可被 vm 编译（无语法错误）", () => {
  const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(blocks.length >= 1);
  blocks.forEach((b) => assert.doesNotThrow(() => new vm.Script(b[1])));
});

/* ---------------- #146 默认整屏 OCR / 词级自选 / 无二次框选 ----------------
 * 用户实测：Windows OCR 中文 OcrWord 全是单字，1920×1080 满屏约 2137 块 / 557ms。
 * 所以整屏态必须：不压暗、默认全不选、单击按 wi 选整词、空白处不再框选、
 * R 才切回旧框选。下面沿用上面那套最小 DOM stub 真跑内联脚本。
 */
const fullChars = () => [
  { t: "B", x: 10, y: 10, w: 10, h: 10, on: true, wi: 0, line: 0 },
  { t: "r", x: 20, y: 10, w: 10, h: 10, on: true, wi: 0, line: 0 },
  { t: "o", x: 30, y: 10, w: 10, h: 10, on: true, wi: 0, line: 0 },
  { t: "w", x: 40, y: 10, w: 10, h: 10, on: true, wi: 0, line: 0 },
  { t: "n", x: 50, y: 10, w: 10, h: 10, on: true, wi: 0, line: 0 },
  { t: "中", x: 60, y: 10, w: 10, h: 10, on: true, wi: 1, line: 0 },
  { t: "文", x: 70, y: 10, w: 10, h: 10, on: true, wi: 2, line: 0 },
];

function openFull(env, chars) {
  env.calls.resets[0]({ mode: "fullscreen" });
  env.calls.results[0]({
    img: "", boxes: [], chars: chars || fullChars(),
    rect: { x: 0, y: 0, width: 1920, height: 1080 },
    text: "", fullscreen: true, defaultOn: false,
  });
}

test("CL-10 整词索引：连续同 (wi,line) 成组，跨组/跨行不串", () => {
  assert.deepEqual(CL.wordIndices(fullChars(), 0), [0, 1, 2, 3, 4]);
  assert.deepEqual(CL.wordIndices(fullChars(), 4), [0, 1, 2, 3, 4], "从词尾点也要选整词");
  assert.deepEqual(CL.wordIndices(fullChars(), 5), [5], "中文单字词就是单字");
  assert.deepEqual(CL.wordIndices([{ t: "a" }, { t: "b" }], 0), [0], "没有 wi 退回单字");
  const twoLines = fullChars();
  twoLines[4].line = 1;
  assert.deepEqual(CL.wordIndices(twoLines, 0), [0, 1, 2, 3], "跨行即使 wi 相同也不能合并");
});

test("CL-11 极扁 bbox 撑到最小可点高度，中心不变；不传参保持旧行为", () => {
  const ocr = {
    words: [{ text: "一", x: 0, y: 0, w: 10, h: 2 }],
    lines: [{ text: "一", x: 0, y: 0, w: 10, h: 2 }],
  };
  const rect = { x: 0, y: 0, width: 10, height: 2 };
  const plain = CL.toCharBoxes(ocr, rect, { kx: 1, ky: 1 }).chars[0];
  const raised = CL.toCharBoxes(ocr, rect, { kx: 1, ky: 1 }, { minHitH: 10 }).chars[0];
  assert.equal(plain.h, 2, "旧路径不能被动到");
  assert.equal(raised.h, 10);
  assert.equal(raised.y, -4, "撑高要保住中心：0 + 2/2 = -4 + 10/2");
  assert.equal(raised.x, plain.x);
});

test("F-1 整屏态不压暗、不铺底图、默认全不选（即使字块下发 on:true）", () => {
  const e = boot();
  openFull(e);
  assert.equal(e.byId.refine.value, "", "满屏两千字不能预选进交付框");
  assert.equal(e.byId.shot.style.display, "none");
  assert.equal(e.byId.dim.style.display, "none");
  assert.match(e.byId.tip.innerHTML, /R<\/b> 切回框选/);
  assert.equal(e.byId.again.textContent, "全选", "按钮文案要跟真实状态一致");
});

test("F-2 整屏态单击按 wi 选整词，再点整词取消；不是单字翻转", () => {
  const e = boot();
  openFull(e);
  e.mouse("mousedown", 15, 15);
  e.mouse("mouseup", 15, 15);
  assert.equal(e.byId.refine.value, "Brown", "一次点要拿下整个词块");
  e.mouse("mousedown", 15, 15);
  e.mouse("mouseup", 15, 15);
  assert.equal(e.byId.refine.value, "", "再点整组取消，不会只翻一半");
});

test("F-3 整屏态空白处拖框不触发追加区域（无二次框选）", () => {
  const e = boot();
  openFull(e);
  e.mouse("mousedown", 500, 500);
  e.mouse("mousemove", 600, 560);
  e.mouse("mouseup", 600, 560);
  assert.equal(e.calls.append.length, 0);
  assert.equal(e.calls.done.length, 0, "拖空处不能把取词整个结束掉");
});

test("F-4 R 键交 kind:mode 切回框选，不放弃本轮取词", () => {
  const e = boot();
  openFull(e);
  e.fire("keydown", { key: "r", target: {}, preventDefault() {} });
  assert.equal(e.calls.done.length, 1);
  assert.equal(e.calls.done[0].kind, "mode");
  assert.equal(e.calls.done[0].mode, "region");
});

test("F-5 主进程默认整屏、R 切回、字块上限与最小可点高度都真接线", () => {
  assert.match(main, /const PICK_MIN_HIT_H = 10;/);
  assert.match(main, /const MAX_FULL_CHARS = 4000;/);
  assert.match(main, /let mode = o\.mode === "region" \? "region" : "fullscreen";/, "不传参默认整屏");
  assert.match(main, /resetPickPage\("fullscreen"\)/);
  assert.match(main, /ocrOnce\(shot, fullRect, \{ fullscreen: true \}\)/);
  assert.match(main, /if \(kind === "mode"\)/);
  assert.match(main, /\{ minHitH: full \? PICK_MIN_HIT_H : 0 \}/);
  assert.match(main, /chars\.slice\(0, MAX_FULL_CHARS\)/, "病态页面要截断而不是卡死");
  assert.match(main, /defaultOn: full \? false : true/);
});

test("F-6 2000 块以上增量重绘 + 行缓存，不做逐帧全量 filter", () => {
  assert.match(html, /function paintCharStates\(ids\)/);
  assert.match(html, /function rowText\(c\) \{ return rowCache\[c\.line\]/);
  assert.match(html, /brush\.applied = ids/);
  assert.match(html, /paintCharStates\(prev\.concat\(ids\)\)/);
  assert.match(html, /wordIndices\(chars, brush\.anchor\)/);
});
