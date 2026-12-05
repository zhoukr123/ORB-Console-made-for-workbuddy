/* orbSpeech.js —— 文本驱动的桌宠表演（Open-LLM-VTuber / VTS 成熟思路）
 *
 * 输入是 Agent 已生成的回复文本，不依赖音频波形。输出三样东西：
 *   1) expression：整句的情绪表情（用于表情混音层）
 *   2) lip：逐字口型序列 [{o,ms}, ...] —— 按字数和标点生成开合节奏，
 *      标点处停顿；不是逐音素，但比"全程张嘴"自然得多。
 *   3) gesture：句首语义动作（问句歪头、感叹挥手、安慰点头…）
 *
 * 全部是纯函数，可在 node 里单测；不碰 PIXI / Cubism。
 */
(function (root) {
  'use strict';

  /* 情绪词典：命中即给出表情权重。中文场景按常见 Agent 语气整理。 */
  const EMOTION_WORDS = {
    smile: ['开心', '高兴', '太好了', '哈哈', '嘿嘿', '棒', '喜欢', '谢谢', '恭喜', 'nice', 'good', 'great', '哈哈哈哈'],
    shy: ['害羞', '脸红', '不好意思', '嘛', '啦', '讨厌', '嘿嘿', '乖'],
    surprised: ['哇', '诶', '咦', '居然', '竟然', '没想到', '天哪', '真的吗', '！', '!'],
    angry: ['生气', '讨厌', '可恶', '哼', '不满', '真是的'],
    sad: ['难过', '伤心', '抱歉', '对不起', '可惜', '唉', '遗憾'],
    gloom: ['唉', '无奈', '算了', '累', '疲', '没劲', '无聊'],
    sleepy: ['困', '睡', '打哈欠', '熬夜', '晚安', 'zzz'],
    think: ['嗯', '让我想', 'consider', '也许', '可能', '我觉得', '分析', '思考'],
  };

  /* 语义动作：按文本模式触发，取第一个命中的。 */
  const GESTURE_RULES = [
    { re: /[？?]$|[吗嘛呢][？?]?$/, gesture: 'curious_tilt', why: '问句→歪头好奇' },
    { re: /[！!]{1,}|哇|太好了|恭喜|棒/, gesture: 'happy_bounce', why: '感叹→开心弹跳' },
    { re: /抱歉|对不起|难过|别哭|没事的|抱抱|安慰/, gesture: 'comfort_nod', why: '安慰→点头' },
    { re: /思考|让我想|也许|可能|分析|嗯+/, gesture: 'think_look', why: '思考→眺望' },
    { re: /嗨|你好|欢迎|hello|hi[!！。.]/, gesture: 'greet', why: '问候→打招呼' },
    { re: /困|晚安|睡|zzz/, gesture: 'tired_sigh', why: '困倦→叹气' },
    { re: /害羞|脸红|不好意思/, gesture: 'shy_glance', why: '害羞→偷瞄' },
  ];

  /* 情绪 → 表情 key（与 orb.interaction.json 的 expressionBlends 对齐） */
  const EMOTION_TO_EXPR = {
    smile: 'smile', shy: 'shy', surprised: 'surprised', angry: 'angry',
    sad: 'sad', gloom: 'gloom', sleepy: 'sleepy', think: null,
  };

  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

  /* 情绪打分：词典命中次数 + 标点加权，取最高。 */
  function detectEmotion(text) {
    const t = String(text || '');
    const scores = {};
    for (const [emo, words] of Object.entries(EMOTION_WORDS)) {
      let n = 0;
      for (const w of words) {
        if (!w) continue;
        let p = 0;
        while ((p = t.indexOf(w, p)) !== -1) { n++; p += w.length; }
      }
      if (n) scores[emo] = n;
    }
    // 标点情绪
    const bang = (t.match(/[！!]/g) || []).length;
    const question = (t.match(/[？?]/g) || []).length;
    if (bang) scores.surprised = (scores.surprised || 0) + bang * 0.6;
    if (question) scores.think = (scores.think || 0) + question * 0.4;
    let best = null, top = 0;
    for (const [k, v] of Object.entries(scores)) if (v > top) { top = v; best = k; }
    return { emotion: best || 'calm', scores };
  }

  /* 文本 → 口型序列。
   * 成熟做法是按"发声单元"给开合，这里没有音素，所以用汉字/单词作近似：
   *   - 每个汉字/字母词算一个 beat，张嘴 ms 随字数自适应（快语速更短）
   *   - 逗号/顿号停 120ms，句号/问号/叹号停 240ms，省略号停 360ms
   *   - 总时长上限 maxMs，避免长回复让嘴一直动
   */
  function buildLip(text, opts) {
    const o = opts || {};
    const t = String(text || '').replace(/\s+/g, '');
    const maxMs = o.maxMs || 8000;
    const beats = [];
    const unit = o.unitMs || 150;      // 每字开口基准时长
    const gap = o.gapMs || 55;         // 每字闭合间隙
    let acc = 0;
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (/[，,、；;]/.test(ch)) { beats.push({ o: 0, ms: 120 }); acc += 120; continue; }
      if (/[。．.！!？?]/.test(ch)) { beats.push({ o: 0, ms: 240 }); acc += 240; continue; }
      if (/…/.test(ch)) { beats.push({ o: 0, ms: 360 }); acc += 360; continue; }
      if (!/[\u4e00-\u9fa5a-zA-Z0-9]/.test(ch)) continue;
      // 情绪影响张嘴幅度：惊讶/开心嘴大，思考/困倦嘴小
      const amp = o.amp || 0.9;
      beats.push({ o: +clamp01(amp * (0.7 + 0.3 * Math.random())).toFixed(2), ms: unit });
      beats.push({ o: 0, ms: gap });
      acc += unit + gap;
      if (acc >= maxMs) break;
    }
    if (!beats.length) beats.push({ o: 0, ms: 0 });
    return { beats, durationMs: beats.reduce((s, b) => s + b.ms, 0) };
  }

  /* 语义动作：问句/感叹/安慰等，返回动作名与理由。 */
  function detectGesture(text) {
    const t = String(text || '');
    for (const r of GESTURE_RULES) {
      if (r.re.test(t)) return { gesture: r.gesture, why: r.why };
    }
    return null;
  }

  /* 总入口：文本 → 完整表演指令 */
  function compose(text, opts) {
    const emo = detectEmotion(text);
    const lip = buildLip(text, Object.assign({}, opts, { amp:
      (emo.emotion === 'surprised' || emo.emotion === 'smile') ? 1.0 :
      (emo.emotion === 'gloom' || emo.emotion === 'sleepy' || emo.emotion === 'think') ? 0.5 : 0.85 }));
    return {
      text: String(text || ''),
      emotion: emo.emotion,
      expression: EMOTION_TO_EXPR[emo.emotion] || null,
      lip,
      gesture: detectGesture(text),
    };
  }

  root.OrbSpeech = { compose, detectEmotion, buildLip, detectGesture, EMOTION_TO_EXPR };
})(typeof window !== 'undefined' ? window : globalThis);

if (typeof module !== 'undefined' && module.exports) module.exports = globalThis.OrbSpeech;
