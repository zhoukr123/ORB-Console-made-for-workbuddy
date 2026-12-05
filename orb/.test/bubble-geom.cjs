/* 气泡几何验证：模拟桌宠窗真实尺寸，算出 place() 写出的 left/top，
   与 PSD 实测额头/脸缘屏幕坐标对照。纯计算，不开窗。 */
const RATIO_FOREHEAD = 0.138;   // 与 status-bubble.js 保持一致
const HEAD_L = 0.446, HEAD_R = 0.575, GAP = 6;
const CW = 1440, CH = 1920;
const FACE_Y0 = 253, FACE_Y1 = 378, FACE_X0 = 646, FACE_X1 = 824;

function placeFor(winW, winH) {
  // body.obs #stage = min(74vh, 92vw)，居中方形
  const stageW = Math.min(winH * 0.74, winW * 0.92);
  const stageH = stageW;
  const stageLeft = (winW - stageW) / 2;
  const stageTop = (winH - stageH) / 2;
  // #viewport 是 stage 内 fit 后的画布等比框
  const scale = Math.min(stageW / CW, stageH / CH);
  const vpW = CW * scale, vpH = CH * scale;
  const vpLeft = stageLeft + (stageW - vpW) / 2;
  const vpTop = stageTop + (stageH - vpH) / 2;

  const vpCx = vpLeft + vpW / 2;
  const flip = vpCx > winW / 2;

  const relLeft = vpLeft - stageLeft, relTop = vpTop - stageTop;
  const bw = 168;   // 气泡实测宽（含 padding）

  const headEdgeX = flip ? (relLeft + vpW * HEAD_L) : (relLeft + vpW * HEAD_R);
  let left = flip ? (headEdgeX - bw - GAP) : (headEdgeX + GAP);
  left = Math.max(6, Math.min(left, stageW - bw - 6));
  const top = relTop + vpH * RATIO_FOREHEAD;

  // 反算到屏幕坐标
  const screenLeft = stageLeft + left;
  const screenTop = stageTop + top;
  const foreheadY = vpTop + vpH * (FACE_Y0 / CH);
  const chinY = vpTop + vpH * (FACE_Y1 / CH);
  const faceLeftX = vpLeft + vpW * (FACE_X0 / CW);
  const faceRightX = vpLeft + vpW * (FACE_X1 / CW);

  return {
    winW, winH, flip, stageW: Math.round(stageW),
    bubble: { left: Math.round(screenLeft), top: Math.round(screenTop),
      centerY: Math.round(screenTop) },   // translate(0,-50%) → 中心=top
    face: { left: Math.round(faceLeftX), right: Math.round(faceRightX),
      forehead: Math.round(foreheadY), chin: Math.round(chinY),
      centerY: Math.round((foreheadY + chinY) / 2) },
    gapToFaceEdge: flip ? Math.round(faceLeftX - (screenLeft + bw)) : Math.round(screenLeft - faceRightX),
    bubbleCenterVsFace: Math.round(screenTop - (foreheadY + chinY) / 2),
  };
}

for (const [w, h] of [[672, 684], [900, 900], [1200, 684], [1440, 900], [1920, 1080]]) {
  const r = placeFor(w, h);
  console.log(`\n=== 窗口 ${w}x${h} ===`);
  console.log(`  stage=${r.stageW}px, flip=${r.flip}`);
  console.log(`  脸: 左${r.face.left} 右${r.face.right} 额顶${r.face.forehead} 下巴${r.face.chin} 中心Y${r.face.centerY}`);
  console.log(`  气泡: left=${r.bubble.left} top(中心Y)=${r.bubble.centerY}`);
  console.log(`  气泡中心 - 脸中心 = ${r.bubbleCenterVsFace}px  (负=更靠上，额头感)`);
  console.log(`  气泡与脸侧缘间距 = ${r.gapToFaceEdge}px (应≈${GAP})`);
  const inForeheadBand = r.bubble.centerY >= r.face.forehead - 30 && r.bubble.centerY <= r.face.chin;
  console.log(`  垂直落点: ${inForeheadBand ? '✅ 在额顶~下巴区间内' : '❌ 偏出脸部'}`);
}
