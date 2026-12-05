/* 实时字幕回环恢复回归（2026-11-19）。
 * 症状：日志无限刷「读取回环失败: 'NoneType' object has no attribute 'read'」，
 * 字幕服务假活在跑、实际再也不采一帧。根因是读失败把 stream 置 None，
 * 但重开条件只看设备 key 是否变化；同一设备时永远不再 open。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const src = fs.readFileSync(path.join(ROOT, "..", "asr", "subtitle_rt.py"), "utf8");

test("回环读失败后，同一设备也必须重开采集流", () => {
  assert.match(src, /if stream is None or key != cur_key:/,
    "重开条件必须包含 stream is None，不能只比较设备 key");

  const start = src.indexOf("读取回环失败，1 秒后重开");
  const end = src.indexOf("pcm = pcm_resample", start);
  assert.ok(start > -1 && end > start, "找不到读失败处理块");
  const block = src.slice(start, end);
  assert.match(block, /stream = None/, "读失败必须把 stream 置空");
  assert.match(block, /time\.sleep\(1\.0\)/, "重开前退避 1 秒，避免设备忙时打死循环");
});
