#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
mee_beats.py —— 用 MEE（Music Evidence Engine）分析音频文件，输出桌宠摇摆用的节拍网格。

 why：MEE 是离线音乐理解引擎（BPM/节拍/能量），是「精准卡点摇摆」的甜区。
       本脚本是薄封装：调 MEE 的 analyze()，从返回的 JSON 里抽出 bpm + beat 时间轴，
       输出一行精简 JSON 给主进程，主进程再推给桌宠的 music-beats 通道。

 输出（stdout 一行 JSON）：
   {"ok":true, "bpm":120.0, "beats":[0.0,0.5,1.0,...], "duration":180.2, "confidence":0.8}
 失败（stdout 一行）：
   {"ok":false, "error":"..."}

 依赖：asr/venv（已装 MEE + librosa/soundfile/scipy/onnxruntime）。
 用法：python mee_beats.py <音频文件路径>
"""
import sys
import json

try:
    import music_evidence_engine as mee
except Exception as e:
    print(json.dumps({"ok": False, "error": "MEE 未安装: " + str(e)}, ensure_ascii=False), flush=True)
    sys.exit(0)


def extract(result):
    """从 MEE 的 analyze() 结果里抽 bpm + beat 时间轴。字段可能嵌套，做兼容。"""
    bpm = 0.0
    # MEE 0.1.6 实际结构：summary.bpm；兼容其他位置
    summary = result.get("summary") if isinstance(result.get("summary"), dict) else {}
    for key in ("bpm", "tempo", "kick_bpm"):
        v = summary.get(key)
        if isinstance(v, (int, float)) and v > 0:
            bpm = float(v)
            break
    if not bpm:
        for key in ("bpm", "tempo", "kick_bpm"):
            v = result.get(key)
            if isinstance(v, (int, float)) and v > 0:
                bpm = float(v)
                break

    duration = 0.0
    for key in ("duration_sec", "duration", "dur"):
        v = summary.get(key, result.get(key))
        if isinstance(v, (int, float)) and v > 0:
            duration = float(v)
            break

    # MEE 不直接给 beat 时间点数组（timeline.energy 是分段能量），
    # 用 bpm 生成均匀网格即可；若将来 MEE 版本给了 beat_times 则优先用。
    beats = []
    for key in ("beats", "beat_times", "onsets"):
        v = result.get(key)
        if isinstance(v, list):
            beats = [float(x) for x in v if isinstance(x, (int, float))]
            break

    conf = 0.0
    confidence = result.get("confidence") if isinstance(result.get("confidence"), dict) else {}
    fit = confidence.get("fit") if isinstance(confidence.get("fit"), dict) else {}
    if isinstance(fit.get("beat"), (int, float)):
        conf = float(fit["beat"])

    return bpm, beats, duration, conf


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "缺少音频路径"}, ensure_ascii=False), flush=True)
        return
    path = sys.argv[1]
    try:
        result = mee.analyze(path, format="json", brief=False)
    except Exception as e:
        print(json.dumps({"ok": False, "error": "分析失败: " + str(e)[:300]}, ensure_ascii=False), flush=True)
        return

    bpm, beats, duration, conf = extract(result)
    # 若 MEE 没给 beat 时间轴但给了 bpm，用 bpm 生成均匀网格
    if not beats and bpm > 0 and duration > 0:
        period = 60.0 / bpm
        t = 0.0
        while t < duration:
            beats.append(round(t, 3))
            t += period
    out = {
        "ok": True,
        "bpm": round(bpm, 1),
        "beats": beats[:2000],   # 上限，避免超长曲目的 IPC 体积
        "duration": round(duration, 2),
        "confidence": round(conf, 2),
        "keys": list(result.keys())[:20],   # 调试用
    }
    print(json.dumps(out, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
