/* 退化重复熔断的回归锁（2026-11-19 事故）。 */
import test from "node:test";
import assert from "node:assert/strict";
import { detectRepetition, isDegenerate, splitSegments, DEFAULT_OPTS } from "../repetitionGuard.mjs";

test("切片段：换行 / 省略号 / 分号都能分开", () => {
  const segs = splitSegments("第一句\n第二句……第三句；第四句...");
  assert.ok(segs.includes("第一句"));
  assert.ok(segs.includes("第二句"));
  assert.ok(segs.includes("第三句"));
  assert.ok(segs.includes("第四句"));
});

test("真机事故文本：同一片段('冬天''冻''老'整句)反复 → 命中 repeat", () => {
  const loop = Array.from({ length: 12 }, () => "“冬天”……“冻”……“老”……“年轻”").join("\n");
  const r = detectRepetition(loop);
  assert.equal(r.repeated, true);
  assert.equal(r.code, "repeat");
  assert.ok(r.count >= DEFAULT_OPTS.repeatTimes);
});

test("真机事故文本：A-B 交替('老'/'年轻') → 命中 alternate", () => {
  // 每行是两个短片段交替，用分号分隔，整体构成 A;B;A;B... 模式
  const lines = [];
  for (let i = 0; i < 10; i++) lines.push("“冬天”……“冻”……“老”;“冬天”……“冻”……“年轻”");
  const r = detectRepetition(lines.join("\n"));
  assert.equal(r.repeated, true);
  assert.ok(r.code === "repeat" || r.code === "alternate", "至少要有一种检测命中");
});

test("误伤防护：正常排比句（每段不同）不命中", () => {
  const text = [
    "春天种地", "夏天摘菜", "秋天收获", "冬天做美食",
    "看着看着心就静下来了", "特别适合你现在的状态", "好好休息一下吧",
  ].join("\n");
  assert.equal(isDegenerate(text), false);
});

test("误伤防护：短文本里重复强调一两次不命中", () => {
  assert.equal(isDegenerate("真的吗？真的吗？真的吗？"), false, "只有 3 段，低于 minSegments");
});

test("误伤防护：纯数字列表 / 叠字语气词不命中", () => {
  assert.equal(isDegenerate(["1", "2", "3", "1", "2", "3", "1", "2", "3"].join("\n")), false);
  assert.equal(isDegenerate(["哈", "哈", "哈", "哈", "哈", "哈"].join("\n")), false);
});

test("误伤防护：片段超长（正常长句反复）不参与判定", () => {
  const long = "这是一段超过了二十四个字符限制的正常运行文字内容不应该被当成重复片段";
  assert.equal(isDegenerate(Array.from({ length: 8 }, () => long).join("\n")), false);
});

test("可注入阈值：收紧 repeatTimes 让更短的重复也命中", () => {
  const text = ["甲片段", "乙片段", "甲片段", "乙片段", "甲片段"].join("\n");
  assert.equal(isDegenerate(text, { repeatTimes: 3, minSegments: 5 }), true);
});
