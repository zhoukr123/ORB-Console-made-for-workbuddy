/* orb-draw 容错回归锁（2026-11-23）。
 * 根因：模型把 JSON 里的 `"y":225,"s":` 手滑写成 `"y">"…"`，一次 JSON.parse
 * 失败就让整张图作废。修复：解析失败时打捞 ops 数组里合法的独立 op，坏 op 丢弃，
 * 图照画并如实提示丢弃数。这里把前端内联的 salvageDrawSpec 抠出来跑真实样本，
 * 既锁行为也锁接线。 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const src = fs.readFileSync(path.join(ROOT, "desktop", "companionMode.js"), "utf8");

/* 从源码里截取纯函数体，用 new Function 构造，避免复制一份逻辑导致测试自说自话。 */
function loadSalvage() {
  const a = src.indexOf("function salvageDrawSpec(raw)");
  const b = src.indexOf("function drawBlock(text)", a);
  assert.ok(a > 0 && b > a, "前端必须有 salvageDrawSpec 且位于 drawBlock 之前");
  const body = src.slice(a, b);
  return new Function(body + "\nreturn salvageDrawSpec;")();
}

/* 真实坏样本：最后一条 op 的 `"y":225,"s":` 被写成 `"y">"…"`。 */
const BAD_RAW = '{"w":480,"h":320,"bg":"#101418","ops":['
  + '{"t":"rrect","x":20,"y":20,"w":440,"h":60,"r":12,"fill":"#1f2733","stroke":"#4ea1ff"},'
  + '{"t":"text","x":40,"y":45,"s":"CHANGSHA","color":"#ffffff","size":3},'
  + '{"t":"text","x":40,"y":85,"s":"TEMP 18C","color":"#aabbcc","size":2},'
  + '{"t":"text","x":40,"y">"温馨提示：早晚温差较大，注意添衣", "color":"#ff8800", "size": 2}]}';

test("DS-1 合法 JSON 直通，不打捞不报丢弃", () => {
  const salvage = loadSalvage();
  const good = '{"w":480,"h":320,"ops":[{"t":"rect","x":0,"y":0,"w":10,"h":10,"fill":"#fff"}]}';
  const r = salvage(good);
  assert.equal(r.dropped, 0, "合法指令不该报丢弃");
  assert.equal(r.spec.ops.length, 1);
  assert.equal(r.spec.w, 480);
});

test("DS-2 真实坏样本：坏 op 丢弃、好 op 救回、画布参数保留", () => {
  const salvage = loadSalvage();
  const r = salvage(BAD_RAW);
  assert.ok(r.spec, "必须打捞出可用 spec，而不是整张图作废");
  assert.equal(r.spec.w, 480);
  assert.equal(r.spec.h, 320);
  assert.equal(r.spec.bg, "#101418");
  assert.equal(r.spec.ops.length, 3, "救回 3 条合法 op");
  assert.equal(r.dropped, 1, "如实报 1 条格式错误");
  assert.equal(r.spec.ops[0].t, "rrect");
  assert.equal(r.spec.ops[2].s, "TEMP 18C");
});

test("DS-3 打捞结果能被确定性渲染器画出真 PNG", async () => {
  const { renderDrawing } = await import("../pngDraw.mjs");
  const r = loadSalvage()(BAD_RAW);
  const out = renderDrawing(r.spec);
  assert.equal(out.ok, true, "救回的指令必须真能出图");
  assert.ok(out.png && out.png.length > 0);
  assert.equal(out.modelCalls, 0, "确定性渲染不调模型");
});

test("DS-4 字符串里的括号不误导打捞（嵌套对象/转义引号）", () => {
  const salvage = loadSalvage();
  const raw = '{"w":480,"h":320,"ops":['
    + '{"t":"legend","x":10,"y":10,"items":[{"label":"A ] }","color":"#4ea1ff"}]},'
    + '{"t":"text","x":40,"y":45,"s":"HE \\" ] } LO","color":"#fff","size":2}]}';
  const r = salvage(raw);
  assert.equal(r.dropped, 0, "字符串内的 ] 与 } 不该被当作结构结束");
  assert.equal(r.spec.ops.length, 2);
});

test("DS-5 一条合法 op 都没有时如实失败，绝不编造", () => {
  const salvage = loadSalvage();
  const r = salvage('{"w":480,"h":320,"ops":[{"t":"text","x">"坏", "s":"x"}]}');
  assert.equal(r.spec, null, "全坏就不出图");
  assert.ok(r.dropped >= 1);
});

test("DS-6 接线：drawBlock 失败走打捞，图上标注丢弃数", () => {
  assert.match(src, /try\s*\{\s*spec\s*=\s*JSON\.parse\(m\[1\]\);\s*\}\s*catch/, "解析失败要有 catch");
  assert.match(src, /var salv\s*=\s*salvageDrawSpec\(m\[1\]\)/, "catch 里必须调打捞");
  assert.match(src, /mountDraw\(node, d\.spec, d\.dropped\)/, "丢弃数要传到图上");
  assert.match(src, /已跳过\s*['"]?\s*\+?\s*dropped/, "图上要如实标注跳过条数");
});
