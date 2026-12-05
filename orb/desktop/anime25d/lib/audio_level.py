#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
audio_level.py —— 系统播放声音实时电平采集（WASAPI loopback）

用途：给 2.5D 桌宠的「音频驱动摇摆」提供真实能量源 —— 抓系统正在播的任意声音
（音乐/视频/游戏），每 40ms 输出一行归一化 RMS 电平（0~1）到 stdout，
主进程读它并推给桌宠导演层。与字幕服务共用同一套 pyaudiowpatch 环境（asr/venv）。

设计要点：
  · 只依赖 pyaudiowpatch + numpy（asr/venv 已具备），不引新依赖。
  · loopback 设备选择借鉴 asr/subtitle_rt.py 的 pick_loopback：优先默认输出端点
    的回环，其次按默认设备名匹配同名 [Loopback]，避免蓝牙耳机插上后录错静音通路。
  · 电平按「当前会话的峰值」自适应归一化：先跑 2 秒收集峰值，之后 level = rms/peak，
    这样无论系统音量大小都能稳定映射到 0~1；静音时输出 0。
  · 每帧一行纯数字（`0.123`），便于主进程按行解析；诊断信息走 stderr。
  · 收到 stdin 任意一行即退出（主进程用它做优雅停止）。
"""
import os
import sys
import time
import threading

import numpy as np
import pyaudiowpatch as pyaudio

FRAME = 1024
HOP_MS = 40  # 与桌宠 40ms 心跳对齐


def log(*a):
    print("[audio_level]", *a, file=sys.stderr, flush=True)


def _is_loopback(d):
    return bool(isinstance(d, dict) and d.get("isLoopbackDevice"))


def pick_loopback(p):
    """返回 (index, info)。优先默认 loopback，其次按默认输出名匹配。"""
    try:
        d = p.get_default_wasapi_loopback()
        if _is_loopback(d):
            idx = int(d.get("index"))
            return idx, d
    except Exception:
        pass
    try:
        base = str((p.get_default_wasapi_device() or {}).get("name") or "")
        base = base.replace(" [Loopback]", "").strip().lower()
        for i in range(p.get_device_count()):
            d = p.get_device_info_by_index(i)
            if not _is_loopback(d):
                continue
            nm = str(d.get("name") or "").replace(" [Loopback]", "").strip().lower()
            if base and nm == base:
                return i, d
    except Exception:
        pass
    # 兜底：第一个 loopback
    for i in range(p.get_device_count()):
        d = p.get_device_info_by_index(i)
        if _is_loopback(d):
            return i, d
    return None, None


def main():
    # mock 源：仅用于沙盒/CI 里验证「脚本→主进程→桌宠」桥接链路。
    # 真机不设此变量，走下面的 WASAPI loopback。
    if os.environ.get("ORB_LEVEL_SOURCE", "").lower() == "mock":
        log("mock 电平源（验证桥接用）")
        t0 = time.time()
        n = 0
        max_frames = int(os.environ.get("ORB_LEVEL_MAX_FRAMES", "0") or 0)
        while True:
            if max_frames and n >= max_frames:
                break
            n += 1
            t = time.time() - t0
            # 模拟 2Hz 节拍 + 底噪
            lv = max(0.0, 0.35 + 0.5 * abs(np.sin(t * 2 * np.pi)))
            print(f"{min(1.0, lv):.4f}", flush=True)
            time.sleep(HOP_MS / 1000.0)
        return 0

    p = pyaudio.PyAudio()
    idx, dev = pick_loopback(p)
    if idx is None:
        log("找不到 WASAPI loopback 设备")
        p.terminate()
        return 2
    ch = int(dev.get("maxInputChannels") or 2)
    rate = int(dev.get("defaultSampleRate") or 48000)
    log("loopback:", dev.get("name"), rate, "Hz,", ch, "ch")

    try:
        stream = p.open(format=pyaudio.paInt16, channels=ch, rate=rate,
                        frames_per_buffer=FRAME, input=True,
                        input_device_index=idx)
    except Exception as e:
        log("打开 loopback 失败:", e)
        p.terminate()
        return 3

    peak = 1500.0  # 初始峰值，避免刚启动就爆表
    peak_decay = 0.9995
    # 停止监听：stdin 有输入就置 stop
    stop = threading.Event()

    def watch_stdin():
        """主进程写任意一行到 stdin 即停止；纯 EOF（无管道）不算停止信号，
        否则 headless / 重定向场景会被立即关掉，一帧电平都采不到。"""
        try:
            while True:
                line = sys.stdin.readline()
                if line == "":      # EOF：外部没接管道，忽略，继续采集
                    return
                if line.strip():    # 真收到一行指令
                    stop.set()
                    return
        except Exception:
            return

    threading.Thread(target=watch_stdin, daemon=True).start()

    log("就绪，开始输出电平")
    max_frames = int(os.environ.get("ORB_LEVEL_MAX_FRAMES", "0") or 0)
    frames = 0
    try:
        while not stop.is_set():
            if max_frames and frames >= max_frames:
                break
            frames += 1
            try:
                data = stream.read(FRAME, exception_on_overflow=False)
            except Exception as e:
                if frames <= 3:
                    log("read 异常:", type(e).__name__, str(e)[:120])
                time.sleep(0.05)
                continue
            pcm = np.frombuffer(data, dtype=np.int16).astype(np.float32)
            rms = float(np.sqrt(np.mean(pcm * pcm))) if pcm.size else 0.0
            # 自适应峰值
            if rms > peak:
                peak = rms
            else:
                peak = max(1500.0, peak * peak_decay)
            level = min(1.0, rms / peak)
            # 静音门限：RMS 很低直接归零，避免底噪抖动
            if rms < 120:
                level = 0.0
            if frames <= 3:
                log("frame", frames, "rms", round(rms, 1), "level", round(level, 4))
            print(f"{level:.4f}", flush=True)
            time.sleep(HOP_MS / 1000.0)
    finally:
        try:
            stream.stop_stream()
            stream.close()
        except Exception:
            pass
        p.terminate()
        log("已退出")
    return 0


if __name__ == "__main__":
    sys.exit(main())
