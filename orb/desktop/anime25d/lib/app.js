/*!
 * Anime2.5DRig — app.js
 * Editor UI, animation, input devices and OBS view.
 * Classic script (no modules) so that index.html also works from file://.
 * MIT License
 */
(function(){
'use strict';
const APP_VERSION='2.0.0';
const RT=window.RigRuntime, FF=window.FaceFeatures;
const QUERY=new URLSearchParams(location.search);
const OBS_MODE=QUERY.get('obs')==='1', CAMERA_MODE=QUERY.get('cam')==='1';
if(OBS_MODE)document.body.classList.add('obs');
const $=id=>document.getElementById(id);
const clamp=(v,a,b)=>v<a?a:v>b?b:v;
function smooth(t){t=clamp(t,0,1);return t*t*(3-2*t);}
const round2=v=>Math.round(v*1000)/1000;
$('appVersion').textContent='v'+APP_VERSION.replace(/\.0$/,'');

// ---------- small helpers ----------
const statusEl=$('appStatus');let statusTimer=null;
function status(message,error=false){
  statusEl.textContent=message;statusEl.classList.toggle('error',error);statusEl.classList.remove('fade');
  clearTimeout(statusTimer);if(!error)statusTimer=setTimeout(()=>statusEl.classList.add('fade'),6000);
}
function download(blob,name){
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.style.display='none';
  document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),10000);
}
function storageGet(key){try{return localStorage.getItem(key);}catch(err){return null;}}
function storageSet(key,value){localStorage.setItem(key,value);}
function baseFileName(){return RT.safeFileName(modelName,'avatar');}

// ---------- WebGL ----------
const cv=$('cv');
const gl=cv.getContext('webgl',{alpha:true,antialias:true,premultipliedAlpha:true,preserveDrawingBuffer:false});
if(!gl){$('dropStatus').textContent='このブラウザではWebGLを使用できません。ハードウェアアクセラレーションを有効にしてください。';return;}
let renderer;
try{renderer=window.RigRenderer.create(gl);}catch(err){$('dropStatus').textContent='描画の初期化に失敗しました: '+err.message;return;}
const EXPORT_BG={transparent:[0,0,0,0],green:[0,177/255,64/255,1],dark:[20/255,21/255,28/255,1]};

// ---------- model state (rebuilt per PSD) ----------
let modelId='',modelName='',currentRig=null,background='checker',paused=false,contextLost=false,lastFrame=null,capturePending=false,dirty=true;
let layers=[],A=null,baseAnchors=null,anchorOffsets={},CW=768,CH=768,FS=1,NP=null,BP=null,FC=null,CHEST=null,hasEyeClose2=false;
let lastPsd=null,lastPre=null,anchorMode=false,anchorPreview=null,highlightLayer=null;
const bounce={x:0,v:0,dy:0};
/* 全局发壳弹簧：所有头发层共用同一 x→位移场，避免层间因各自弹簧参数不同
   而在半透明发缕之间错相、露背景。upper 跟头摆，lower 跟身摆，按 y 过渡。 */
let hairShell=[];
let hairRootY=0,hairTipY=1;
/* 逐束差异物理（Phase 4b）：成熟 rig 用多套 hair 弹簧模板（刚/柔、快/慢）
   分别驱动前发短束、后发长缕、侧发、呆毛。这里把每套模板绑到全局发束场；
   采样统一用全局 (x,y) → 同一位置的可见层/补底层得到相同位移，不重影。
   Phase 4c（2026-12-03）：拉大"前发/侧发 vs 上衣/后发"的可感知差异。
   设计分离原则——视差(hw/dd)只负责贴身不露缝，摆动只负责物理感；
   上衣没有任何摆动通道，所以只要把前发/侧发的摆动做足，差异自然可见。 */
/* Phase 4e（2026-12-03，按"符合物理实际"重定标）：
   视差与摆动彻底分成两条通道。摆动的目标里**不含任何平移项**
   （不含 headDX/bodyDX），因此前发/侧发与上衣在结构上不可能同步
   （旧实现含平移项，实测相关系数 0.98~0.99，即"跟着上衣走"的根因）。
   振幅按真实单摆标定，不做屏幕可见性放大：
     周期 T=2π√(L/g)；发束越长 → 周期越长、越飘；越短 → 越快越硬。
     同样角位移下，摆幅 A ∝ L（越长端点线位移越大）。
   grow 为发束实际长度对基准长度(940px)的比值，由 initHairStrands 按 tip-root 实测。 */
const HAIR_STRAND_TPL={
  // 前发：短、硬、单束质量大 → 周期短、反应快、单位长度摆幅最小
  frontHair:{stiffK:132,stiffD:16.0,softK:42,softD:2.7,stiffGain:1.15,softGain:1.45,phaseStep:0.85,grav:0.55},
  // 侧发：薄且外露（本 PSD 由后发外缘升格而来）→ 单位长度摆幅最大
  sideHair: {stiffK:36,stiffD:4.6, softK:11,softD:1.10,stiffGain:1.55,softGain:1.30,phaseStep:1.15,grav:1.00},
  // 后发：厚、长、质量最大 → 阻尼高，单位长度摆幅居中
  backHair: {stiffK:58,stiffD:8.6, softK:15,softD:1.30,stiffGain:1.40,softGain:1.25,phaseStep:1.35,grav:0.90},
  ahoge:    {stiffK:150,stiffD:19, softK:52,softD:3.3,stiffGain:1.00,softGain:1.20,phaseStep:0.55,grav:0.30},
};
// 基准长度：单摆标定里 940px 对应 grow=1（本 PSD 实际最长束 583px → grow 0.62）
const STRAND_REF_LEN=940;
/* grow 下限原为 0.25，会把短束的长度比人为抬高：frontHair#1 实长 175px
   → 真实 grow 0.186，被抬到 0.25（放大 1.34×），单位长度摆幅随之虚高
   （实测 5.154‰ vs 同类 3.61/3.91‰）。摆幅必须严格正比于真实长度，
   否则"短刘海比长鬓发摆得还猛"，违反单摆规律。下限降到 0.15 仅防零。 */
const STRAND_GROW_MIN=0.15;
// 侧发软层增益上限：soft 弹簧 gain 过高会把发束拉成大幅过冲（实测 dx 达 -20px），
// 出现撕裂感。这里对 softGain 做硬上限，stiff 层承担主要响应。
const SIDE_SOFT_GAIN_CAP=1.55;
let hairStrands=[];
/* Phase 3/4 部件摆锤链：手臂 3 段×2、裙摆 4 片、配饰 4 件，各自独立弹簧状态。
   每条链按 rig.json physicsTemplates 的 stiffness/drag/gravity/wind 映射；
   静止（所有 swing 参数=0）时 dx 严格为 0，静态基准不变。 */
let partPendulums=null;
function invalidate(){dirty=true;}

function makeThumb(img){
  if(OBS_MODE||typeof document==='undefined')return '';
  try{
    const s=Math.min(1,64/Math.max(img.width,img.height)),tw=Math.max(1,Math.round(img.width*s)),th=Math.max(1,Math.round(img.height*s));
    const full=document.createElement('canvas');full.width=img.width;full.height=img.height;full.getContext('2d').putImageData(img,0,0);
    const t=document.createElement('canvas');t.width=tw;t.height=th;const ctx=t.getContext('2d');ctx.imageSmoothingQuality='high';ctx.drawImage(full,0,0,tw,th);
    return t.toDataURL('image/png');
  }catch(err){return '';}
}
function prepareLayers(rig){
  const prepared=[],W=rig.canvas.w;
  const maxTexture=gl.getParameter(gl.MAX_TEXTURE_SIZE),maxViewport=gl.getParameter(gl.MAX_VIEWPORT_DIMS);
  if(rig.canvas.w>maxViewport[0]||rig.canvas.h>maxViewport[1]||rig.canvas.w>maxTexture||rig.canvas.h>maxTexture)throw new Error('この端末の描画サイズ（'+Math.min(maxViewport[0],maxTexture)+'px）を超えています。PSDを縮小してください');
  try{
    for(const Lr of rig.layers){
      if(Lr.w>maxTexture||Lr.h>maxTexture)throw new Error('画像パーツがこの端末の上限 '+maxTexture+'px を超えています');
      const L=Object.assign({visible:true,opacity:1},Lr,{id:String(Lr.z)+':'+Lr.name});
      delete L.img;
      L.defaultDepth=L.depth;L.defaultOpacity=L.opacity;
      prepared.push(L);
      const cell=(L.phys?30:42)*Math.max(0.6,W/768);
      const {nx,ny}=RT.meshSize(L.w,L.h,cell),nv=(nx+1)*(ny+1);
      const base=new Float32Array(nv*2),uv=new Float32Array(nv*2);
      let k=0;
      for(let j=0;j<=ny;j++)for(let i=0;i<=nx;i++){base[k]=L.x+L.w*i/nx;base[k+1]=L.y+L.h*j/ny;uv[k]=i/nx;uv[k+1]=j/ny;k+=2;}
      const idx=new Uint16Array(nx*ny*6);let q=0;
      for(let j=0;j<ny;j++)for(let i=0;i<nx;i++){const a=j*(nx+1)+i,b=a+1,c=a+nx+1,d=c+1;idx[q++]=a;idx[q++]=b;idx[q++]=c;idx[q++]=b;idx[q++]=d;idx[q++]=c;}
      L.base=base;L.cur=new Float32Array(base);
      L.bn=Rigger.baseName(L.name.replace(/_(l|r)$/,''));
      // 分段手臂共用原完整手臂的纵向权重区间；@armroot=<y>,<h> 由 PSD 层名提供。
      if(L.armRoot){L.armY0=L.armRoot[0];L.armH=L.armRoot[1];}
      // 左右腕レイヤーは父(JSON)側で side が付かないため、重心で左右を決める。
      // 顔の中心より左なら左手 = 'L'、右なら右手 = 'R'。
      /* 臂侧判定已无下游消费（手臂动作停用），保留字段仅为兼容旧存档与探针。 */
      if(L.bn==='handwear'&&!L.side)L.armSide=(L.x+L.w/2)<rig.anchors.neckPivot.cx?'L':'R';
      // Phase 3/4：把层归入部件摆锤链，确定段号（0=根/1..=末梢）。
      // 2026-12-05：armL/armR 已从 PART_CHAINS 移除，handwear 不再匹配任何链。
      for(const c of PART_CHAINS){
        if(!c.layer.test(L.name))continue;
        L.partKey=c.key;
        const m=L.name.match(/_(\d+)/);
        if(c.key==='skirt')L.partSeg=(m?Number(m[1]):1)-1;
        else L.partSeg=1;   // 挂物取末段：响应身体运动，根段作缓冲
        break;
      }
      if(L.strands&&L.strands.length){
        const S=L.strands,nS=S.length;
        let spacing=120;
        if(nS>1){const ds=[];for(let s=1;s<nS;s++)ds.push(S[s].x-S[s-1].x);ds.sort((a,b)=>a-b);spacing=ds[ds.length>>1];}
        const sig=Math.max(1,spacing*0.6);
        L.sw=new Float32Array(nv*nS);L.su=new Float32Array(nv);
        // 连续发壳：相位只由发丝的全局 x 决定，与层无关。这样同一 x 位置的
        // 前发/后发丝共享同一摆动相位，移动时不会彼此分开露出背景缝。
        // 多视图（侧/背/俯视）证实头发是一整片连续壳，本改动贴合真实结构。
        L.spr=S.map((s,i)=>({stiff:{x:0,v:0,dx:0},soft:{x:0,v:0,dx:0},phase:s.x/(spacing||120)*1.1}));
        for(let v=0;v<nv;v++){
          const x=base[v*2],y=base[v*2+1];let tot=0;
          for(let s=0;s<nS;s++){const w=Math.exp(-Math.pow((x-S[s].x)/sig,2));L.sw[v*nS+s]=w;tot+=w;}
          let rY=0,tY=0;
          if(tot>1e-6){for(let s=0;s<nS;s++){L.sw[v*nS+s]/=tot;rY+=L.sw[v*nS+s]*S[s].rootY;tY+=L.sw[v*nS+s]*S[s].tipY;}}
          else{L.sw[v*nS]=1;rY=S[0].rootY;tY=S[0].tipY;}
          L.su[v]=clamp((y-rY)/Math.max(1,tY-rY),0,1);
        }
      }
      // 三角形按深度排序缓冲（仅椭球投影的头部层用，逐顶点深度 vdepth 在 applyAnchors 里算）
      L.idxBase=idx.slice();L.idxSorted=new Uint16Array(idx.length);
      const image=(typeof ImageData!=='undefined')?new ImageData(Lr.img.data,Lr.img.width,Lr.img.height):Lr.img;
      /* 诊断用 alpha 掩膜（降采样 1/8）：头发层 bbox 可能横跨整幅画布，
         探针必须按像素 alpha 判断"该点实际可见的是哪一层"，否则会误判。
         只对头发/可动层建，内存约 W*H/64 字节，开销可忽略。 */
      if(L.hairFollow||L.strands){
        const f=8,aw=Math.max(1,Math.ceil(L.w/f)),ah=Math.max(1,Math.ceil(L.h/f));
        const am=new Uint8Array(aw*ah),src=image.data,sw=image.width,sh=image.height;
        /* 取 f×f 块内的**最大** alpha，而不是单点采样：
           细发丝只有几个像素宽，单点采样会漏掉整片发束（实测 layer 全为 null）。 */
        for(let ay=0;ay<ah;ay++)for(let ax=0;ax<aw;ax++){
          let mx=0;
          const y0=ay*f,x0=ax*f;
          for(let yy=y0;yy<Math.min(sh,y0+f);yy++)for(let xx=x0;xx<Math.min(sw,x0+f);xx++){
            const a=src[(yy*sw+xx)*4+3];if(a>mx)mx=a;
          }
          am[ay*aw+ax]=mx;
        }
        L.alphaMap={w:aw,h:ah,f,d:am};
      }
      L.thumb=makeThumb(image);
      renderer.upload(L,{positions:L.cur,uvs:uv,indices:idx,image});
    }
    // 静态补底层必须与 owner 共享同一套「刚体视差」：否则椭球投影/发梢跟随
    // 改变可见层位移后，补底仍停在旧 depth，边缘露出的不是补底而是背景。
    for(const L of prepared){
      if(!L.backing)continue;
      const want=L.name.replace(/^zz_backing_/,'').replace(/_/g,' ').trim();
      L.backingOwner=prepared.find(o=>!o.backing&&(o.bn===want||o.name===want||o.name.replace(/_/g,' ')===want))||null;
      // Phase 3/4：手臂/裙摆 backing 继承可见层的部件链，随同位移（否则抵消可见运动）。
      /* 2026-12-05：手臂动作停用 → hand backing 不再挂到 armL/armR 链
         （链已删除，硬挂会得到 undefined）。backing 与可见层共享同一
         位移场的前提不再需要：两者都恒定静止。 */
      if(/^zz_backing_bottomwear/.test(L.name)){L.partKey='skirt';L.partSeg=1.5;}
    }
    return prepared;
  }catch(err){prepared.forEach(renderer.dispose);throw err;}
}
// Front-hair block weights depend on the face anchor, so they follow anchor edits.
function buildBangWeights(L){
  if(L.bn!=='front hair'||!L.su){L.bw=null;return;}
  const fw=A.face.x1-A.face.x0,fcx=A.face.cx,f=36,b1=fcx-fw*0.22,b2=fcx+fw*0.22,nv=L.base.length/2;
  L.bw=new Float32Array(nv*3);
  for(let v=0;v<nv;v++){const x=L.base[v*2],s1=smooth((x-b1)/f+0.5),s2=smooth((x-b2)/f+0.5);L.bw[v*3]=1-s1;L.bw[v*3+1]=s1*(1-s2);L.bw[v*3+2]=s2;}
}
/* 椭球投影视差深度：头部层每层一个标量 pz（层内刚体不变形），
   同一椭球面由重心位置决定，相邻层 pz 连续 → 转头位移差小 → 发丝/脸无缝。
   多视图（45°/俯仰）测得头宽≈脸宽×2.4，据此定椭球半轴。
   层内三角排序用的逐顶点深度单列 vdepth，不参与几何位移。 */
function buildEllipsoidDepth(L){
  L.pz=null;L.vdepth=null;L.hairFollow=false;
  const dt=TUNE.depthTuning;
  if(!dt.ellipsoid||L.group!=='head')return;
  // 补底层与可见层共享同一视差语义：名字里 zz_backing_ 后面的部分就是 owner。
  const owner=L.backingOwner;
  const bn=L.backing?(owner?owner.bn:L.name.replace(/^zz_backing_/,'').replace(/_/g,' ').trim()):L.bn;
  const fw=A.face.x1-A.face.x0,fh=A.face.y1-A.face.y0;
  const rx=Math.max(1,fw*1.0),ry=Math.max(1,fh*0.78);
  const cx=FC.x,cy=(A.face.y0+A.face.y1)/2;
  const surf=(x,y)=>{const nx=(x-cx)/rx,ny=(y-cy)/ry;return Math.sqrt(Math.max(0,1-nx*nx-ny*ny));};
  // 头部所有层共用同一个视差深度：脸和头发在转头时严格同步，
  // 层间零位移差 → 脸颊与鬓发不再裂开。立体感由「头整体 vs 身体」的视差承担。
  // 后发仍保留极小 spread 以维持层次，但小到不露缝。
  const backBias=(bn==='back hair')?-dt.ellipsoidLayerSpread:0;
  L.pz=1 + (surf(cx,cy)-0.45)*dt.ellipsoidGain + backBias;
  // 长发标记：发根跟头，发梢按 y 平滑过渡到身体视差，避免肩/手/躯干处露背景。
  L.hairFollow=(bn==='back hair'||bn==='front hair'||bn==='side hair'||bn==='ahoge');
  /* 头发类别：决定"摆动"由谁驱动。视差(hw/dd)对所有类别一律保留，
     只负责贴身不露缝；摆动通道才做差异，这是本次修复的核心分层。 */
  L.hairKind=bn==='front hair'?'frontHair':bn==='side hair'?'sideHair'
    :bn==='ahoge'?'ahoge':bn==='back hair'?'backHair':null;
  // 逐顶点深度仅用于三角排序（不改几何）
  const nv=L.base.length/2,vd=new Float32Array(nv);
  for(let i=0;i<nv;i++)vd[i]=surf(L.base[i*2],L.base[i*2+1]);
  L.vdepth=vd;
}
function initHairShell(){
  const n=Math.max(12,Math.round((CW||1440)/40));
  hairShell=[];
  for(let i=0;i<n;i++){
    const mk=()=>({x:0,v:0,dx:0});
    hairShell.push({x:(CW||1440)*(i+0.5)/n,phase:i*1.1,
      upper:{stiff:mk(),soft:mk()},lower:{stiff:mk(),soft:mk()}});
  }
}
/* Phase 3/4 部件摆锤链定义。每条链 3~4 段，段号越大越靠末端（鞭式跟随）。
   layers 为 PSD 层名（已去 _数字 前的 bn 用完整 name 匹配），drive 为驱动参数。
   接触焊接：相邻段共享同一链的相邻摆锤，用链内插值保证重叠区位移连续。

   2026-12-05 用户决定：**放弃手臂与手部动作**（2.5D 顶点变换做手臂会拉出重影，
   原画手臂是整块贴片、没有分段关节信息，任何旋转/FK 都会让边缘重复成像）。
   armL/armR 两条链已从本表移除 → handwear_1..6 不再进入 partKey 体系，
   handwear 层保持原画的静态姿态，只保留下面的「轻微整体摆动」兼容分支（默认零值）。
   手臂/手部能力的完整设计、pivot 实测数据、手型库与重新接入方式见
   anime25d/handshapes/ARM_HAND_INTEGRATION.md。 */
const PART_CHAINS=[
  // 裙摆实际只有 3 片（bottomwear_1/2/3）。旧正则 [1-4] 把布偶
  // （bottomwear_4）误当成第 4 片末段，所以布偶完全跟着裙子摆。
  {key:'skirt',tpl:'cloth-heavy',drive:'skirtSwing',segs:3,layer:/^bottomwear_[123]$/},
  // 三件挂物各自独立成链：包刚性地连在腰侧、布偶软而滞后、玻璃珠轻快小幅。
  {key:'bag',  tpl:'bag-fixed',   drive:'bagSwing',  segs:2,layer:/^topwear_4$/},
  {key:'plush',tpl:'plush-soft',  drive:'plushSwing',segs:2,layer:/^bottomwear_4$/},
  {key:'bead', tpl:'bead-light',  drive:'beadSwing', segs:2,layer:/^bottomwear_5$/},
];
/* ===== 手臂能力已停用（2026-12-05）=====
   下面这套三段关节 FK 是上一轮把 rigby3 能力转移到 2.5D 的产物，实测在
   当前 PSD 上会产生重影（原画手臂是单块贴片，旋转后边缘被拉出第二层轮廓）。
   用户决定放弃手臂/手部动作，集中打磨表情与其他动作。
   代码保留但**入口已断开**：computeArmFK 不再被 render() 调用，armFK 恒为 null，
   deform 里的 armSeg 分支永不命中 → 顶点零变换、静置帧严格不变。
   重新启用的方法见 anime25d/handshapes/ARM_HAND_INTEGRATION.md。 */
const ARM_PIVOTS={L:[[615,455],[560,635],[510,950]],R:[[869,455],[910,665],[955,990]]};
const ARM_LIMIT=[110,170,60].map(d=>d*Math.PI/180);  // 肩/肘/腕上限角；§24.6 cross110 实测不露缝
let armFK=null;
function computeArmFK(e){
  const out={};
  for(const side of ['L','R']){
    const raw=side==='L'?[e.shL,e.elL,e.wrL]:[e.shR,e.elR,e.wrR];
    const piv=ARM_PIVOTS[side].map(p=>[p[0],p[1]]);
    const rot=raw.map((v,i)=>clamp(v||0,-1,1)*ARM_LIMIT[i]);
    for(let s=0;s<3;s++){
      const a=rot[s];if(!a)continue;
      const c=Math.cos(a),si=Math.sin(a),o=piv[s];
      for(let t=s+1;t<3;t++){
        const rx=piv[t][0]-o[0],ry=piv[t][1]-o[1];
        piv[t][0]=o[0]+rx*c-ry*si;piv[t][1]=o[1]+rx*si+ry*c;
      }
    }
    out[side]={piv:piv,rot:rot};
  }
  return out;
}
function initPartPendulums(){
  partPendulums={};
  for(const c of PART_CHAINS){
    partPendulums[c.key]={chain:c,seg:[]};
    for(let i=0;i<c.segs;i++)partPendulums[c.key].seg.push({x:0,v:0,dx:0});
  }
}
/* 部件链驱动量：专用 swing 参数 + 身体/头部的自动惯性分量。
   诊断静止帧 body=angleX=armY=0 → 返回 0 → 静态基准不变。 */
// 身体运动速度（由 updateSprings 每帧刷新）：挂件的惯性由速度而非位置驱动，
// 这样恒定姿态不产生位移，静止基准不变；只有身体真的在动时挂件才滞后摆。
let partPrevBody=0,partPrevAngleX=0,partVelBody=0,partVelAngleX=0;
function chainDrive(c,e){
  const auto=c.key==='skirt'  ? e.body*0.55                                  // 厚重裙摆：跟身体位置
    : c.key==='bag'   ? e.body*0.10                                  // 包：刚性挂在腰侧，几乎不晃
    : c.key==='plush' ? e.body*0.06+partVelBody*1.0                   // 布偶：软重，跟身体加速度
    : c.key==='bead'  ? e.angleX*0.18+e.body*0.05+partVelAngleX*0.5    // 玻璃珠：轻快，跟头部速度
    : 0;   // 2026-12-05：arm 链已移除，手臂摆动不再驱动任何部件
  // accSwing 保留为旧 DSL 的公共分量（三件一起动）；专用参数优先。
  return clamp((e[c.drive]||0)+(e.accSwing||0)*0.5+auto,-1.5,1.5);
}
function refreshPartVelocity(e,dt){
  if(dt>0&&isFinite(dt)){
    const vb=clamp(((e.body||0)-partPrevBody)/dt,-3,3);
    const va=clamp(((e.angleX||0)-partPrevAngleX)/dt,-3,3);
    partVelBody=partVelBody*0.55+vb*0.45;
    partVelAngleX=partVelAngleX*0.55+va*0.45;
  }else{partVelBody=0;partVelAngleX=0;}
  partPrevBody=e.body||0;partPrevAngleX=e.angleX||0;
}
function sampleChain(key,u){
  const P=partPendulums&&partPendulums[key];if(!P||!P.seg.length)return 0;
  const f=clamp(u,0,1)*(P.seg.length-1),i=Math.floor(f),j=Math.min(i+1,P.seg.length-1),t=f-i;
  return P.seg[i].dx*(1-t)+P.seg[j].dx*t;
}
/* 诊断：查询某层在画布坐标 (x,y) 的 alpha（取自 1/8 降采样掩膜）。
   用于探针判断"该点实际被哪一层覆盖"，避免按 bbox 误判。 */
function layerAlphaAt(L,x,y){
  const m=L.alphaMap;if(!m)return 255;
  const ax=Math.floor((x-L.x)/m.f),ay=Math.floor((y-L.y)/m.f);
  if(ax<0||ay<0||ax>=m.w||ay>=m.h)return 0;
  return m.d[ay*m.w+ax];
}
function sampleHairShell(x){
  if(!hairShell.length)return null;
  const n=hairShell.length;
  const f=clamp(x/Math.max(1,CW)*n-0.5,0,n-1);
  const i=clamp(Math.floor(f),0,n-1),j=clamp(Math.min(i+1,n-1),0,n-1),t=(i===j)?0:f-i;
  /* 防御：initHairShell 重建期间（applyRig / 切模型）或数组被清空时，
     hairShell[i] 可能为 undefined，原代码直接取 a[k].stiff 会抛
     "Cannot read properties of undefined (reading 'upper')" 并炸掉整帧。
     诊断接口 debugHairProbe 与正常渲染都会走到这里，必须容错。 */
  const a=hairShell[i]||hairShell[0],b=hairShell[j]||a;
  if(!a||!a.upper||!a.lower)return null;
  const mix=(k)=>{
    const A0=a[k],B0=(b&&b[k])||A0;
    if(!A0)return {stiff:0,soft:0};
    return {stiff:A0.stiff.dx*(1-t)+B0.stiff.dx*t,
            soft:A0.soft.dx*(1-t)+B0.soft.dx*t};
  };
  return {upper:mix('upper'),lower:mix('lower')};
}
/* 把各头发层的 strands 汇总成一张全局发束表。每束按层类型取物理模板，
   相位按束序错开（前发 a/b/c 三束彼此不同）。所有层共用这张表，补底层
   因 hairFollow 走同一采样 → 位移场连续，不会重影。 */
function initHairStrands(){
  hairStrands=[];
  const seen=new Set();
  const fw=Math.max(1,A.face.x1-A.face.x0),fcx=A.face.cx;
  for(const L of layers){
    if(!L.strands||!L.strands.length)continue;
    let kind=null;
    if(L.bn==='front hair')kind='frontHair';
    else if(L.bn==='back hair')kind='backHair';
    else if(L.bn==='side hair')kind='sideHair';
    else if(L.bn==='ahoge')kind='ahoge';
    if(!kind)continue;
    // 后发外缘发束 = 鬓发/侧长发：单独用轻飘模板，与厚后发和中庭分开。
    // 阈值 0.72×脸宽：脸心附近那缕是后发主体（背部主发），不是侧发。
    L.strands.forEach((s,i)=>{
      /* 类别判定：先按层定基调，再把后发外缘升格为侧发。
         注意不能写成二元判断，否则前发层会被误判成 backHair。 */
      let k2=kind;
      if(kind==='backHair'&&Math.abs(s.x-fcx)>fw*0.72)k2='sideHair';
      const key=k2+':'+Math.round(s.x)+':'+Math.round(s.rootY);
      if(seen.has(key))return;seen.add(key);
      const T=HAIR_STRAND_TPL[k2];
      /* 每束用自己的纵向轴：前发层底 657 vs 后发底 1052，若共用全局轴
         前发 u 上限只有 0.5 → 振幅只剩 40%，看起来"跟着上衣"。
         用自己的 (rootY..tipY) 后各层发梢都到达 u=1，振幅必须靠模板 amp 区分。 */
      hairStrands.push({kind:k2,x:s.x,rootY:s.rootY,tipY:s.tipY,idx:i,
        srcBn:L.bn,
        // 物理长度比：发束越长，摆幅越大、周期越长（A ∝ L）
        grow:clamp((s.tipY-s.rootY)/STRAND_REF_LEN,STRAND_GROW_MIN,1.5),
        /* 相位必须由**物理量**决定，不能按束序递增。
           原写法 phase=i*T.phaseStep（前发 i*0.85）让相邻束几乎反相：
           实测同一时刻 x=617 → +0.163、x=725 → +0.005、x=850 → −0.303，
           三束互相抵消，整片前发质心几乎不动——这正是"前发不明显"的机制。
           真实头发上贴着头皮的相邻发束受同一阵风驱动，必然近同相；
           差异来自各自固有周期（长度→k/d）随时间的自然演化，而不是硬相位差。
           故：相位只随长度轻微漂移（长束略滞后），再加极小束序抖动打破完全同步。 */
        phase:clamp((s.tipY-s.rootY)/STRAND_REF_LEN,0,1.5)*(T.phaseStep*0.55)
              +(k2==='backHair'?0.30:0)+(k2==='sideHair'?0.55:0)+i*0.06,
        stiff:{x:0,v:0,dx:0},soft:{x:0,v:0,dx:0}});
    });
  }
}
/* 按全局 (x,y) 采样逐束位移：x 用高斯权重归属发束，y 用**该束自己的**纵向轴
   做发梢渐变（前发短、后发长，不能用同一根轴，否则前发振幅被腰斩）。
   采样只看全局坐标 → 可见层与补底层在同一点必然得到相同值，不会重影。
   Phase 4e：加入**空间平滑**。相邻发束相位不同时，硬切换会在发丝上形成
   位移梯度突变，顶点被拉开 → 发丝撕裂成碎片（实测截图确认）。这里对
   权重做多束归一化后，再与 x 邻域均值混合，保证位移场沿 x 连续可导。 */
function sampleHairStrands(x,y){
  if(!hairStrands.length)return null;
  const raw=dxAt(x,y);
  if(raw===null)return null;
  /* 三点邻域平均：位移场在 ±0.6σ 范围内必须连续。这样既保留束间差异，
     又不会在束边界撕裂。半径必须小于最窄位移场（短束 σ 可低至 6px），
     原来固定 10px 会把短束的窄场直接抹平 → 短束又变成"不动"。 */
  const sp=4;
  let sum=raw,n=1;
  for(const off of [-sp,sp]){
    const v=dxAt(x+off,y);
    if(v!==null){sum+=v;n++;}
  }
  return sum/n;
}
function dxAt(x,y){
  let wsum=0,dx=0;
  for(const h of hairStrands){
    /* σ 下限原为 16px，但短束（如 frontHair#1 len=175 → 真实 σ=3.9）被抬到 16 后，
       位移场宽度是束宽的 4 倍，单束信息被摊平，短束看起来"几乎不动"。
       改为按束长自适应、下限收到 6px：短束仍是窄场、长束仍是宽场，
       既符合"每束各管一段发丝"的物理直觉，也避免跨束覆盖。 */
    const sigma=Math.max(6,(h.tipY-h.rootY)*0.055);
    const wx=Math.exp(-Math.pow((x-h.x)/sigma,2));
    if(wx<0.004)continue;
    const u=clamp((y-h.rootY)/Math.max(1,h.tipY-h.rootY),0,1);
    const w=wx*(0.30+0.70*u);
    wsum+=w;dx+=w*(h.stiff.dx*(1-u*0.5)+h.soft.dx*(u*0.5));
  }
  return wsum>1e-6?dx/wsum:null;
}
function applyAnchors(){
  if(!baseAnchors)return;
  const a=JSON.parse(JSON.stringify(baseAnchors)),o=anchorOffsets,off=k=>o[k]||{};
  a.face.cx+=off('face').dx||0;a.face.cy+=off('face').dy||0;
  for(const s of ['L','R']){const e=a['eye'+s];if(!e)continue;e.icx+=off('eye'+s).dx||0;e.icy+=off('eye'+s).dy||0;e.closeY+=off('eye'+s+'Close').dy||0;}
  const m=off('mouth');for(const k of ['cx','x0','x1'])a.mouth[k]+=m.dx||0;for(const k of ['cy','y0','y1'])a.mouth[k]+=m.dy||0;
  a.neckPivot.cx+=off('neck').dx||0;a.neckPivot.cy+=off('neck').dy||0;
  A=a;FS=A.faceScale;NP=A.neckPivot;BP=A.bodyPivot;FC={x:A.face.cx,y:A.face.cy};
  const ch=off('chest'),fh=A.face.y1-A.face.y0;
  CHEST={cx:NP.cx+(ch.dx||0),cy:A.neckBottom+fh*0.60+(ch.dy||0),rx:Math.max(1,(A.face.x1-A.face.x0)*0.60),ry:Math.max(1,fh*0.45)};
  for(const L of layers){buildBangWeights(L);buildEllipsoidDepth(L);}
  hairRootY=A.face.y0;
  hairTipY=A.face.y1+1;
  for(const L of layers)if(L.hairFollow)hairTipY=Math.max(hairTipY,L.y+L.h);
  const n=Object.keys(anchorOffsets).length;
  $('anchorSummary').textContent=n?n+'か所を手動で調整中':'すべて自動検出の位置です';
  renderOverlay();invalidate();
}
function applyRig(rig){
  if(contextLost)throw new Error('描画の復旧を待ってから読み込んでください');
  loadTuning(rig);
  const prepared=prepareLayers(rig);
  layers.forEach(renderer.dispose);layers=prepared;currentRig=rig;
  CW=rig.canvas.w;CH=rig.canvas.h;
  initHairShell();
  initPartPendulums();
  baseAnchors=JSON.parse(JSON.stringify(rig.anchors));anchorOffsets={};
  applyAnchors();          // 先建 A（面/眼/口锚点），initHairStrands 依赖 A.face 判侧发
  initHairStrands();       // 必须在 applyAnchors 之后：需要 A.face 宽度与中心
  Object.assign(bounce,{x:0,v:0,dy:0});lastFrame=null;blinkT=-1;blinkVariant=1;irisBounceT=-1;
  hasEyeClose2=layers.some(L=>L.bn==='eye_close2');maskFailed=false;
  cv.width=CW;cv.height=CH;
  $('overlay').setAttribute('viewBox','0 0 '+CW+' '+CH);
  resetView();fit();
  expandedLayers.clear();renderLayerList();renderDiagnostics(rig);
  $('drop').classList.add('hidden');
  document.querySelectorAll('[data-model-action]').forEach(b=>b.disabled=false);
  updateRecordAvailability();
  invalidate();
}

// ---------- PSD loading ----------
const dropEl=$('drop'),dropStatus=$('dropStatus');
let loadTicket=0,loaderWorker=null,loadController=null,cancelWorker=null;
function setLoading(on){$('btnCancelLoad').hidden=!on;$('loadProgress').hidden=!on;}
function cancelLoad(){
  loadTicket++;loadController?.abort();loadController=null;
  loaderWorker?.terminate();loaderWorker=null;
  cancelWorker?.(new DOMException('中止','AbortError'));cancelWorker=null;
  setLoading(false);
  dropEl.classList.toggle('hidden',!!layers.length);dropStatus.textContent='';
}
function loadProgress(message){dropStatus.textContent=message;status(message);}
async function parseModel(buffer,generic,ticket){
  if(location.protocol!=='file:'&&typeof Worker!=='undefined'){
    return new Promise((resolve,reject)=>{
      cancelWorker=reject;loaderWorker=new Worker('lib/psd-worker.js');
      loaderWorker.onmessage=ev=>{
        if(ticket!==loadTicket)return;
        if(ev.data.progress){loadProgress(ev.data.progress);return;}
        loaderWorker.terminate();loaderWorker=null;cancelWorker=null;
        if(ev.data.error)reject(new Error(ev.data.error));else resolve(ev.data);
      };
      loaderWorker.onerror=ev=>{ev.preventDefault?.();loaderWorker?.terminate();loaderWorker=null;cancelWorker=null;reject(new Error('PSD解析を開始できません（メモリ不足の可能性があります）。localhostで開き直すか、PSDを縮小してください'));};
      loaderWorker.postMessage({buffer,generic},[buffer]);
    });
  }
  // Direct file opening cannot reliably start a worker. Keep that workflow usable.
  await new Promise(r=>setTimeout(r,20));
  if(ticket!==loadTicket)throw new DOMException('中止','AbortError');
  const id=RT.fingerprint(buffer);
  const options={useImageData:true,skipThumbnail:true,skipCompositeImageData:true};
  Rigger.validatePsd(agPsd.readPsd(new Uint8Array(buffer),{...options,skipLayerImageData:true}), true);
  const psd=agPsd.readPsd(new Uint8Array(buffer),{...options,skipCompositeImageData:false}),pre=Rigger.cleanPsdLayers(psd);
  return {psd,pre,rig:Rigger.buildRig(psd,{generic}),id};
}
/** source(signal) resolves to an ArrayBuffer or {buffer, name}. */
async function loadModel(source,name,opts={}){
  cancelLoad();const ticket=loadTicket;
  loadController=new AbortController();const signal=loadController.signal;
  setLoading(true);
  dropEl.classList.remove('hidden');loadProgress(name+' を読み込み中…');
  try{
    if(!window.agPsd)throw new Error('lib/ag-psd.min.js が未読込です。ZIPを展開してから開く / lib フォルダを index.html と同じ階層に配置してください');
    if(!window.Rigger)throw new Error('lib/rigger.js が未読込です。lib フォルダの配置を確認してください');
    const got=await source(signal);
    let buf=got,displayName=name;
    if(got&&!(got instanceof ArrayBuffer)&&got.buffer instanceof ArrayBuffer){buf=got.buffer;displayName=got.name||name;}
    RT.validateHeader(buf);
    await customGenericReady;
    if(ticket!==loadTicket)return;
    let relayCopy=null;
    if(!OBS_MODE&&opts.relay!==false&&sync.mayRelay)relayCopy=buf.slice(0);   // kept so OBS can be (re)synced later
    if(ticket!==loadTicket)return;
    const parsed=await parseModel(buf,genericOpts().generic,ticket);
    if(ticket!==loadTicket)return;
    setAnchorMode(false);
    applyRig(parsed.rig);
    modelId=parsed.id||'';modelName=displayName;lastPsd=parsed.psd;lastPre=parsed.pre;
    $('modelName').textContent=displayName;$('modelName').title=displayName;
    document.title=(OBS_MODE?'OBS · ':'')+displayName+' — Anime2.5DRig';
    resetParams();restoreSettings(true);
    history.reset(historySnapshot());savedSettings=comparableSettings();updateHistoryButtons();updateDirty();
    if(parsed.pre.noisy>0)$('rigInfo').textContent+='\nノイズ除去: '+parsed.pre.noisy+'/'+parsed.pre.layers+'レイヤー';
    dropStatus.textContent='';
    status(displayName+' を読み込みました');
    if(relayCopy)sync.publishModel(relayCopy,displayName,modelId);
    syncState(true);
    if(OBS_MODE)afterObsModel();
  }catch(err){
    if(ticket!==loadTicket||err.name==='AbortError')return;
    dropStatus.textContent='エラー: '+err.message;status(dropStatus.textContent,true);
    dropEl.classList.toggle('hidden',!!layers.length);
  }finally{
    if(ticket===loadTicket){setLoading(false);loadController=null;}
  }
}
$('btnCancelLoad').addEventListener('click',()=>{cancelLoad();status('読み込みを中止しました');});
let customGeneric=null;
async function loadCustomGeneric(){
  if(typeof fetch==='undefined'||!window.agPsd||!window.Rigger||location.protocol==='file:')return;
  async function grab(url){
    try{
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);
      let buffer;
      try{const r=await fetch(url,{signal:controller.signal});if(!r.ok)return null;buffer=await r.arrayBuffer();}finally{clearTimeout(timer);}
      RT.validateHeader(buffer);
      const psd=window.agPsd.readPsd(new Uint8Array(buffer),{useImageData:true,skipThumbnail:true,skipCompositeImageData:true});
      return window.Rigger.flattenPsdToImg(psd);
    }catch(err){return null;}
  }
  const [eye,mouth]=await Promise.all([grab('eye_close.psd'),grab('mouth_close.psd')]);
  const g={};
  if(eye){const s=window.Rigger.splitImgLR(eye);if(s){g.eyeL=s.l;g.eyeR=s.r;}}
  if(mouth)g.mouth=mouth;
  if(g.eyeL||g.mouth)customGeneric=g;
}
const customGenericReady=loadCustomGeneric();
function genericOpts(){
  const GP=window.GenericParts;
  const base=GP?{eyeL:GP.get('eyeL'),eyeR:GP.get('eyeR'),mouth:GP.get('mouth')}:{};
  const g=Object.assign({},base,customGeneric||{});
  return (g.eyeL||g.mouth)?{generic:g}:{};
}
$('btnFile').addEventListener('click',()=>$('fileInput').click());
$('btnOpen').addEventListener('click',()=>$('fileInput').click());
function loadFile(f){
  return loadModel(async()=>{
    if(!/\.psd$/i.test(f.name))throw new Error('拡張子が .psd のファイルを選んでください');
    if(f.size>RT.MAX_FILE_BYTES)throw new Error('PSDは128MB以下にしてください');
    return f.arrayBuffer();
  },f.name);
}
function openFile(f){if(/\.json$/i.test(f.name))importSettingsFile(f);else loadFile(f);}
$('fileInput').addEventListener('change',ev=>{const f=ev.target.files[0];ev.target.value='';if(f)openFile(f);});
function fetchSource(path){
  return async signal=>{
    const r=await fetch(path,{signal});
    if(!r.ok)throw new Error(path+' が見つかりません（HTTP '+r.status+'）');
    if(Number(r.headers.get('Content-Length'))>RT.MAX_FILE_BYTES)throw new Error('PSDは128MB以下にしてください');
    return r.arrayBuffer();
  };
}
const SAMPLE_FILES={A:'sample2.psd',B:'sample.psd'};
function loadSample(key='B'){const filename=SAMPLE_FILES[key];if(filename)return loadModel(fetchSource(filename),filename);}
document.querySelectorAll('[data-sample]').forEach(button=>button.addEventListener('click',()=>loadSample(button.dataset.sample)));
(function(){const miss=[];
  if(!window.agPsd)miss.push('ag-psd.min.js');if(!window.Rigger)miss.push('rigger.js');if(!window.GenericParts)miss.push('genericparts.js');
  if(miss.length)dropStatus.textContent='⚠ lib/'+miss.join(', lib/')+' が読み込めていません（ZIP展開・libフォルダの配置を確認）';
})();
// Drag & drop: PSD opens a model, JSON imports settings.
let dragDepth=0;
const hasFiles=e=>!!e.dataTransfer&&[...e.dataTransfer.types].includes('Files');
window.addEventListener('dragenter',e=>{if(!hasFiles(e)||OBS_MODE)return;e.preventDefault();dragDepth++;$('stage').classList.add('dragover');});
window.addEventListener('dragover',e=>{if(!hasFiles(e))return;e.preventDefault();e.dataTransfer.dropEffect='copy';});
window.addEventListener('dragleave',e=>{if(!hasFiles(e))return;dragDepth=Math.max(0,dragDepth-1);if(!dragDepth)$('stage').classList.remove('dragover');});
window.addEventListener('drop',e=>{
  e.preventDefault();dragDepth=0;$('stage').classList.remove('dragover');
  const f=hasFiles(e)&&e.dataTransfer.files[0];if(f&&!OBS_MODE)openFile(f);
});

// ---------- parameters ----------
const P={angleX:0,angleY:0,angleZ:0,eyeOpenL:1,eyeOpenR:1,eyeX:0,eyeY:0,brow:0,
  mouthOpen:0,mouthForm:0,mouthCY:0,body:0,physAmp:2,soft:2,
  browAngL:0,browAngR:0,browAngSym:0,bangL:0,bangC:0,bangR:0,
  /* 2026-12-05 手臂/手部动作停用：以下字段保留为 0 常量（避免旧 DSL / 存档 /
     探针引用 undefined），但不再被 deform 或 chainDrive 消费，对渲染零影响。
     skirtSwing / accSwing 是裙摆与挂件的驱动，**仍在用**，不要删。 */
  armY:0,armPos:0,armYL:0,armYR:0,armLSwing:0,armRSwing:0,skirtSwing:0,accSwing:0,
  /* 2026-12-05 三段手臂关节角（归一化 -1..1，1=安全上限角；rest=0 严格不变）。 */
  shL:0,elL:0,wrL:0,shR:0,elR:0,wrR:0,
  bagSwing:0,plushSwing:0,beadSwing:0,
  bust:2.5,bustY:1,irisScale:1,mouthEase:0.72,eyeEase:0.3,
  fhAmp:2,fhSoft:0.4,eyeCY:0,eyeCAng:0,mouthCAng:0,eyeScaleL:1,eyeScaleR:1,mouthScale:1,accAmp:1,
  /* 环境风增益（0=关，1=默认，2=强）。原发束驱动引用了未声明的 `wind`
     标识符，恒为 undefined → 风从未生效；此参数是风的唯一正式来源。 */
  wind:1};
const DEFAULTS=Object.assign({},P);
const T=Object.assign({},P);
const cur=Object.assign({},P);

/* ---- ORB 精调层：成熟 rig 的 depthTuning / physicsTemplates / dynamicsTuning 数据化 ----
   默认值 = B 线当前已验收行为；载入模型时可用 rig.tuning 分角色覆盖。
   这一层只改局部形变/弹簧系数，视差位移公式（L.depth 项）与 L.depth 值本身不动。 */
const TUNE_DEFAULT={
  depthTuning:{ chinShrink:0.16, eyeVerticalOvershoot:0.35, neckDampen:0.45,
    ellipsoid:1, ellipsoidGain:0.55, ellipsoidLayerSpread:0.02, layerDepthSort:0,
    // 长发下段贴身跟随：发根保留头部视差，发梢过渡到身体视差，
    // 避免头发与肩/躯干/手之间因为头身位移差而露背景。0=发梢完全跟身体。
    hairTipHeadWeight:0.05, hairArmCouple:0.35 },
  physicsTemplates:{
    // 弹簧刚度/阻尼/增益：默认值复刻原硬编码 (70,9,2.2 / 16,1.3,3.0 / 140,4.2,3.0)
    hair:{ stiffK:70, stiffD:9, softK:16, softD:1.3, stiffGain:2.2, softGain:3.0 },
    sway:{ stiffK:70, stiffD:9, softK:16, softD:1.3, stiffGain:2.2, softGain:3.0 },
    bust:{ stiffK:140, stiffD:4.2, gain:3.0 }
  },
  dynamicsTuning:{
    // 发梢逐顶点权重：front 用更陡的 tip 指数让发尾蓬松，back 保留厚重感
    frontHair:{ tipScale:1.6, tipPow:1.8 },
    backHair:{ tipScale:1.0, tipPow:2.1 },
    accessory:{ tipScale:1.0, tipPow:1.2 }
  }
};
let TUNE=JSON.parse(JSON.stringify(TUNE_DEFAULT));
/* Phase 3/4 部件物理模板：默认值对应 rig.json 6 套成熟模板的刚度/阻尼量级，
   stiffness/drag 为 0~2 的相对系数（1=基准弹簧 70/9），gravityY 为下垂强度，
   wind 为环境摆动增益，inertia 为摆锤链的反应延时（越大越滞后）。 */
const PART_PHYS_DEFAULT={
  'hair-soft':      {stiffness:0.28,drag:0.72,gravityY:0.42,wind:0.18,inertia:0.66},
  'hair-short':     {stiffness:0.56,drag:0.62,gravityY:0.25,wind:0.08,inertia:0.52},
  'cloth-heavy':    {stiffness:0.48,drag:0.80,gravityY:0.68,wind:0.05,inertia:0.70},
  'cloth-light':    {stiffness:0.22,drag:0.67,gravityY:0.50,wind:0.28,inertia:0.58},
  'accessory-spring':{stiffness:0.38,drag:0.58,gravityY:0.16,wind:0.16,inertia:0.56},
  'arm-follow':     {stiffness:0.64,drag:0.70,gravityY:0.18,wind:0,inertia:0.45},
  // 三件挂物的真实运动差异：包是刚性挂点（几乎不晃）、布偶软重滞后大、
  // 玻璃珠轻而快但幅度小。三套独立模板避免与裙摆 cloth-heavy 同相位。
  'bag-fixed':      {stiffness:0.88,drag:0.86,gravityY:0.06,wind:0,inertia:0.16},
  'plush-soft':     {stiffness:0.30,drag:0.76,gravityY:0.58,wind:0.10,inertia:0.74},
  'bead-light':     {stiffness:0.66,drag:0.50,gravityY:0.14,wind:0.22,inertia:0.32},
};
// P0-B 肩部接触带局部形变系数：
// SHOULDER.rise/pulse/bust 为 1 时启用；= 0（b1 实验）则关闭 topwear 的
// 肩部呼吸上升/宽度脉动/胸量抖动三项，单独看缝是否闭合。
// SHOULDER.mirror 为 0.6 时，肩颈带（hairY0..hairY1）的头发按 hairW 收到
// topwear 的局部位移，接口速度连续 → 封缝。
const SHOULDER={rise:1,pulse:1,bust:1,mirror:0.6};
function loadTuning(rig){
  TUNE=JSON.parse(JSON.stringify(TUNE_DEFAULT));
  // 兼容两处数据来源：① 旧 rig.tuning（分角色覆盖）；② rig.json 顶层的
  // depthTuning / physicsTemplates / dynamicsTuning（成熟 rig 的实际存放位置）。
  const src=rig&&rig.tuning&&typeof rig.tuning==='object'?rig.tuning:rig;
  if(!src||typeof src!=='object')return;
  /* 白名单：只接不会改变静止基准的参数。chinShrink / eyeVerticalOvershoot
     乘在 |angleX|/eyeY 上，顶层 rig 的值(0.24/0.5)会改变转头/视线时的画面，
     与当前已验收行为(0.16/0.35)冲突，故不接；需接时须单独整体验收。 */
  const SAFE_KEYS={depthTuning:['neckDampen','ellipsoid','ellipsoidGain','ellipsoidLayerSpread',
    'layerDepthSort','hairTipHeadWeight','hairArmCouple','faceNeckBlend','frontHairNeckBlend',
    'backHairNeckBlend','frontHairCloneNeckBlend','backHairCloneNeckBlend'],
    dynamicsTuning:[]};
  for(const g of ['depthTuning','dynamicsTuning'])
    if(src[g]&&typeof src[g]==='object'&&!Array.isArray(src[g]))
      for(const k of (SAFE_KEYS[g]||[]))if(k in TUNE[g]&&isFinite(src[g][k]))TUNE[g][k]=src[g][k];
  /* Phase 4：rig.json 的 physicsTemplates 是 6 项数组（模板库），不是 TUNE 的
     同名对象。按 id 映射成部件摆锤系数，供手臂/裙摆/配饰独立物理使用。
     只取数值参数，不改层归属；静止参数=0 时全部位移为 0，基准不变。 */
  const TPL=PART_PHYS_DEFAULT;
  if(rig&&Array.isArray(rig.physicsTemplates))for(const t of rig.physicsTemplates){
    const id=t&&t.id;if(!id||!(id in TPL))continue;
    const p=TPL[id];
    if(isFinite(t.stiffness))p.stiffness=clamp(t.stiffness,0.01,2);
    if(isFinite(t.drag))p.drag=clamp(t.drag,0.01,2);
    if(isFinite(t.wind))p.wind=clamp(t.wind,0,2);
    if(t.gravity&&isFinite(t.gravity.y))p.gravityY=clamp(t.gravity.y,0,2);
  }
  // dynamicsTuning 的惯性系数（0~1）：映射到各部件摆锤的阻尼缩放。
  const dyn=rig&&rig.dynamicsTuning;
  if(dyn&&typeof dyn==='object'){
    if(isFinite(dyn.frontHairInertia))TUNE.dynamicsTuning.frontHair.tipScale=0.6+dyn.frontHairInertia;
    if(isFinite(dyn.backHairInertia))TUNE.dynamicsTuning.backHair.tipScale=0.6+dyn.backHairInertia;
    if(isFinite(dyn.accessoryInertia))TPL['accessory-spring'].inertia=dyn.accessoryInertia;
  }
}
const auto={idle:true,blink:true,rand:true,talk:!OBS_MODE,mouse:false,mic:false,phys:true,cam:false};
const autoDefaults={...auto};
if(OBS_MODE)$('tgTalk').classList.remove('on');

const sliders={pAngleX:'angleX',pAngleY:'angleY',pAngleZ:'angleZ',pEyeL:'eyeOpenL',pEyeR:'eyeOpenR',
  pEyeX:'eyeX',pEyeY:'eyeY',pBrow:'brow',pMouthOpen:'mouthOpen',pMouthForm:'mouthForm',
  pBody:'body',pPhysAmp:'physAmp',pSoft:'soft',pMouthCY:'mouthCY',
  pBrowAngL:'browAngL',pBrowAngR:'browAngR',pBrowAngSym:'browAngSym',
  pBangL:'bangL',pBangC:'bangC',pBangR:'bangR',pArmY:'armY',pArmPos:'armPos',
  pBust:'bust',pBustY:'bustY',pIrisScale:'irisScale',pMouthEase:'mouthEase',pEyeEase:'eyeEase',
  pFhAmp:'fhAmp',pFhSoft:'fhSoft',pEyeCY:'eyeCY',pEyeCAng:'eyeCAng',pMouthCAng:'mouthCAng',
  pEyeScaleL:'eyeScaleL',pEyeScaleR:'eyeScaleR',pMouthScale:'mouthScale',pAccAmp:'accAmp'};
const sliderOf={};
const parameterRanges={};
// Attach a number box to every range row. onValue(value, final) is called on edits.
function bindRange(el,onValue){
  const v=el.parentNode.querySelector('.val'),label=el.parentNode.querySelector('label');label.htmlFor=el.id;
  const number=document.createElement('input');number.type='number';number.className='val';number.min=el.min;number.max=el.max;number.step=el.step;number.value=el.value;
  number.setAttribute('aria-label',label.textContent+'の数値');v.replaceWith(number);
  const range=[Number(el.min),Number(el.max)];
  el.addEventListener('input',()=>{number.value=el.value;onValue(Number(el.value),false);});
  el.addEventListener('change',()=>onValue(Number(el.value),true));
  number.addEventListener('input',()=>{if(number.value!==''&&Number.isFinite(number.valueAsNumber)){el.value=RT.clamp(number.valueAsNumber,...range);onValue(Number(el.value),false);}});
  number.addEventListener('change',()=>{if(number.value!==''&&Number.isFinite(number.valueAsNumber))el.value=RT.clamp(number.valueAsNumber,...range);number.value=el.value;onValue(Number(el.value),true);});
  return {number,range,set(value){el.value=RT.clamp(value,...range);number.value=el.value;return Number(el.value);}};
}
for(const id in sliders){
  const el=$(id),key=sliders[id];
  const b=bindRange(el,(value,final)=>{
    T[key]=value;if(paused&&lastFrame)lastFrame[key]=value;
    if(activePreset){activePreset=null;highlightPresets();}
    invalidate();if(key==='bustY')renderOverlay();
    if(final)commitHistory();else syncState();
  });
  sliderOf[key]=b;parameterRanges[key]=b.range;
  el.addEventListener('dblclick',()=>{T[key]=b.set(DEFAULTS[key]);if(paused&&lastFrame)lastFrame[key]=T[key];invalidate();commitHistory();});
  el.title='ダブルクリックで初期値に戻す';T[key]=Number(el.value);
}
// 左右腕はエディタにスライダーが無いため内部パラメータとして範囲を登録する。
parameterRanges.armYL=[-1,1];parameterRanges.armYR=[-1,1];
// Phase 3/4 部件独立位移参数（无 UI 滑块，供 DSL/诊断注入）
parameterRanges.armLSwing=[-1,1];parameterRanges.armRSwing=[-1,1];
/* 三段手臂关节角范围（与 runtime tracking 白名单一致）。 */
parameterRanges.shL=[-1,1];parameterRanges.elL=[-1,1];parameterRanges.wrL=[-1,1];
parameterRanges.shR=[-1,1];parameterRanges.elR=[-1,1];parameterRanges.wrR=[-1,1];
parameterRanges.skirtSwing=[-1,1];parameterRanges.accSwing=[-1,1];
parameterRanges.bagSwing=[-1,1];parameterRanges.plushSwing=[-1,1];parameterRanges.beadSwing=[-1,1];
/* 环境风增益：头发摆动唯一的风源（0=无风，1=默认，2=强风）。
   无 UI 滑块，由 DSL / 诊断注入；registerParams 与 clamp 都要能查到范围。 */
parameterRanges.wind=[0,2];
/* 2026-12-04 实测放开角度范围（debugPose 扫 40 层真实 PSD）：
   angleX/Z B=2 头颈错位 23.8/11.9px、补底连续；B=3.2 达 35.3px 逼近断层。
   取 ±2.2 留余量；body 整体位移取 ±2.4。仅影响 DSL/诊断注入通道；
   UI 滑块 min/max 仍 ±1，手动调节范围不变。 */
parameterRanges.angleX=[-2.2,2.2];parameterRanges.angleY=[-2.2,2.2];
parameterRanges.angleZ=[-2.2,2.2];parameterRanges.body=[-2.4,2.4];
function setSlider(key,val){
  const b=sliderOf[key];if(!b)return;
  T[key]=b.set(val);if(paused&&lastFrame)lastFrame[key]=T[key];invalidate();
}

const toggleIds={idle:'tgIdle',blink:'tgBlink',rand:'tgRand',talk:'tgTalk',cam:'tgCam',mouse:'tgMouse',mic:'tgMic',phys:'tgPhys'};
const toggleLabels={cam:'カメラ追従',mic:'マイク口パク'};
function syncToggle(key){const el=$(toggleIds[key]);el.classList.toggle('on',auto[key]);el.setAttribute('aria-pressed',String(auto[key]));}
function setAuto(key,value){
  const changed=auto[key]!==value;
  auto[key]=value;syncToggle(key);
  if(key==='mic'){if(value)startMic();else mic.stop();}
  if(key==='cam'){if(value)startCam();else stopCam();}
  if(key==='mic'||key==='cam')updateLiveTicker();
  if(key==='blink'&&!value){blinkT=-1;blinkVariant=1;irisBounceT=-1;}
  if(changed&&RT.AUTO_KEYS.includes(key)){updateDirty();syncState();}
}
Object.entries(toggleIds).forEach(([key,id])=>{syncToggle(key);$(id).addEventListener('click',()=>setAuto(key,!auto[key]));});

const PRESET_ORDER=['neutral','smile','usume','surprise','jito','winkL','winkR'];
const presets={
  neutral:{eyeOpenL:1,eyeOpenR:1,brow:0,mouthOpen:0,mouthForm:0,irisScale:1},
  smile:{eyeOpenL:0,eyeOpenR:0,brow:0.45,mouthOpen:0,mouthForm:0.9,irisScale:1},
  usume:{eyeOpenL:0.5,eyeOpenR:0.5,brow:0.35,mouthOpen:1,mouthForm:0.8,irisScale:1},
  surprise:{eyeOpenL:1,eyeOpenR:1,brow:1,mouthOpen:0.75,mouthForm:-0.1,irisScale:0.7},
  jito:{eyeOpenL:0.4,eyeOpenR:0.4,brow:-0.6,mouthOpen:0,mouthForm:-0.4,irisScale:1},
  winkL:{eyeOpenL:0,eyeOpenR:1,brow:0.2,mouthOpen:0.4,mouthForm:0.7,irisScale:1},
  winkR:{eyeOpenL:1,eyeOpenR:0,brow:0.2,mouthOpen:0.4,mouthForm:0.7,irisScale:1}};
let activePreset=null;
function highlightPresets(){document.querySelectorAll('[data-preset]').forEach(b=>{const on=b.dataset.preset===activePreset;b.classList.toggle('active',on);b.setAttribute('aria-pressed',String(on));});}
function togglePreset(name){
  if(!presets[name])return;
  if(activePreset===name){activePreset=null;for(const k in presets.neutral)setSlider(k,presets.neutral[k]);}
  else{for(const k in presets[name])setSlider(k,presets[name][k]);activePreset=name;}
  highlightPresets();commitHistory();syncState(true);
}
function clearPreset(){if(!activePreset)return;togglePreset(activePreset);}
document.querySelectorAll('[data-preset]').forEach(b=>b.addEventListener('click',()=>togglePreset(b.dataset.preset)));
function resetParams(){
  activePreset=null;highlightPresets();
  for(const key in sliderOf)setSlider(key,DEFAULTS[key]);
  Object.assign(cur,T);
}
$('btnReset').addEventListener('click',()=>{resetParams();commitHistory();$('utilStatus').textContent='全パラメータを初期値に戻しました';});
$('btnSavePsd').addEventListener('click',()=>{
  const st=$('utilStatus');
  if(!lastPsd){st.textContent='先にPSDを読み込んでください';return;}
  try{
    st.textContent='書き出し中…';
    const out=window.agPsd.writePsd(lastPsd,{generateThumbnail:false});
    const blob=new Blob([out],{type:'application/octet-stream'});
    download(blob,baseFileName()+'_clean.psd');
    st.textContent='軽量PSDを保存しました（'+(blob.size/1e6).toFixed(1)+'MB / ノイズ除去+トリム済み）';
  }catch(err){st.textContent='書き出しエラー: '+err.message;}
});
function setBackground(value){
  background=RT.BACKGROUNDS.includes(value)?value:'checker';
  const s=$('stage');s.classList.remove('checker','green','dark');s.classList.add(background);
  document.querySelectorAll('[data-bg]').forEach(b=>{b.classList.toggle('active',b.dataset.bg===background);b.setAttribute('aria-pressed',String(b.dataset.bg===background));});
}
document.querySelectorAll('[data-bg]').forEach(b=>b.addEventListener('click',()=>{setBackground(b.dataset.bg);commitHistory();}));
setBackground(background);

// ---------- settings, history, dirty state ----------
function settingsSnapshot(){
  return {format:RT.SETTINGS_FORMAT,version:RT.SETTINGS_VERSION,app:'Anime2.5DRig '+APP_VERSION,modelId,modelName,params:{...T},preset:activePreset,
    auto:Object.fromEntries(RT.AUTO_KEYS.map(k=>[k,auto[k]])),background,
    layers:layers.map(L=>({id:L.id,visible:L.visible,opacity:L.opacity,depth:L.depth})),anchors:JSON.parse(JSON.stringify(anchorOffsets))};
}
function comparableSettings(){const s=settingsSnapshot();delete s.modelName;delete s.app;return JSON.stringify(s);}
function defaultLayerOrder(){return layers.slice().sort((a,b)=>a.z-b.z).map(L=>L.id);}
function applySettings(value,opts={}){
  const data=RT.settings(value,modelId,parameterRanges,layers.map(L=>L.id),DEFAULTS,{anyModel:!!opts.anyModel,anchorLimit:Math.max(CW,CH)});
  activePreset=null;
  for(const [key,n] of Object.entries(data.params))setSlider(key,n);
  activePreset=data.preset;highlightPresets();
  Object.assign(cur,T);
  if(opts.auto!==false)for(const [key,n] of Object.entries(data.auto))setAuto(key,n);
  const byId=new Map(layers.map(L=>[L.id,L])),records=new Map(data.layers.map(r=>[r.id,r]));
  layers=RT.mergeLayerOrder(defaultLayerOrder(),data.layers.map(r=>r.id)).map(id=>{
    const L=byId.get(id),r=records.get(id);
    if(r){L.visible=r.visible;L.opacity=r.opacity;L.depth=r.depth;}
    else{L.visible=true;L.opacity=L.defaultOpacity;L.depth=L.defaultDepth;}
    return L;
  });
  anchorOffsets=data.anchors;applyAnchors();
  setBackground(data.background);renderLayerList();invalidate();
  return data;
}
function layerDiffNote(data){const n=data.missingLayers+data.unknownLayers;return n?'（レイヤー構成の違い '+n+' 件は初期値のまま）':'';}
function restoreSettings(quiet=false){
  try{
    if(quiet)for(const k of RT.AUTO_KEYS)setAuto(k,autoDefaults[k]);
    const saved=storageGet('anime25d.settings.'+modelId);
    if(!saved){if(!quiet)status('このモデルの保存済み調整はありません');return false;}
    const data=applySettings(JSON.parse(saved));
    $('utilStatus').textContent='保存した調整を復元しました'+layerDiffNote(data);
    if(!quiet){commitHistory();savedSettings=comparableSettings();updateDirty();syncState(true);}
    return true;
  }catch(err){$('utilStatus').textContent='調整を復元できません: '+err.message;return false;}
}
function saveSettings(){
  if(!layers.length)return;
  try{storageSet('anime25d.settings.'+modelId,JSON.stringify(settingsSnapshot()));savedSettings=comparableSettings();updateDirty();status('このモデルの調整をブラウザに保存しました');}
  catch(err){status('ブラウザに保存できません。設定JSONを書き出してください',true);}
}
$('btnSaveSettings').addEventListener('click',saveSettings);
$('btnRestoreSettings').addEventListener('click',()=>restoreSettings());
$('btnExportSettings').addEventListener('click',()=>{download(new Blob([JSON.stringify(settingsSnapshot(),null,2)],{type:'application/json'}),baseFileName()+'.rig.json');status('設定JSONを書き出しました');});
$('btnImportSettings').addEventListener('click',()=>$('settingsInput').click());
async function importSettingsFile(f){
  const id=modelId;
  try{
    if(!layers.length)throw new Error('先にPSDを読み込んでください');
    if(f.size>1024*1024)throw new Error('設定JSONは1MB以下にしてください');
    const value=JSON.parse(await f.text());
    if(id!==modelId)throw new Error('モデルが切り替わりました。設定を選び直してください');
    const data=applySettings(value);commitHistory();syncState(true);
    status('設定を読み込みました'+layerDiffNote(data)+'。「調整を保存」で記憶できます');
  }catch(err){status('設定を読み込めません: '+err.message,true);}
}
$('settingsInput').addEventListener('change',ev=>{const f=ev.target.files[0];ev.target.value='';if(f)importSettingsFile(f);});

const history=RT.createHistory(150);
let savedSettings='',unsaved=false;
function historySnapshot(){
  const p={};for(const k in T)p[k]=round2(T[k]);
  return JSON.stringify({p,preset:activePreset,bg:background,a:anchorOffsets,l:layers.map(L=>[L.id,L.visible,round2(L.opacity),round2(L.depth)])});
}
function commitHistory(){
  if(!layers.length)return;
  history.push(historySnapshot());updateHistoryButtons();updateDirty();syncState();
}
function restoreHistory(snap,label){
  if(!snap)return;
  const s=JSON.parse(snap);
  for(const k in s.p)setSlider(k,s.p[k]);
  activePreset=s.preset;highlightPresets();
  setBackground(s.bg);
  anchorOffsets=s.a||{};applyAnchors();
  const byId=new Map(layers.map(L=>[L.id,L]));
  layers=s.l.map(([id,visible,opacity,depth])=>Object.assign(byId.get(id),{visible,opacity,depth}));
  renderLayerList();invalidate();updateHistoryButtons();updateDirty();syncState(true);
  status(label);
}
function undo(){if(history.canUndo)restoreHistory(history.undo(),'元に戻しました');}
function redo(){if(history.canRedo)restoreHistory(history.redo(),'やり直しました');}
function updateHistoryButtons(){$('btnUndo').disabled=!history.canUndo;$('btnRedo').disabled=!history.canRedo;}
$('btnUndo').addEventListener('click',undo);$('btnRedo').addEventListener('click',redo);
function updateDirty(){
  unsaved=!!layers.length&&!OBS_MODE&&comparableSettings()!==savedSettings;
  const b=$('btnSaveSettings');b.textContent=unsaved?'調整を保存 ●':'調整を保存';
  b.title=unsaved?'未保存の変更があります（Ctrl+S）':'このブラウザに保存（Ctrl+S）';
}
window.addEventListener('beforeunload',e=>{if(unsaved){e.preventDefault();e.returnValue='';}});

function togglePause(){
  paused=!paused;const b=$('btnPause');b.textContent=paused?'再生':'一時停止';b.setAttribute('aria-pressed',String(paused));
  invalidate();status(paused?'一時停止中 — 数値を調整して静止画を保存できます':'再生中');
}
$('btnPause').addEventListener('click',togglePause);
$('btnResetLayers').addEventListener('click',()=>{
  layers.sort((a,b)=>a.z-b.z);for(const L of layers){L.visible=true;L.depth=L.defaultDepth;L.opacity=L.defaultOpacity;}
  renderLayerList();invalidate();commitHistory();status('レイヤー設定を初期化しました');
});

// ---------- export: PNG / video ----------
const recorder=window.RigRecorder?window.RigRecorder.create(cv):null;
function exportBackground(){return (capturePending||(recorder&&recorder.active))?EXPORT_BG[prefs.exportBg]||EXPORT_BG.transparent:EXPORT_BG.transparent;}
function capturePng(){if(layers.length){capturePending=true;invalidate();}}
$('btnPng').addEventListener('click',capturePng);$('btnPng2').addEventListener('click',capturePng);
function updateRecordAvailability(){
  const formats=window.RigRecorder?window.RigRecorder.formats():[];
  const ok=formats.length&&typeof cv.captureStream==='function';
  for(const id of ['btnRecord','btnRecord2'])if(!ok)$(id).disabled=true;
  if(!ok)$('recordStatus').textContent='このブラウザは動画書き出しに対応していません（Chrome / Edge / Firefox を使用してください）';
}
function setRecordingUi(on){
  $('btnRecord').textContent=on?'録画を停止':'録画';$('btnRecord2').textContent=on?'録画を停止して保存':'録画を開始';
  $('btnRecord').classList.toggle('recording',on);$('btnRecord2').classList.toggle('recording',on);$('recBadge').hidden=!on;
}
async function toggleRecording(){
  if(!recorder||!layers.length)return;
  if(recorder.active){recorder.stop();return;}
  const fmt=prefs.recFormat;
  setRecordingUi(true);invalidate();
  try{
    const res=await recorder.start({seconds:prefs.recSeconds,fps:prefs.recFps,format:fmt,
      onProgress:(t,total)=>{$('recBadge').textContent='● REC '+t.toFixed(1)+' / '+total+'s';}});
    download(res.blob,baseFileName()+'.'+res.format.ext);
    const note=prefs.exportBg==='transparent'&&!res.format.alpha?'（この形式は透過を保持しません）':'';
    status('動画を書き出しました（'+CW+' × '+CH+'px・'+res.seconds.toFixed(1)+'秒・'+(res.blob.size/1e6).toFixed(1)+'MB）'+note);
  }catch(err){
    if(err.name==='AbortError')status('録画を中止しました');else status('録画できません: '+err.message,true);
  }finally{setRecordingUi(false);invalidate();}
}
$('btnRecord').addEventListener('click',toggleRecording);$('btnRecord2').addEventListener('click',toggleRecording);

// ---------- dialogs (README / shortcuts) ----------
function mdToHtml(md){
  const esc=s=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  const inline=s=>esc(s)
    .replace(/\*\*(.+?)\*\*/g,'<b>$1</b>')
    .replace(/`([^`]+)`/g,'<code>$1</code>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g,(_,text,url)=>/^(https?:\/\/|#)/i.test(url)||/^[\w\-./]+\.md(#[\w-]*)?$/.test(url)?'<a href="'+url+'" target="_blank" rel="noopener">'+text+'</a>':text);
  const lines=md.split(/\r?\n/);
  let html='',inCode=false,list=null,inTable=false;
  const closeList=()=>{if(list){html+='</'+list+'>';list=null;}};
  for(const l of lines){
    if(l.startsWith('```')){closeList();html+=inCode?'</code></pre>':'<pre><code>';inCode=!inCode;continue;}
    if(inCode){html+=esc(l)+'\n';continue;}
    if(/^\|/.test(l.trim())){
      closeList();
      if(/^\|[\s\-|:]+\|?$/.test(l.trim()))continue;
      const cells=l.trim().split('|').slice(1,-1).map(c=>inline(c.trim()));
      if(!inTable){html+='<table><tr>'+cells.map(c=>'<th>'+c+'</th>').join('')+'</tr>';inTable=true;}
      else html+='<tr>'+cells.map(c=>'<td>'+c+'</td>').join('')+'</tr>';
      continue;
    }else if(inTable){html+='</table>';inTable=false;}
    const ul=/^\s*[-*] /.test(l),ol=/^\s*\d+\. /.test(l);
    if(ul||ol){const tag=ul?'ul':'ol';if(list!==tag){closeList();html+='<'+tag+'>';list=tag;}
      html+='<li>'+inline(l.replace(/^\s*([-*]|\d+\.) /,''))+'</li>';continue;}
    closeList();
    const h=l.match(/^(#{1,4}) (.*)/);
    if(h){html+='<h'+h[1].length+'>'+inline(h[2])+'</h'+h[1].length+'>';continue;}
    if(/^> /.test(l)){html+='<blockquote>'+inline(l.slice(2))+'</blockquote>';continue;}
    if(l.trim()!=='')html+='<p>'+inline(l)+'</p>';
  }
  if(inCode)html+='</code></pre>';closeList();if(inTable)html+='</table>';
  return html;
}
let dialogFocus=null;
function openDialog(id,focusId){
  dialogFocus=document.activeElement;$(id).classList.add('show');$(focusId).focus();
}
function closeDialog(){
  const open=document.querySelector('.overlay-dialog.show');if(!open)return;
  open.classList.remove('show');dialogFocus?.focus?.();
}
let readmeLoaded=false;
async function openReadme(){
  openDialog('readmeOverlay','readmeClose');
  if(readmeLoaded)return;
  const body=$('readmeBody');
  try{
    const r=await fetch('README.md');
    if(!r.ok)throw new Error('HTTP '+r.status);
    body.innerHTML=mdToHtml(await r.text());readmeLoaded=true;
  }catch(err){
    body.innerHTML='<p>README.md を取得できませんでした。<a href="https://github.com/852wa/Anime2.5DRig#readme" target="_blank" rel="noopener">GitHubで読む</a></p>';
  }
}
$('btnReadme').addEventListener('click',openReadme);$('btnReadme2').addEventListener('click',openReadme);
$('readmeClose').addEventListener('click',closeDialog);$('shortcutClose').addEventListener('click',closeDialog);
document.querySelectorAll('.overlay-dialog').forEach(d=>d.addEventListener('click',e=>{if(e.target===d)closeDialog();}));
const SHORTCUTS=[
  [['Space'],'一時停止 / 再生'],[['1','〜','7'],'表情プリセット（同じキーで解除）'],[['0'],'表情プリセットを解除'],
  [['Ctrl','Z'],'元に戻す'],[['Ctrl','Shift','Z'],'やり直す（Ctrl+Y も可）'],[['Ctrl','S'],'調整をブラウザに保存'],
  [['Ctrl','O'],'PSDを開く'],[['E'],'アンカー編集モード'],[['F'],'プレビューを全体表示に戻す'],
  [['B'],'背景を切り替え'],[['ホイール'],'プレビューの拡大・縮小'],[['ドラッグ'],'拡大中のプレビューを移動'],
  [['ダブルクリック'],'プレビューを全体表示に戻す'],[['?'],'この一覧を表示'],[['Esc'],'ダイアログ・アンカー編集を閉じる']];
$('shortcutTable').innerHTML=SHORTCUTS.map(([keys,desc])=>'<tr><td>'+keys.map(k=>k==='〜'?'〜':'<kbd>'+k+'</kbd>').join(' ')+'</td><td>'+desc+'</td></tr>').join('');
$('btnShortcuts').addEventListener('click',()=>openDialog('shortcutOverlay','shortcutClose'));

// ---------- keyboard ----------
document.addEventListener('keydown',e=>{
  const dlg=document.querySelector('.overlay-dialog.show');
  if(dlg){
    if(e.key==='Escape'){e.preventDefault();closeDialog();}
    if(e.key==='Tab'){
      const items=[...dlg.querySelectorAll('button,a[href]')];
      if(e.shiftKey&&document.activeElement===items[0]){e.preventDefault();items[items.length-1].focus();}
      else if(!e.shiftKey&&document.activeElement===items[items.length-1]){e.preventDefault();items[0].focus();}
    }
    return;
  }
  if(OBS_MODE)return;
  const t=e.target,tag=t.tagName;
  const textEntry=(tag==='INPUT'&&!['range','checkbox','button'].includes(t.type))||tag==='TEXTAREA'||tag==='SELECT'||t.isContentEditable;
  const mod=e.ctrlKey||e.metaKey,k=e.key.toLowerCase();
  if(mod&&!e.altKey){
    if(k==='s'){e.preventDefault();if(!e.repeat)saveSettings();return;}
    if(k==='o'){e.preventDefault();if(!e.repeat)$('fileInput').click();return;}
    if(textEntry)return;   // native undo inside text boxes
    if(k==='z'&&!e.shiftKey){e.preventDefault();undo();}
    else if((k==='z'&&e.shiftKey)||k==='y'){e.preventDefault();redo();}
    return;
  }
  if(textEntry||e.altKey||e.ctrlKey||e.metaKey)return;
  if(e.repeat&&!e.key.startsWith('Arrow')){if(e.code==='Space'||/^[0-7ebf?]$/i.test(e.key))e.preventDefault();return;}
  if(t.closest&&t.closest('#overlay .handle')&&e.key.startsWith('Arrow'))return;   // arrow keys move anchors
  if(e.code==='Space'){
    if(layers.length&&!/BUTTON|INPUT/.test(tag)&&!t.closest('[role="button"]')){e.preventDefault();togglePause();}
    return;
  }
  if(/^[0-7]$/.test(e.key)&&layers.length){e.preventDefault();if(e.key==='0')clearPreset();else togglePreset(PRESET_ORDER[Number(e.key)-1]);return;}
  if(k==='e'&&layers.length){e.preventDefault();setAnchorMode(!anchorMode);return;}
  if(k==='f'){e.preventDefault();resetView();return;}
  if(k==='b'){e.preventDefault();const i=RT.BACKGROUNDS.indexOf(background);setBackground(RT.BACKGROUNDS[(i+1)%RT.BACKGROUNDS.length]);commitHistory();return;}
  if(e.key==='?'){e.preventDefault();openDialog('shortcutOverlay','shortcutClose');return;}
  if(e.key==='Escape'&&anchorMode){e.preventDefault();setAnchorMode(false);}
});

// ---------- layer list ----------
const expandedLayers=new Set();let dragLayerIndex=-1;
function layerRole(L){
  const parts=[];
  const role=window.Rigger.roleLabel?window.Rigger.roleLabel(L.bn):null;
  parts.push(role||(L.unknown?'未分類 → '+(L.group==='head'?'頭':'体')+'に追従':L.bn));
  if(L.side)parts.push(L.side==='L'?'左':'右');
  if(L.strands&&L.strands.length)parts.push((L.phys==='sway'?'揺れ':'房')+L.strands.length);
  if(L.synthetic)parts.push('自動生成');
  return parts.join(' · ');
}
function moveLayer(from,to){
  if(from===to||from<0||to<0||from>=layers.length||to>=layers.length)return;
  const [L]=layers.splice(from,1);layers.splice(to,0,L);
  renderLayerList();invalidate();commitHistory();
}
function renderLayerList(){
  const container=$('layers');container.replaceChildren();
  layers.forEach((L,i)=>{
    const card=document.createElement('div');card.className='layer-card';card.classList.toggle('is-hidden',!L.visible);card.dataset.index=i;
    const top=document.createElement('div');top.className='layer-top';
    const thumb=document.createElement('img');thumb.className='layer-thumb';thumb.alt='';thumb.draggable=true;thumb.title='ドラッグで並べ替え';
    if(L.thumb)thumb.src=L.thumb;
    thumb.addEventListener('dragstart',e=>{dragLayerIndex=i;card.classList.add('dragging');e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/x-anime25d-layer',String(i));});
    thumb.addEventListener('dragend',()=>{dragLayerIndex=-1;card.classList.remove('dragging');container.querySelectorAll('.drag-over').forEach(c=>c.classList.remove('drag-over'));});
    card.addEventListener('dragover',e=>{if(dragLayerIndex<0)return;e.preventDefault();card.classList.add('drag-over');});
    card.addEventListener('dragleave',()=>card.classList.remove('drag-over'));
    card.addEventListener('drop',e=>{if(dragLayerIndex<0)return;e.preventDefault();e.stopPropagation();moveLayer(dragLayerIndex,i);});
    const visible=document.createElement('input');visible.type='checkbox';visible.checked=L.visible;visible.setAttribute('aria-label',(L.source||L.name)+'を表示');
    visible.addEventListener('change',()=>{L.visible=visible.checked;card.classList.toggle('is-hidden',!L.visible);invalidate();commitHistory();});
    const text=document.createElement('div');text.className='layer-text';
    const name=document.createElement('span');name.className='layer-name';name.textContent=L.source||L.name;name.title=(L.source||L.name)+(L.source&&L.source!==L.name?' → '+L.name:'');
    const role=document.createElement('span');role.className='layer-role';role.classList.toggle('unknown',!!L.unknown);role.textContent=layerRole(L);
    text.append(name,role);
    top.append(thumb,visible,text);
    for(const d of [-1,1]){
      const b=document.createElement('button');b.type='button';b.className='ord';b.textContent=d<0?'↑':'↓';
      b.setAttribute('aria-label',(L.source||L.name)+(d<0?'を奥へ':'を手前へ'));b.disabled=i+d<0||i+d>=layers.length;
      b.addEventListener('click',()=>{moveLayer(i,i+d);container.children[i+d]?.querySelector(d<0?'.ord':'.ord:nth-of-type(2)')?.focus();});
      top.append(b);
    }
    const more=document.createElement('button');more.type='button';more.className='more';
    const open=expandedLayers.has(L.id);more.textContent=open?'▾':'▸';more.setAttribute('aria-expanded',String(open));more.setAttribute('aria-label',(L.source||L.name)+'の詳細');
    top.append(more);card.append(top);
    const details=document.createElement('div');details.className='layer-details';details.hidden=!open;
    more.addEventListener('click',()=>{const now=!expandedLayers.has(L.id);if(now)expandedLayers.add(L.id);else expandedLayers.delete(L.id);details.hidden=!now;more.textContent=now?'▾':'▸';more.setAttribute('aria-expanded',String(now));});
    for(const [key,label,max] of [['opacity','濃さ',1],['depth','奥行き',2]]){
      const row=document.createElement('div');row.className='row';const caption=document.createElement('label');caption.textContent=label;
      const range=document.createElement('input');range.type='range';range.min='0';range.max=String(max);range.step='0.01';range.value=L[key];range.id='layer-'+i+'-'+key;caption.htmlFor=range.id;range.setAttribute('aria-label',(L.source||L.name)+'の'+label);
      const value=document.createElement('input');value.type='number';value.min='0';value.max=String(max);value.step='0.01';value.value=L[key];value.setAttribute('aria-label',(L.source||L.name)+'の'+label+'の数値');
      range.addEventListener('input',()=>{L[key]=Number(range.value);value.value=range.value;invalidate();syncState();});
      range.addEventListener('change',commitHistory);
      value.addEventListener('input',()=>{if(value.value!==''&&Number.isFinite(value.valueAsNumber)){L[key]=RT.clamp(value.valueAsNumber,0,max);range.value=L[key];invalidate();}});
      value.addEventListener('change',()=>{if(value.value!==''&&Number.isFinite(value.valueAsNumber))L[key]=RT.clamp(value.valueAsNumber,0,max);range.value=L[key];value.value=L[key];invalidate();commitHistory();});
      row.append(caption,range,value);details.append(row);
    }
    card.append(details);
    card.addEventListener('mouseenter',()=>{highlightLayer=L.id;renderOverlay();});
    card.addEventListener('mouseleave',()=>{if(highlightLayer===L.id){highlightLayer=null;renderOverlay();}});
    container.append(card);
  });
  if(!layers.length){const p=document.createElement('p');p.className='section-hint';p.textContent='PSDの読み込み後に表示されます';container.append(p);}
  applySearch();
}

// ---------- diagnostics ----------
function renderDiagnostics(rig){
  const list=$('diagnostics');list.replaceChildren();
  const real=bn=>layers.filter(L=>L.bn===bn&&!L.synthetic),synth=bn=>layers.some(L=>L.bn===bn&&L.synthetic);
  const sides=bn=>new Set(real(bn).map(L=>L.side).filter(Boolean)).size;
  const add=(cls,text,note)=>{const li=document.createElement('li');li.className=cls;li.textContent=text;if(note){const s=document.createElement('small');s.textContent=' — '+note;li.append(s);}list.append(li);};
  const eyePart=(bn,label,required)=>{const n=sides(bn);if(n>=2)add('ok',label);else if(n===1)add('warn',label,'片側だけ見つかりました');else add(required?'bad':'warn',label,'見つかりません');};
  add(real('face').length?'ok':'bad','顔（face）',real('face').length?'':'見つからないため顔の位置を推定しています');
  eyePart('eyewhite','白目（eyewhite）',true);eyePart('irides','瞳（irides）',true);eyePart('eyelash','まつ毛（eyelash）',false);
  const ec=sides('eye_close');
  if(ec>=2)add('ok','閉じ目（eye_close）');else if(synth('eye_close'))add('auto','閉じ目','汎用差分を自動配置（「目」の差分バーで調整可）');else add('warn','閉じ目（eye_close）','まぶたの圧縮だけでまばたきします');
  if(layers.some(L=>L.bn==='eye_close2'))add('ok','長い閉じ目（eye_close2）');
  eyePart('eyebrow','眉（eyebrow）',false);
  add(real('mouth_open').length?'ok':'bad','開き口（mouth_open）',real('mouth_open').length?'':'口パクできません');
  if(real('mouth_close').length)add('ok','閉じ口（mouth_close）');else if(synth('mouth_close'))add('auto','閉じ口','汎用差分を自動配置（「口」のバーで調整可）');else add('warn','閉じ口（mouth_close）','見つかりません');
  const strands=bn=>layers.filter(L=>L.bn===bn).reduce((s,L)=>s+(L.strands?L.strands.length:0),0);
  const hair=['front hair','side hair','ahoge','back hair'].filter(bn=>layers.some(L=>L.bn===bn));
  if(hair.length)add('ok','髪の物理',hair.map(bn=>(Rigger.roleLabel(bn)||bn)+' '+strands(bn)+'房').join('・'));
  else add('warn','髪の物理','front hair / back hair（前髪・後ろ髪）が見つかりません');
  const unknown=layers.filter(L=>L.unknown);
  if(unknown.length)add('warn','未分類のレイヤー '+unknown.length+'件',unknown.map(L=>L.source||L.name).join('、')+'（名前を規約に合わせると動きが付きます）');
  for(const w of rig.warnings)if(/空のレイヤー|アンカー/.test(w))add('warn',w);
  const nStr=layers.reduce((s,L)=>s+(L.strands?L.strands.length:0),0);
  $('rigInfo').textContent=layers.length+'パーツ / 揺れもの'+nStr+'本を自動リグ\n'+CW+' × '+CH+'px';
}

// ---------- panel: collapse & search ----------
function collapseSection(sec,value){sec.classList.toggle('collapsed',value);sec.querySelector('h2').setAttribute('aria-expanded',String(!value));}
document.querySelectorAll('#panel .sec > h2').forEach(h=>{
  h.tabIndex=0;h.setAttribute('role','button');h.setAttribute('aria-expanded','true');
  h.addEventListener('click',()=>{collapseSection(h.parentNode,!h.parentNode.classList.contains('collapsed'));saveCollapsed();});
  h.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();h.click();}});
});
function saveCollapsed(){
  prefs.collapsed=[...document.querySelectorAll('#panel .sec.collapsed')].map(s=>s.dataset.sec);savePrefs();
  const all=[...document.querySelectorAll('#panel .sec')];$('btnCollapse').textContent=all.every(s=>s.classList.contains('collapsed'))?'すべて開く':'すべて畳む';
}
$('btnCollapse').addEventListener('click',()=>{const all=[...document.querySelectorAll('#panel .sec')],value=all.some(s=>!s.classList.contains('collapsed'));for(const s of all)collapseSection(s,value);saveCollapsed();});
const FILTER_ITEMS='.row,.toggles>*,.btns>*,.layer-card,.check-row,.field-row,.copy-row,.meter';
function applySearch(){
  const q=$('controlSearch').value.trim().toLowerCase();let matches=0;
  document.querySelectorAll('#panel .sec').forEach(sec=>{
    const items=[...sec.querySelectorAll(FILTER_ITEMS)];
    items.forEach(i=>i.classList.remove('filtered-out'));
    sec.querySelectorAll('.section-hint').forEach(i=>i.classList.remove('filtered-out'));
    if(!q){sec.hidden=false;matches++;return;}
    const title=sec.querySelector('h2').textContent.toLowerCase().includes(q);
    let any=title;
    if(!title){
      for(const i of items){const hit=(i.textContent+' '+(i.getAttribute('aria-label')||'')+' '+(i.title||'')+' '+[...i.querySelectorAll('[aria-label]')].map(x=>x.getAttribute('aria-label')).join(' ')).toLowerCase().includes(q);i.classList.toggle('filtered-out',!hit);if(hit)any=true;}
      sec.querySelectorAll('.section-hint').forEach(i=>i.classList.add('filtered-out'));
    }
    sec.hidden=!any;if(any){matches++;collapseSection(sec,false);}
  });
  $('searchEmpty').hidden=matches>0;
}
$('controlSearch').addEventListener('input',applySearch);

// ---------- preview: fit, zoom & pan ----------
const stage=$('stage'),vp=$('viewport'),view={z:1,x:0,y:0};let fitScale=1,baseLeft=0,baseTop=0;
function fit(){
  const W=stage.clientWidth,H=stage.clientHeight;
  fitScale=Math.max(1e-3,Math.min(W/CW,H/CH));
  const w=CW*fitScale,h=CH*fitScale;baseLeft=(W-w)/2;baseTop=(H-h)/2;
  vp.style.width=w+'px';vp.style.height=h+'px';applyView();
}
function applyView(){
  vp.style.transform='translate('+(baseLeft+view.x)+'px,'+(baseTop+view.y)+'px) scale('+view.z+')';
  const isFit=view.z===1&&!view.x&&!view.y;
  $('btnZoom').textContent=isFit?'全体':Math.round(fitScale*view.z*100)+'%';
  renderOverlay();
}
function resetView(){view.z=1;view.x=0;view.y=0;applyView();}
function zoomAt(factor,cx,cy){
  const z2=clamp(view.z*factor,0.5,16);
  const lx=(cx-baseLeft-view.x)/view.z,ly=(cy-baseTop-view.y)/view.z;
  view.x=cx-baseLeft-z2*lx;view.y=cy-baseTop-z2*ly;view.z=z2;applyView();
}
window.addEventListener('resize',fit);
if(typeof ResizeObserver!=='undefined')new ResizeObserver(fit).observe(stage);
$('btnZoom').addEventListener('click',resetView);
const pointers=new Map();let pinch=null;
function stagePoint(e){const r=stage.getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top};}
function panTarget(e){return !OBS_MODE&&layers.length&&!e.target.closest('#drop,#stageTools,#camPreview,#overlay .handle,button');}
if(!OBS_MODE){
  stage.addEventListener('wheel',e=>{
    if(!layers.length||e.target.closest('#drop,#camPreview'))return;
    e.preventDefault();const p=stagePoint(e),dy=e.deltaMode===1?e.deltaY*16:e.deltaY;
    zoomAt(Math.exp(-dy*0.0015),p.x,p.y);
  },{passive:false});
  stage.addEventListener('pointerdown',e=>{
    if(!panTarget(e)||(e.pointerType==='mouse'&&e.button!==0&&e.button!==1))return;
    stage.setPointerCapture(e.pointerId);pointers.set(e.pointerId,stagePoint(e));
    if(pointers.size===2){const [a,b]=[...pointers.values()];pinch={d:Math.hypot(a.x-b.x,a.y-b.y),m:{x:(a.x+b.x)/2,y:(a.y+b.y)/2}};}
    stage.classList.add('panning');
  });
  stage.addEventListener('pointermove',e=>{
    if(!pointers.has(e.pointerId))return;
    const prev=pointers.get(e.pointerId),p=stagePoint(e);pointers.set(e.pointerId,p);
    if(pointers.size===1){view.x+=p.x-prev.x;view.y+=p.y-prev.y;applyView();}
    else if(pointers.size===2&&pinch){
      const [a,b]=[...pointers.values()],d=Math.hypot(a.x-b.x,a.y-b.y),m={x:(a.x+b.x)/2,y:(a.y+b.y)/2};
      view.x+=m.x-pinch.m.x;view.y+=m.y-pinch.m.y;zoomAt(d/Math.max(1,pinch.d),m.x,m.y);pinch={d,m};
    }
  });
  const endPointer=e=>{pointers.delete(e.pointerId);if(pointers.size<2)pinch=null;if(!pointers.size)stage.classList.remove('panning');};
  stage.addEventListener('pointerup',endPointer);stage.addEventListener('pointercancel',endPointer);
  stage.addEventListener('dblclick',e=>{if(panTarget(e))resetView();});
}

// ---------- overlay: anchors & layer highlight ----------
const overlay=$('overlay'),SVG_NS='http://www.w3.org/2000/svg';
function svg(tag,attrs){const el=document.createElementNS(SVG_NS,tag);for(const k in attrs)el.setAttribute(k,attrs[k]);return el;}
function anchorHandles(){
  const out=[];if(!A)return out;
  out.push({key:'face',label:'顔の中心',x:A.face.cx,y:A.face.cy,axes:['dx','dy']});
  for(const s of ['L','R']){
    const e=A['eye'+s];if(!e)continue;const name=s==='L'?'左目':'右目';
    out.push({key:'eye'+s,label:name,x:e.icx,y:e.icy,axes:['dx','dy'],place:'above'});
    out.push({key:'eye'+s+'Close',label:name+' 閉じ位置',x:s==='L'?e.x0-4:e.x1+4,y:e.closeY,axes:['dy'],cls:'close',guide:[e.x0,e.x1],place:s==='L'?'left':'right'});
  }
  out.push({key:'mouth',label:'口',x:A.mouth.cx,y:A.mouth.cy,axes:['dx','dy']});
  out.push({key:'neck',label:'首の回転軸',x:NP.cx,y:NP.cy,axes:['dx','dy']});
  if(layers.some(L=>L.bn==='topwear'))out.push({key:'chest',label:'胸',x:CHEST.cx,y:CHEST.cy+T.bustY*70*FS,axes:['dx','dy'],cls:'chest'});
  return out;
}
let dragAnchor=null;
function psdPerPx(){const r=overlay.getBoundingClientRect();return r.width>0?CW/r.width:1;}
function renderOverlay(){
  if(OBS_MODE)return;
  overlay.replaceChildren();
  if(!layers.length)return;
  const u=psdPerPx();
  // Sizes are given in PSD units per screen pixel so handles stay the same size at any zoom.
  if(highlightLayer){const L=layers.find(x=>x.id===highlightLayer);if(L)overlay.append(svg('rect',{class:'layer-box',x:L.x,y:L.y,width:L.w,height:L.h,'stroke-width':1.5*u}));}
  if(!anchorMode)return;
  for(const h of anchorHandles()){
    if(h.guide)overlay.append(svg('line',{class:'guide',x1:h.guide[0],x2:h.guide[1],y1:h.y,y2:h.y,'stroke-width':u,'stroke-dasharray':4*u+' '+4*u}));
    const g=svg('g',{class:'handle'+(h.cls?' '+h.cls:''),tabindex:'0',role:'button','aria-label':h.label+'（ドラッグまたは矢印キーで移動）','data-key':h.key});
    if(dragAnchor&&dragAnchor.key===h.key)g.classList.add('dragging');
    g.append(svg('circle',{cx:h.x,cy:h.y,r:7*u,'stroke-width':2*u}));
    const place=h.place||'right';
    const tx=svg('text',{x:place==='left'?h.x-11*u:place==='above'?h.x:h.x+11*u,y:place==='above'?h.y-12*u:h.y+4*u,'font-size':12*u,'stroke-width':3*u,
      'text-anchor':place==='left'?'end':place==='above'?'middle':'start'});
    tx.textContent=h.label;g.append(tx);
    g.addEventListener('pointerdown',e=>startAnchorDrag(e,h));
    g.addEventListener('keydown',e=>nudgeAnchor(e,h));
    overlay.append(g);
  }
}
function toPsd(e){const r=overlay.getBoundingClientRect();return {x:(e.clientX-r.left)/r.width*CW,y:(e.clientY-r.top)/r.height*CH};}
function startAnchorDrag(e,h){
  if(e.button!==undefined&&e.button!==0)return;
  e.preventDefault();e.stopPropagation();
  const id=e.pointerId,start=toPsd(e),base=Object.assign({dx:0,dy:0},anchorOffsets[h.key]);
  dragAnchor={key:h.key};
  if(h.cls==='close')anchorPreview=h.key.slice(3,4);
  // Handles are re-created on every move, so follow the pointer on window.
  const move=ev=>{
    if(ev.pointerId!==id)return;
    const p=toPsd(ev),o={};
    if(h.axes.includes('dx'))o.dx=Math.round(base.dx+p.x-start.x);
    if(h.axes.includes('dy'))o.dy=Math.round(base.dy+p.y-start.y);
    setAnchorOffset(h.key,o);
  };
  const up=ev=>{
    if(ev.pointerId!==id)return;
    window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',up);window.removeEventListener('pointercancel',up);
    dragAnchor=null;anchorPreview=null;commitHistory();renderOverlay();invalidate();
    overlay.querySelector('[data-key="'+h.key+'"]')?.focus({preventScroll:true});
  };
  window.addEventListener('pointermove',move);window.addEventListener('pointerup',up);window.addEventListener('pointercancel',up);
}
function setAnchorOffset(key,o){
  const clean=RT.anchors({[key]:o},Math.max(CW,CH));
  if(clean[key])anchorOffsets[key]=clean[key];else delete anchorOffsets[key];
  applyAnchors();syncState();
}
function nudgeAnchor(e,h){
  const step=e.shiftKey?10:1,d={ArrowLeft:[-step,0],ArrowRight:[step,0],ArrowUp:[0,-step],ArrowDown:[0,step]}[e.key];
  if(!d)return;
  e.preventDefault();e.stopPropagation();
  const o=Object.assign({dx:0,dy:0},anchorOffsets[h.key]);
  if(h.axes.includes('dx'))o.dx+=d[0];if(h.axes.includes('dy'))o.dy+=d[1];
  if(!h.axes.includes('dx'))delete o.dx;
  setAnchorOffset(h.key,o);commitHistory();
  overlay.querySelector('[data-key="'+h.key+'"]')?.focus();
}
function setAnchorMode(on){
  on=!!on&&layers.length>0&&!OBS_MODE;
  if(anchorMode===on)return;
  anchorMode=on;anchorPreview=null;
  for(const id of ['btnAnchorMode','btnAnchorMode2'])$(id).setAttribute('aria-pressed',String(on));
  $('anchorHint').hidden=!on;
  if(!on)Object.assign(cur,T);
  renderOverlay();invalidate();
  if(on)status('アンカー編集中 — 静止したポーズで基準点を調整します');
}
$('btnAnchorMode').addEventListener('click',()=>setAnchorMode(!anchorMode));
$('btnAnchorMode2').addEventListener('click',()=>setAnchorMode(!anchorMode));
$('btnResetAnchors').addEventListener('click',()=>{anchorOffsets={};applyAnchors();commitHistory();syncState(true);status('アンカーを自動検出の位置に戻しました');});

// ---------- preferences (per browser) ----------
const PREF_SCHEMA={
  headGain:[0.3,2,1],eyeGain:[0.5,2,1],mouthGain:[0.5,2.5,1],browGain:[0,2,1],gazeGain:[0,2,1],smoothing:[0,1,0.5],
  linkEyes:['bool',true],trackBrow:['bool',true],trackSmile:['bool',true],camPreview:['bool',true],
  micGain:[0.25,4,1],micGate:[0,0.5,0.05],
  exportBg:['enum',['transparent','green','dark'],'transparent'],recSeconds:[1,60,5],recFps:['enum',[30,60],30],recFormat:['any',''],
  obsSync:['bool',true],collapsed:['any',[]],calibration:['any',null]};
let prefs=RT.prefs(null,PREF_SCHEMA);
try{prefs=RT.prefs(JSON.parse(storageGet('anime25d.prefs')||'null'),PREF_SCHEMA);}catch(err){}
if(!prefs.calibration||typeof prefs.calibration!=='object'||!Object.keys(FF.DEFAULT_NEUTRAL).every(k=>Number.isFinite(prefs.calibration[k])))prefs.calibration=null;
if(!Array.isArray(prefs.collapsed))prefs.collapsed=[];
let prefTimer=null;
function savePrefs(){clearTimeout(prefTimer);prefTimer=setTimeout(()=>{try{storageSet('anime25d.prefs',JSON.stringify(prefs));}catch(err){}},200);}
const prefSliders={prefHeadGain:'headGain',prefEyeGain:'eyeGain',prefMouthGain:'mouthGain',prefBrowGain:'browGain',prefGazeGain:'gazeGain',prefSmoothing:'smoothing',prefMicGain:'micGain',prefMicGate:'micGate'};
for(const [id,key] of Object.entries(prefSliders)){
  const el=$(id);el.value=prefs[key];
  const b=bindRange(el,value=>{prefs[key]=value;savePrefs();tracker.setOptions(trackerOptions());});
  el.addEventListener('dblclick',()=>{prefs[key]=b.set(PREF_SCHEMA[key][2]);savePrefs();tracker.setOptions(trackerOptions());});
  el.title='ダブルクリックで初期値に戻す';
}
const prefChecks={prefLinkEyes:'linkEyes',prefTrackBrow:'trackBrow',prefTrackSmile:'trackSmile',prefCamPreview:'camPreview',prefObsSync:'obsSync'};
for(const [id,key] of Object.entries(prefChecks)){
  const el=$(id);el.checked=prefs[key];
  el.addEventListener('change',()=>{prefs[key]=el.checked;savePrefs();tracker.setOptions(trackerOptions());if(key==='camPreview')updateCamPreview();if(key==='obsSync'){sync.setEnabled(el.checked);syncState(true);}});
}
const formatSelect=$('prefRecFormat');
(window.RigRecorder?window.RigRecorder.formats():[]).forEach(f=>{const o=document.createElement('option');o.value=f.mime;o.textContent=f.label;formatSelect.append(o);});
if(!formatSelect.options.length){const o=document.createElement('option');o.textContent='（非対応）';formatSelect.append(o);formatSelect.disabled=true;}
if([...formatSelect.options].some(o=>o.value===prefs.recFormat))formatSelect.value=prefs.recFormat;else prefs.recFormat=formatSelect.value;
$('prefExportBg').value=prefs.exportBg;$('prefRecSeconds').value=String(prefs.recSeconds);$('prefRecFps').value=String(prefs.recFps);
if(!$('prefRecSeconds').value)$('prefRecSeconds').value='5';
$('prefExportBg').addEventListener('change',e=>{prefs.exportBg=e.target.value;savePrefs();});
$('prefRecSeconds').addEventListener('change',e=>{prefs.recSeconds=Number(e.target.value);savePrefs();});
$('prefRecFps').addEventListener('change',e=>{prefs.recFps=Number(e.target.value);savePrefs();});
formatSelect.addEventListener('change',e=>{prefs.recFormat=e.target.value;savePrefs();});
for(const key of prefs.collapsed){const s=document.querySelector('#panel .sec[data-sec="'+key+'"]');if(s)collapseSection(s,true);}

// ---------- mouse follow ----------
const mouse={x:0,y:0,in:false};
cv.addEventListener('mousemove',e=>{const r=cv.getBoundingClientRect();mouse.x=clamp((e.clientX-r.left)/r.width*2-1,-1.5,1.5);mouse.y=clamp((e.clientY-r.top)/r.height*2-1,-1.5,1.5);mouse.in=true;});
cv.addEventListener('mouseleave',()=>mouse.in=false);

// ---------- camera & microphone ----------
function trackerOptions(){return {headGain:prefs.headGain,eyeGain:prefs.eyeGain,mouthGain:prefs.mouthGain,browGain:prefs.browGain,gazeGain:prefs.gazeGain,smoothing:prefs.smoothing,linkEyes:prefs.linkEyes,trackBrow:prefs.trackBrow,trackSmile:prefs.trackSmile};}
const tracker=new FF.Tracker(trackerOptions());
tracker.setCalibration(prefs.calibration);
const cam={live:false,ax:0,ay:0,az:0,eL:1,eR:1,mo:0,ex:0,ey:0,br:0,mf:0};
let lastTrackingAt=0,camPhysScale=1,remoteMic=0,remoteMicAt=0,micLevel=0;
function camChip(text,busy){const el=$('tgCam');el.textContent=text;el.classList.toggle('busy',!!busy);}
const camera=window.RigDevices.createCamera({
  preview:$('camCanvas'),
  onState:(s,msg)=>{
    if(s==='loading')camChip('カメラ準備中…',true);
    else if(s==='on'){camChip('カメラ追従中');tracker.reset();}
    else camChip(toggleLabels.cam);
    if(s==='error'){auto.cam=false;syncToggle('cam');status(msg,true);cam.live=false;sync.publishTracking(liveTracking(),true);updateLiveTicker();}
    $('btnCalibrate').disabled=s!=='on';updateCamPreview();
  },
  onResults:(lm,video)=>{
    const aspect=video.videoWidth&&video.videoHeight?video.videoWidth/video.videoHeight:4/3;
    const out=lm?tracker.update(lm,performance.now()/1000,aspect):null;
    if(!out){cam.live=false;return;}
    Object.assign(cam,out);cam.live=true;lastTrackingAt=performance.now();
  }
});
function startCam(){
  if(OBS_MODE){status('通常ブラウザからの追跡を待っています');return;}
  camera.start().catch(err=>{auto.cam=false;syncToggle('cam');camChip(toggleLabels.cam);status('カメラを開始できません: '+err.message,true);updateLiveTicker();});
}
function stopCam(){
  if(OBS_MODE)return;
  camera.stop();cam.live=false;lastTrackingAt=0;sync.publishTracking(liveTracking(),true);
}
function updateCamPreview(){$('camPreview').hidden=OBS_MODE||!prefs.camPreview||!camera.active;}
$('camPreviewClose').addEventListener('click',()=>{prefs.camPreview=false;$('prefCamPreview').checked=false;savePrefs();updateCamPreview();});
function calibrationText(){$('calibrationStatus').textContent=prefs.calibration?'記録済み（あなたの自然な表情を基準に判定します）':'未記録（標準の顔の比率で判定します）';$('btnClearCalibration').disabled=!prefs.calibration;}
calibrationText();
$('btnCalibrate').addEventListener('click',()=>{
  if(!camera.active)return;
  tracker.startCalibration();$('btnCalibrate').disabled=true;status('正面を向いて、自然な表情のまま1秒ほどお待ちください…');
  // Average at least 1 s and 5 frames (slow PCs track fewer frames per second).
  const started=performance.now();
  const poll=setInterval(()=>{
    const n=tracker.samples?tracker.samples.length:0,elapsed=performance.now()-started;
    if(camera.active&&elapsed<6000&&(elapsed<1000||n<5))return;
    clearInterval(poll);
    const c=tracker.finishCalibration();$('btnCalibrate').disabled=!camera.active;
    if(!c){status('顔を検出できなかったため記録できませんでした',true);return;}
    prefs.calibration=c;savePrefs();calibrationText();tracker.reset();status('正面の表情を記録しました（'+n+'フレーム）');
  },100);
});
$('btnClearCalibration').addEventListener('click',()=>{prefs.calibration=null;tracker.setCalibration(null);savePrefs();calibrationText();status('キャリブレーションを消去しました');});

function micChip(text,busy){const el=$('tgMic');el.textContent=text;el.classList.toggle('busy',!!busy);}
const mic=window.RigDevices.createMic({onState:(s,msg)=>{
  if(s==='loading')micChip('マイク準備中…',true);
  else if(s==='on')micChip('マイク使用中');
  else micChip(toggleLabels.mic);
  if(s==='error'){auto.mic=false;syncToggle('mic');status(msg,true);updateLiveTicker();}
}});
function startMic(){mic.start().catch(err=>{auto.mic=false;syncToggle('mic');micChip(toggleLabels.mic);status('マイクを開始できません: '+err.message,true);updateLiveTicker();});}
let meterAt=0;
function updateMeter(now){
  if(now-meterAt<50)return;meterAt=now;
  const m=$('micMeter');if(m.offsetParent===null)return;
  m.querySelector('.meter-level').style.width=(mic.active?Math.round(clamp(mic.raw*prefs.micGain,0,1)*100):0)+'%';
  m.querySelector('.meter-gate').style.left=Math.round(prefs.micGate*100)+'%';
}

// ---------- OBS sync ----------
const sync=window.ObsSync.create({obsMode:OBS_MODE,onTracking:receiveTracking,onState:receiveState,onModel:receiveModel,onStatus:renderObsStatus});
sync.setEnabled(prefs.obsSync);
function liveTracking(){
  const camOn=auto.cam&&cam.live&&performance.now()-lastTrackingAt<1200;
  const v={live:camOn,ax:cam.ax,ay:cam.ay,az:cam.az,eL:cam.eL,eR:cam.eR,mo:cam.mo,ex:cam.ex,ey:cam.ey,br:cam.br||0,mf:cam.mf||0,body:cam.body||0};
  if(!camOn)Object.assign(v,{ax:0,ay:0,az:0,eL:1,eR:1,mo:0,ex:0,ey:0,br:0,mf:0});
  if(auto.mic&&mic.active)v.mic=micLevel;
  return RT.tracking(v);
}
function syncState(immediate){if(!OBS_MODE&&layers.length)sync.publishState({type:'state',settings:settingsSnapshot()},immediate);}
function receiveTracking(value){
  if(value===null){cam.live=false;return;}
  const clean=RT.tracking(value);if(!clean)return;
  if(clean.mic!==undefined){remoteMic=clean.mic;remoteMicAt=performance.now();}
  delete clean.mic;
  if(!auto.cam&&!OBS_MODE)return;
  Object.assign(cam,{br:0,mf:0},clean);lastTrackingAt=performance.now();
}
let pendingRemoteState=null,relayLoadingId=null;
function receiveState(state){
  if(!OBS_MODE||!state||!state.settings)return;
  if(!layers.length||state.settings.modelId!==modelId){pendingRemoteState=state;return;}
  try{applySettings(state.settings);}catch(err){}
}
async function loadFromRelay(id){
  relayLoadingId=id||'?';
  try{await loadModel(async()=>sync.fetchModel(),'OBS用モデル',{relay:false});}
  finally{if(relayLoadingId===(id||'?'))relayLoadingId=null;}
}
function receiveModel(info){
  if(!OBS_MODE||!info||!info.id)return;
  if(info.id===(relayLoadingId||modelId))return;   // already showing / already loading this one
  loadFromRelay(info.id);
}
async function afterObsModel(){
  if(pendingRemoteState&&pendingRemoteState.settings.modelId===modelId){const s=pendingRemoteState;pendingRemoteState=null;receiveState(s);return;}
  if(sync.status.relay){try{const s=await sync.fetchState();if(s)receiveState(s);return;}catch(err){}}
  const path=RT.safeRelativePath(QUERY.get('settings')||'','.json');
  if(path){try{const r=await fetch(path);if(r.ok)applySettings(await r.json(),{anyModel:true});}catch(err){console.warn('settings:',err.message);}}
}
const obsUrl=location.origin+location.pathname.replace(/[^/]*$/,'')+'?obs=1';
$('obsUrl').value=location.protocol.startsWith('http')?obsUrl:'（start_obs.bat で起動すると表示されます）';
$('btnCopyObsUrl').addEventListener('click',async()=>{try{await navigator.clipboard.writeText($('obsUrl').value);status('OBS用のURLをコピーしました');}catch(err){$('obsUrl').select();status('URLを選択しました。Ctrl+C でコピーしてください');}});
$('obsChip').addEventListener('click',()=>{const s=document.querySelector('.sec[data-sec="obs"]');collapseSection(s,false);s.scrollIntoView({behavior:'smooth',block:'start'});});
function renderObsStatus(st){
  if(OBS_MODE)return;
  const chip=$('obsChip'),text=$('obsStatus');
  chip.hidden=!st.relay;
  if(!st.relay){text.textContent='OBS中継サーバーに接続していません。start_obs.bat（python obs_server.py）で開くと、このブラウザで開いたPSD・調整・表情がOBSへ自動で反映されます。';return;}
  if(!st.features.includes('model')){chip.textContent='OBS';chip.className='obs-chip busy';text.textContent='古い obs_server.py です。表情・モデルの同期には最新版に置き換えてください（顔追跡のみ中継します）。';return;}
  const viewers=st.viewers|0;
  chip.className='obs-chip'+(!st.enabled?' off':st.uploading?' busy':'');
  chip.textContent=!st.enabled?'OBS 同期OFF':st.uploading?'OBS 送信中…':viewers?'OBS ● 表示中 '+viewers:'OBS 待機中';
  text.textContent=st.error?st.error:!st.enabled?'同期はOFFです。OBSには最後に送った状態が表示されます。':
    '中継サーバーに接続中 · OBS表示 '+viewers+'件 · '+(st.uploaded&&st.uploaded===modelId?'このモデルを送信済み':layers.length?'モデル送信待ち':'モデル未読込');
}

// ---------- animation ----------
let blinkT=-1,blinkVariant=1,blinkBounceStarted=false,irisBounceT=-1,nextBlink=performance.now()+1800;
const rnd={ax:0,ay:0,az:0,bd:0,ex:0,ey:0};let nextRnd=0;
let talkOn=false,talkV=0,talkTgt=0,nextTalkState=0,nextSyl=0;

function fadeAlpha(L,e,alt){
  if(!L.fade)return 1;
  if(L.fade==='eyeOpen'){const v=L.side==='L'?e.eyeOpenL:e.eyeOpenR;return smooth((v-(0.10+e.eyeEase*0.45))/0.15);}
  if(L.fade==='eyeClose'||L.fade==='eyeClose2'){
    const alternate=blinkVariant===2&&alt[L.side];
    if((L.fade==='eyeClose2')!==alternate)return 0;
    const v=L.side==='L'?e.eyeOpenL:e.eyeOpenR;return 1-smooth((v-(0.10+e.eyeEase*0.45))/0.15);
  }
  if(L.fade==='mouthOpen')return smooth((e.mouthOpen-(0.05+e.mouthEase*0.35))/0.12);
  if(L.fade==='mouthClose')return 1-smooth((e.mouthOpen-(0.05+e.mouthEase*0.35))/0.12);
  return 1;
}
const FRONTISH={'front hair':1,'side hair':1,'ahoge':1};
function deform(L,e){
  const b=L.base,o=L.cur,n=b.length;
  // Backing layers mirror the mature rig's `deformers:[] / inertiaScale:0`:
  // they follow the owner's RIGID motion (head turn / breathing / body roll)
  // so resting + idle frames stay perfectly aligned (no seams, no double
  // outline), but skip every LOCAL deformation (arm swing, hair spring,
  // bangs, bust jiggle, expressions) so a moving part still reveals its
  // static copy underneath and never opens a transparent hole.
  // The parallax displacement (L.depth terms) is untouched for every layer.
  const ro=!!L.backing;
  const isHead=L.group==='head';
  const az=e.angleZ*0.07,cz=Math.cos(az),sz=Math.sin(az);
  const ab=e.body*0.028,cb=Math.cos(ab),sb=Math.sin(ab);
  const bn=L.bn,eyeSide=L.side,EA=eyeSide==='L'?A.eyeL:(eyeSide==='R'?A.eyeR:null);
  const vOpen=eyeSide==='L'?e.eyeOpenL:e.eyeOpenR;
  const mo=e.mouthOpen,mHalfW=(A.mouth.x1-A.mouth.x0)/2;
  const nS=L.strands?L.strands.length:0;
  const bcx=L.x+L.w/2,bcy=L.y+L.h/2;
  const kind=L.phys==='sway'?'acc':FRONTISH[bn]?'fh':'bh';
  const physOn=nS&&auto.phys&&L.su;
  const ampK=kind==='acc'?e.accAmp*1.4:kind==='fh'?e.fhAmp:e.physAmp;
  const softK=kind==='acc'?0.8:kind==='fh'?e.fhSoft:e.soft;
  // 发梢逐顶点权重：从 TUNE 读取（默认 front 1.6/1.8、back 1.0/2.1、acc 1.0/1.2 = 原硬编码）
  const dyn=kind==='acc'?TUNE.dynamicsTuning.accessory:kind==='fh'?TUNE.dynamicsTuning.frontHair:TUNE.dynamicsTuning.backHair;
  const tipScale=dyn.tipScale,tipPow=dyn.tipPow;
  // 长发贴身跟随：发根仍用椭球投影的头部视差，发梢按 y 平滑过渡到身体视差。
  // 这解决的是「头/身位移差把肩、躯干、手旁边的发丝拉开」的问题，不是补底。
  const bodyHW=0.16,bodyDD=0.90;
  // 过渡必须在肩线附近完成，而不是拖到发梢：否则肩部那一段头发仍按头部视差摆，
  // 与上臂/上衣分离，黑底从发-肩之间透出来（实机截图反馈）。
  const fhLocal=A.face.y1-A.face.y0;
  // P0-B b2：过渡带从领口正上方开始上延；领口正上方的前发若仍按
  // hw=1/dd≈1.28 摆动，与 topwear 的 hw=0.16/dd=0.90 之间留 0.84 的差值，
  // angleX 稍大就拉出 3–5px 蓝灰细缝（=肩缝）。上提 hairY0，扩大 hairSpan，
  // 让肩颈交界（领口上方 fh/6 内）就完成了 hw 与 dd 的过渡，不留差值。
  const hairY0=A.neckBottom - fhLocal*0.15;
  const hairY1=A.neckBottom + fhLocal*0.35;
  const hairSpan=hairY1-hairY0;
  const hairFollowAt=L.hairFollow
    ?yy=>1-(1-TUNE.depthTuning.hairTipHeadWeight)*smooth((yy-hairY0)/hairSpan)
    :null;
  /* 2026-12-05 手臂三段 FK：绕实测 pivot 旋转 handwear 顶点。
     放在顶点循环最前（局部特征/视差之前）：旋转后的手臂再统一走 head/呼吸/平移场，
     与 backing、摆锤链共用同一后续变换 → 无裂缝、无双轮廓。
     armFK 为 null 或 rot 全 0 时零开销、静置帧严格不变。 */
  const armSeg=(L.partKey==='armL'||L.partKey==='armR')&&armFK?armFK[L.partKey==='armL'?'L':'R']:null;
  for(let k=0;k<n;k+=2){
    let x=b[k],y=b[k+1];
    const vi=k>>1;
    const x0=b[k],y0=b[k+1];
    const hairW=hairFollowAt?hairFollowAt(y0):1;   // 1=发根跟头，0=发梢跟身体
    /* --- 手臂关节 FK 旋转（父链 pivot 已随角度更新，段间连续）---
       partSeg: 0=上臂 1=前臂 2=手；backing 层 partSeg=1 但需整臂刚性跟随上臂段。
       逐段累加角度：上臂受 sh、前臂受 sh+el、手受 sh+el+wr（世界变换）。 */
    if(armSeg){
      const seg=L.backing?0:clamp(L.partSeg||0,0,2);
      for(let s=0;s<=seg;s++){
        const a=armSeg.rot[s];if(!a)continue;
        const o=armSeg.piv[s],c=Math.cos(a),si=Math.sin(a);
        const rx=x-o[0],ry=y-o[1];
        x=o[0]+rx*c-ry*si;y=o[1]+rx*si+ry*c;
      }
      // 同步更新 x0/y0 供后续依赖原始坐标的场（摆锤采样/包带）使用
      // 注意：这里保留 x0/y0 为旋转后坐标，避免包带/发丝耦合错位。
    }
    // --- closed-eye / mouth scale --- (local: backing skips)
    if(!ro&&EA&&(bn==='eye_close'||bn==='eye_close2')){
      const sE=eyeSide==='L'?e.eyeScaleL:e.eyeScaleR;
      if(sE!==1){const cxE=(EA.x0+EA.x1)/2,cyE=(EA.y0+EA.y1)/2;x=cxE+(x-cxE)*sE;y=cyE+(y-cyE)*sE;}
    }
    if(!ro&&(bn==='mouth_open'||bn==='mouth_close')){
      const sM=e.mouthScale;
      if(sM!==1){x=A.mouth.cx+(x-A.mouth.cx)*sM;y=A.mouth.cy+(y-A.mouth.cy)*sM;}
    }
    // --- local features ---
    if(!ro&&L.fade==='eyeOpen'&&EA){
      if(bn==='irides'){
        const isc=e.irisScale,ibx=e.irisBounceX||1,iby=e.irisBounceY||1;
        x=EA.icx+(x-EA.icx)*isc*ibx;y=EA.icy+(y-EA.icy)*isc*iby;
        /* eyeVerticalOvershoot：视线垂直移动时虹膜略微过冲，眼神更有灵气；
           默认 0.35，静置（eyeY=0）时无位移，基准帧严格不变。 */
        const ov=1+TUNE.depthTuning.eyeVerticalOvershoot;
        /* 2026-12-05 可见性放大：虹膜位移 11→13 / 6→7px。静置 eyeX=eyeY=0 严格不变。 */
        x+=e.eyeX*13*FS;y+=e.eyeY*7*FS*ov;
        const tl=smooth((0.32-vOpen)/0.32);   // iris stays round until nearly closed
        y=EA.closeY+(y-EA.closeY)*(1-0.80*tl);
      }else{
        y=EA.closeY+(y-EA.closeY)*(1-0.85*(1-vOpen));   // lid compression
      }
    }
    if(!ro&&(L.fade==='eyeClose'||L.fade==='eyeClose2')&&EA){
      y-=vOpen*3;y+=e.eyeCY*14*FS;
      const thE=e.eyeCAng*0.34*(eyeSide==='L'?1:-1);
      if(thE){const ct=Math.cos(thE),st=Math.sin(thE),rx=x-bcx,ry=y-bcy;x=bcx+rx*ct-ry*st;y=bcy+rx*st+ry*ct;}
    }
    if(!ro&&bn==='eyebrow'){
      /* 2026-12-05 可见性放大：眉位移 9→11px、眉角 0.30→0.34rad。中性严格不变。 */
      y+=(-e.brow*11+(1-vOpen)*3.5)*FS;
      const th=(eyeSide==='L'?(e.browAngL+e.browAngSym):(e.browAngR-e.browAngSym))*0.34;
      if(th){const ct=Math.cos(th),st=Math.sin(th),rx=x-bcx,ry=y-bcy;x=bcx+rx*ct-ry*st;y=bcy+rx*st+ry*ct;}
    }
    if(!ro&&L.fade==='mouthOpen'){
      y=A.mouth.y0+(y-A.mouth.y0)*(0.5+0.5*mo);
      /* 2026-12-05 嘴弧线放大：系数 6→9、幂次 1.5→1.3（嘴角更翘）。
         幂次降低让弧度在嘴角处更明显，同时中心 q≈0.35 仍是不动点 → 中性帧不变。 */
      const q=Math.pow(Math.abs(x-A.mouth.cx)/(mHalfW+4),1.3);
      y-=e.mouthForm*9*FS*(q-0.35);
    }
    /* 2026-12-05：嘴角上下/歪斜改为 mouth_open 与 mouth_close 两层共用。
       该 PSD 的 mouth_open 素材画的是「闭嘴微笑」、mouth_close 才是张嘴（语义反转），
       默认闭嘴时只有 mouthOpen 层可见——若把变形留在 mouthClose 分支，撇嘴/坏笑
       在新神态下永远不会显示。默认 mouthCY/mouthCAng=0 时严格等于原基准帧。 */
    if(!ro&&(bn==='mouth_open'||bn==='mouth_close')){
      y+=e.mouthCY*16*FS;
      const thM=e.mouthCAng*0.42;
      if(thM){const ct=Math.cos(thM),st=Math.sin(thM),rx=x-A.mouth.cx,ry=y-A.mouth.cy;x=A.mouth.cx+rx*ct-ry*st;y=A.mouth.cy+rx*st+ry*ct;}
    }
    if(!ro&&bn==='face'&&y>A.mouth.cy)y+=mo*6*FS*smooth((y-A.mouth.cy)/Math.max(1,A.face.y1-A.mouth.cy));
    // --- head transform ---
    let hw=isHead?1:(L.group==='body'?bodyHW:0);   // body subtly follows head XYZ
    let dd=L.pz!=null?L.pz:L.depth;
    if(hairFollowAt){                    // 发根跟头、发梢跟身：连续过渡，不产生硬缝
      hw=bodyHW+(hw-bodyHW)*hairW;
      dd=bodyDD+(dd-bodyDD)*hairW;
    }
    if(bn==='neck')hw=(1-TUNE.depthTuning.neckDampen)*smooth((A.neckBottom-y)/Math.max(1,A.neckBottom-A.neckTop));
    if(hw>0){
      const rx=x-NP.cx,ry=y-NP.cy,rx2=rx*cz-ry*sz,ry2=rx*sz+ry*cz;
      x+=(rx2-rx)*hw;y+=(ry2-ry)*hw;
      // 椭球投影：头部层用压缩连续的 pz 替代原始逐层 depth（层内仍为标量=刚体，
      // 不产生形变；层间差缩小 → 转头/抬头不再露缝）。长发下段按 hairW 过渡到身体 depth。
      x+=hw*FS*(e.angleX*(14+40*(dd-1))+e.angleX*(NP.cy-y)*0.028);
      y+=hw*FS*(-e.angleY*(9+30*(dd-1))-e.angleY*(dd-1)*(y-FC.y)*0.05);
      /* chinShrink：转头时下半脸按 uv 高度水平收窄，减轻纸片转头感。
         仅对真实 face 层生效（补底保持刚体），静置 angleX=0 时严格不变。 */
      if(!ro&&bn==='face'&&y>A.mouth.cy){
        const cs=TUNE.depthTuning.chinShrink*Math.abs(e.angleX)
          *smooth((y-A.mouth.cy)/Math.max(1,A.face.y1-A.mouth.cy));
        x=FC.x+(x-FC.x)*(1-Math.min(0.5,cs));
      }
    }
    // --- breathing ---（长发下段跟随身体呼吸，根仍跟随头部）
    const brBody=e.breath*2.0,brHead=e.breathHead*1.6;
    y-=(hairFollowAt?(brBody+(brHead-brBody)*hairW):(L.group==='body'?brBody:brHead))*FS;
    if(bn==='topwear'&&y<CHEST.cy)y-=e.breath*2.2*FS*smooth((CHEST.cy-y)/(CHEST.ry*2));   // shoulders rise
    if(bn==='topwear')x=NP.cx+(x-NP.cx)*(1+e.breath*0.003);
    // --- bust jiggle ---
    if(bn==='topwear'){
      const gx=(x-CHEST.cx)/CHEST.rx,gy=(y-(CHEST.cy+e.bustY*70*FS))/CHEST.ry;
      y+=bounce.dy*e.bust*Math.exp(-gx*gx-gy*gy);
    }
    /* P0-B contact welding (2026-12-03): SHOULDER was declared but never used.
       topwear applies three LOCAL deformations above (shoulder rise / width pulse /
       bust jiggle) that hair did not share -> a background-coloured seam opened at
       the collar/shoulder. Mirror exactly those three onto the hair band with a
       smooth falloff (hairY0..hairY1), and include backing layers so the visible
       hair and its solid backing stay in the same field (no double outline).
       All three are proportional to breath/bust, so the rest frame is unchanged. */
    if(L.hairFollow&&SHOULDER.mirror>0){
      const band=(1-smooth((y-hairY0)/hairSpan))*SHOULDER.mirror;
      if(SHOULDER.rise&&y<CHEST.cy)y-=e.breath*2.2*FS*band;
      if(SHOULDER.pulse)x=NP.cx+(x-NP.cx)*(1+e.breath*0.003*band);
      if(SHOULDER.bust){
        const gx=(x-CHEST.cx)/CHEST.rx,gy=(y-(CHEST.cy+e.bustY*70*FS))/CHEST.ry;
        y+=bounce.dy*e.bust*band*Math.exp(-gx*gx-gy*gy);
      }
    }
    /* --- 包带联动 ---
       斜挎宽带画在上衣图层（不在包图层），包单独移动时会与带子脱节。
       沿带子主轴（图像分析：肩部 693,381 → 包中心 747,792）做渐变跟随：
       上端权重 0（固定在肩上）、下端权重 1（跟包），中间平滑过渡 —— 真实带子
       就是这样被包拉动的。drive=0 时位移严格为 0，静止基准不变。 */
    if(bn==='topwear'&&!ro&&partPendulums&&partPendulums.bag){
      const ch=partPendulums.bag,drive=chainDrive(ch.chain,e);
      if(Math.abs(drive)>1e-6||ch.seg.some(s=>Math.abs(s.dx)>1e-6)){
        const sx0=693,sy0=381,sx1=747,sy1=792;
        const vx=sx1-sx0,vy=sy1-sy0,L2=vx*vx+vy*vy;
        const t=clamp(((x0-sx0)*vx+(y0-sy0)*vy)/L2,0,1);
        const dist=Math.abs((x0-sx0)*vy-(y0-sy0)*vx)/Math.sqrt(L2);
        const near=1-smooth((dist-10)/16);   // 带宽约 20px，边缘平滑过渡
        if(near>0.001){
          const dx=sampleChain('bag',1),amp=FS*30*drive*1.8;   // 与包本体同幅度，带子才不脱节
          x+=dx*amp*near*t;
          y+=Math.abs(dx)*amp*0.06*near*t;
        }
      }
    }
    /* --- arms（2026-12-05 停用）---
       旧实现按 armY / armYL / armYR 做纵向抬臂 + 横向张开，属于手臂动作，
       实测位移一大就把单块贴片拉出重影。用户决定放弃手臂/手部动作，
       这里整段停用 → handwear 保持原画静态姿态。
       注意：这是**独立的兼容分支**，不影响表情/头部/身体任何参数。 */
    // if(!ro&&bn==='handwear'){ ... }

    /* 头发与手臂的耦合已停用：手臂不再动，头发不需要再"跟随同侧手臂"。 */
    // if(!ro&&L.hairFollow){ ... }
    /* --- Phase 3/4 部件摆锤链独立位移 ---
       每段按顶点在自身层内的纵向位置 u 采样链内插值位移，相邻段在重叠区间
       读到同一条链的相邻摆锤 → 位移连续 = 接触焊接，且不露背景。
       静止（drive=0 → 摆锤 dx=0）时该项严格为 0，基准不变。 */
    /* backing 与可见层必须共用同一部件位移场：否则可见手臂移走后静态 backing
       原地露出，位移被"抵消"看不见（与 P0-A 头发重影同源）。partKey 由层名匹配，
       backing 名不同故这里用 owner 继承，在 prepareLayers 里已复制。 */
    if(L.partKey&&partPendulums){
      const chain=partPendulums[L.partKey];
      if(chain){
        const c=chain.chain,tpl=PART_PHYS_DEFAULT[c.tpl];
        const drive=chainDrive(c,e);
        if(Math.abs(drive)>1e-6||chain.seg.some(s=>Math.abs(s.dx)>1e-6)){
          // backing 与小挂件是刚体：用固定 segPos 整体平移，不逐顶点采样。
          // 玻璃珠只有约 1800 像素，逐顶点跨两段采样会把珠子拉成两层轮廓（重影）。
          const isAcc=c.key==='bag'||c.key==='plush'||c.key==='bead';
          const rigid=ro||isAcc;
          const u=rigid?0:clamp((y0-L.y)/Math.max(1,L.h),0,1);
          const segPos=rigid?clamp(L.partSeg/c.segs,0,1):(L.partSeg+u)/c.segs;
          const dx=sampleChain(c.key,segPos);
          // 手臂幅度更大（穿出长发遮挡才可见）；挂件需足够幅度才看得出摆动
          const amp=FS*30*drive*(c.key.startsWith('arm')?2.2:c.key==='bag'?1.8:c.key==='plush'?1.6:1);
          if(c.key==='skirt'){
            // 裙摆：左右 Reflect 蓬开（Live2D 官方左右分离摇动做法）
            const sgn=(x0<NP.cx?-1:1);
            x+=dx*amp*sgn;y-=Math.abs(dx)*amp*0.3*tpl.gravityY;
          }else if(c.key==='bag'||c.key==='plush'||c.key==='bead'){
            // 三件挂物各自成链：包刚性、布偶软重、玻璃珠轻快；
            // 位移量与重力下坠由各自模板的 gravityY 区分，不再与裙摆同相位。
            x+=dx*amp;y+=Math.abs(dx)*amp*0.5*tpl.gravityY;
          }else{
            // 手臂：末段权重最大，前后臂依次滞后
            x+=dx*amp;y-=Math.abs(dx)*amp*0.4*tpl.gravityY;
          }
        }
      }
    }
    // --- bang blocks ---
    if(L.bw){const m=Math.pow(L.su[vi],1.4)*22*FS;x+=(e.bangL*L.bw[vi*3]+e.bangC*L.bw[vi*3+1]+e.bangR*L.bw[vi*3+2])*m;}
    // --- strand physics ---
    /* P0-A ghosting fix (2026-12-03): backing layers of hair MUST share the same
       hairShell displacement as their visible owner. The old `!ro` guard made the
       visible hair swing while its backing stayed rigid, so two nearly identical
       outlines were drawn a few pixels apart = semi-transparent double outline.
       Live2D Cookbook "Deformer Hierarchy": colour + outline + backing must sit
       under the same swing deformer / same output parameter. `ro` still skips
       every LOCAL deformation (eyes/mouth/arms/bangs/bust), so a moving part can
       still reveal its static copy underneath. Only hairFollow layers are affected
       (back hair / front hair / side hair / ahoge); body backing layers have
       hairFollow=false and are untouched. */
    if(L.hairFollow&&hairShell.length){
      /* 连续发壳：所有头发层（含补底）按全局 (x,y) 采样同一位移场，层间零相位/幅度差。
         这是彻底消除发-发、发-肩半透明缝隙的关键；原先每层独立弹簧虽相位统一，
         但 tipScale/tipPow/软硬增益不同，同一位置的位移仍不同。 */
      const sh=sampleHairShell(x0);
      /* Phase 4c：振幅轴改用**本层自己的**纵向范围（L.y..L.y+L.h），不再用全局
         hairRootY..hairTipY。原来前发层底 657 / 全局底 1052 → u 只有 0.5 → 振幅腰斩，
         直接表现为"前发几乎不动、跟着上衣走"。改后各层发梢都到达满幅，
         层间差异交给模板 amp 与束级项控制。补底层与可见层 bbox 相同 → u 相同 → 仍同步。 */
      const ly0=L.y,ly1=L.y+L.h;
      const u=smooth((y0-ly0)/Math.max(1,ly1-ly0));
      const bodyMix=1-hairW;                 // 根部=0(跟头)，发梢=1(跟身)
      const stiff=sh.upper.stiff*(1-bodyMix)+sh.lower.stiff*bodyMix;
      const soft=sh.upper.soft*(1-bodyMix)+sh.lower.soft*bodyMix;
      const amp=Math.pow(u,1.35)*e.physAmp*1.35;
      const softMix=Math.min(1,Math.pow(u,1.2)*e.soft);
      const dx=stiff*(1-softMix)+soft*softMix;
      /* Phase 4e：前发的共享基底权重降到 0——共享发壳的 lower 项在
         neckBottom 以下恒等于 bodyDX（=上衣位移），任何非零权重都会让
         它们与上衣同步（实测相关系数 0.98）。视差通道已独立完成贴合。
         后发保留 0.55 承接"厚发整体一致、零重影"。
         不再加屏幕可见性增益：位移量按物理标定，不做事后放大。 */
      const shareW=(L.hairKind==='frontHair'||L.hairKind==='sideHair'||L.hairKind==='ahoge')?0:0.55;
      const strandDx=sampleHairStrands(x0,y0);
      const appliedX=(dx*shareW+strandDx)*amp;
      /* 诊断留痕：记录本层实际施加到位图坐标的位移（含 amp 调制）。
         这是"用户真正看到的位移"，与内部 dx 读数不是同一量级：
         dx 还要乘 u^1.35 * physAmp * 1.35 才作用到像素。
         注意必须用 Math.max：L._apMax 初值为 undefined，
         写成 `appliedX>L._apMax` 时与 undefined 比较恒为 false，永不赋值。 */
      L._apMax=Math.max(L._apMax||0,Math.abs(appliedX));
      x+=appliedX;
      y+=Math.abs(dx*shareW+strandDx)*amp*0.12;
    }else if(physOn){
      const u=kind==='fh'?Math.min(1,L.su[vi]*tipScale):L.su[vi];
      const amp=Math.pow(u,tipPow)*ampK,softMix=Math.min(1,Math.pow(u,1.2)*softK);
      let dx=0;
      for(let s=0;s<nS;s++){const w=L.sw[vi*nS+s];if(w<0.001)continue;const sp=L.spr[s];dx+=w*(sp.stiff.dx*(1-softMix)+sp.soft.dx*softMix);}
      x+=dx*amp;y+=Math.abs(dx)*amp*0.12;
    }
    o[k]=x;o[k+1]=y;
  }
  // --- body rotation (around bottom center) ---
  if(Math.abs(ab)>1e-4){
    for(let k=0;k<n;k+=2){const rx=o[k]-BP.cx,ry=o[k+1]-BP.cy;o[k]=BP.cx+rx*cb-ry*sb;o[k+1]=BP.cy+rx*sb+ry*cb;}
  }
}
function updateSprings(e,t,dt,wind){
  refreshPartVelocity(e,dt);
  const headDX=(e.angleX*14+e.angleZ*0.07*(NP.cy-FC.y))*FS;
  const bodyDX=e.body*0.028*(BP.cy-NP.cy)*0.35+e.angleX*14*0.16*FS;
  const ptHair=TUNE.physicsTemplates.hair,ptSway=TUNE.physicsTemplates.sway,ptBust=TUNE.physicsTemplates.bust;
  const fh=A.face.y1-A.face.y0;
  // 全局发壳：每个 x 桶维护 upper(跟头)/lower(跟身) 两组弹簧，所有头发层共用。
  for(const b of hairShell){
    const w=wind?(1.8*Math.sin(t*0.8+b.phase)+1.0*Math.sin(t*1.9+b.phase*2.3)):0;
    for(const [key,target] of [['upper',headDX],['lower',bodyDX]]){
      const txv=target+w*FS;
      RT.spring(b[key].stiff,txv,ptHair.stiffK,ptHair.stiffD,dt);
      b[key].stiff.dx=-(b[key].stiff.x-txv)*ptHair.stiffGain;
      RT.spring(b[key].soft,txv,ptHair.softK,ptHair.softD,dt);
      b[key].soft.dx=-(b[key].soft.x-txv)*ptHair.softGain;
    }
  }
  // 逐束差异弹簧：每束按自己的模板刚度/阻尼/相位演化；全局表统一驱动。
  /* Phase 4c：驱动源按类别分开，这是"前发/侧发跟着上衣走"的第二个根因。
     原来所有束的 base 都用 hw=1-smooth((tipY-neckBottom)/(fh*0.25))：
     前发/侧发 tipY 都低于 neckBottom → hw→0 → base 完全等于 bodyDX，
     和上衣（无摆动通道、只有 body 视差）几乎同相。
     现在：前发/侧发以头部运动为主驱动（它们是挂在头上的短发/鬓发），
     后发仍保留"上跟头、下跟身"的长发过渡；并给前发/侧发单独注入
     头部角速度滞后项，换向时明显滞后于头与上衣。 */
  for(const h of hairStrands){
    const T=HAIR_STRAND_TPL[h.kind];
    /* Phase 4e 核心：摆动目标里**不放任何平移项**（不含 headDX/bodyDX）。
       平移贴合已由视差通道（hw/dd 的 x+=hw*FS*angleX...）完成，
       这里只负责"物理感"。目标只由三部分组成：
         ① 惯性：头部/身体的角速度 → 发束反向滞后（换向时甩动）
         ② 重力：发束越长下垂越明显，静止时为常量偏置（已由 grav 归一化）
         ③ 风：idle 时的双频正弦，相位按束错开
       这样前发/侧发在结构上不可能与上衣同步（上衣没有任何摆动通道）。 */
    const velTerm=(h.kind==='frontHair'?partVelAngleX*0.55
      :h.kind==='sideHair'?partVelAngleX*0.95+partVelBody*0.35
      :h.kind==='ahoge'?partVelAngleX*0.40
      :partVelAngleX*0.70+partVelBody*0.25);
    /* 单摆标定：摆幅 A ∝ L（grow），角位移相同时长束端点线位移更大。
       inertia 由角速度反向产生，风由双频正弦产生（相位按束错开），
       重力只提供慢分量偏置。三者都不含平移项 → 与上衣无同步可能。 */
    const inertia=clamp(-velTerm*FS,-2.4,2.4)*h.grow;
    const physGate=clamp((e.physAmp||0)/2,0,1);
    /* 风必须受 physAmp 门控：physAmp=0 是"物理关闭"的语义（静态基准、导出、
       用户关闭物理均走这条路）。若风不门控，静止帧会持续微动，
       既不物理（没有外力却在动），也会破坏静态基准。
       修复：原代码引用了一个从未声明的 `wind` 标识符（仅在 physicsTemplates
       数据表里作为键名出现），求值恒为 undefined → windTerm 恒为 0，
       风从未真正生效，此前测到的"风驱动"全部来自惯性与呼吸残差。
       现改为由用户参数 e.wind 驱动（0~2，默认 1），再乘 physGate。 */
    const windGain=clamp(isFinite(e.wind)?e.wind:1,0,2);
    const windTerm=(windGain>0.001&&physGate>0.001)
      ?windGain*(1.35*Math.sin(t*0.87+h.phase)+0.75*Math.sin(t*2.05+h.phase*2.3)
        +0.40*Math.sin(t*0.31+h.phase*0.7))*physGate
      :0;
    const gravTerm=(e.body||0)*T.grav*0.45;
    const target=(inertia+(windTerm+gravTerm)*FS*1.35)*h.grow;
    const tg=clamp(target,-4.5,4.5);
    const sg=(h.kind==='sideHair'||h.kind==='backHair')?Math.min(T.softGain,SIDE_SOFT_GAIN_CAP):T.softGain;
    /* 输出取弹簧**位置**（跟随目标后的实际位移），不是"误差"。
       原写法 dx=-(x-target)*gain 在稳态恒为 0，会把持续的风/惯性全部抵消，
       这是"风在吹但头发不动"的根因；部件摆锤链（Phase 3/4）已用 sp.x 验证。
       必须限幅：相邻束相位不同，位移梯度过大会把发丝撕成碎片。 */
    RT.spring(h.stiff,tg,T.stiffK,T.stiffD,dt);
    h.stiff.dx=clamp(h.stiff.x*T.stiffGain,-2.2,2.2);
    RT.spring(h.soft,tg,T.softK,T.softD,dt);
    h.soft.dx=clamp(h.soft.x*sg,-1.8,1.8);
    // 诊断留痕：驱动分量，用于判定风/惯性各自贡献
    h.dbg={tg:+tg.toFixed(4),wind:+windTerm.toFixed(4),inertia:+inertia.toFixed(4),
      grav:+gravTerm.toFixed(4),wg:+windGain.toFixed(3),pg:+physGate.toFixed(3)};
  }
  for(const L of layers){
    if(!L.spr)continue;
    const PT=L.phys==='sway'?ptSway:ptHair;
    const base0=L.group==='head'?headDX:bodyDX,windScale=L.phys==='sway'&&L.group!=='head'?2.5:1;
    for(const sp of L.spr){
      // 长发的动态目标也按 tipY 过渡：长发梢跟身体摆，短鬓发仍跟头摆。
      let base=base0;
      if(L.hairFollow){
        const hw=1-smooth((sp.tipY-A.neckBottom)/Math.max(1,fh*0.25));
        base=bodyDX+(headDX-bodyDX)*hw;
      }
      const w=wind?(1.8*Math.sin(t*0.8+sp.phase)+1.0*Math.sin(t*1.9+sp.phase*2.3))*windScale:0;
      const txv=base+w*FS;
      RT.spring(sp.stiff,txv,PT.stiffK,PT.stiffD,dt);sp.stiff.dx=-(sp.stiff.x-txv)*PT.stiffGain;
      RT.spring(sp.soft,txv,PT.softK,PT.softD,dt);sp.soft.dx=-(sp.soft.x-txv)*PT.softGain;
    }
  }
  const bustTgt=(e.breath*3.0-e.angleY*6.0+e.body*4.0)*FS;
  RT.spring(bounce,bustTgt,ptBust.stiffK,ptBust.stiffD,dt);bounce.dy=-(bounce.x-bustTgt)*ptBust.gain;
  // --- Phase 3/4 部件摆锤链 ---
  // 鞭式跟随：根段目标=驱动参数；子段目标=父段位置 × 跟随系数。
  // 输出 dx = 弹簧当前位置 sp.x（跟随目标并收敛），不是与目标之差
  // ——这样 armLSwing=1 时手臂保持摆动姿态，换向时因惯性滞后、过冲后收敛。
  // 段号越大 stiffness/drag 越低（反应慢、收敛慢）→ 鞭式逐段跟随。
  // drive=0 且整链收敛到 0 时 dx 严格为 0，静止基准不变。
  if(partPendulums)for(const key in partPendulums){
    const P=partPendulums[key],c=P.chain,tpl=PART_PHYS_DEFAULT[c.tpl];
    const drive=chainDrive(c,e);
    let parent=0;
    for(let i=0;i<P.seg.length;i++){
      const sp=P.seg[i];
      const target=i===0?drive:parent*(1-tpl.inertia*0.10);
      // stiffness/drag 按模板映射：根段快而稳，梢段慢而飘
      const segF=1-i/Math.max(1,P.seg.length-1)*0.55;  // 1 → 0.45
      const k=70*tpl.stiffness*segF, damping=9*tpl.drag*segF;
      RT.spring(sp,target,k,damping,dt);
      sp.dx=sp.x;
      parent=sp.dx;
    }
  }
}
// Still pose used while editing anchors: handles line up with the drawing.
function restPose(dt){
  const e=Object.assign({},T,{angleX:0,angleY:0,angleZ:0,body:0,eyeX:0,eyeY:0,irisBounceX:1,irisBounceY:1,breath:0,breathHead:0});
  if(anchorPreview==='L')e.eyeOpenL=0;if(anchorPreview==='R')e.eyeOpenR=0;
  updateSprings(e,0,dt,false);
  return e;
}
function animate(now,dt){
  if(anchorMode)return restPose(dt);
  const t=now/1000;
  const tgt=Object.assign({},T);
  const camLive=(auto.cam||OBS_MODE)&&cam.live&&performance.now()-lastTrackingAt<1200;
  if(camLive){
    /* 2026-12-05 修复：导演层已按 parameterRanges 的 ±2.2 输出 agent 动作，
       这里旧版 clamp(±1) 把它砍掉一半以上 → 挥手/点头/侧倾肉眼几乎看不见。
       放宽到与 parameterRanges.angleX/Y/Z = ±2.2 一致（debugPose 实测 B=2 头颈
       错位 23.8px、补底仍连续，B=3.2 才逼近断层，故 ±2.2 是安全区）。 */
    tgt.angleX=clamp(cam.ax,-2.2,2.2);tgt.angleY=clamp(cam.ay,-2.2,2.2);tgt.angleZ=clamp(cam.az,-2.2,2.2);
    tgt.eyeOpenL=Math.min(tgt.eyeOpenL,cam.eL);tgt.eyeOpenR=Math.min(tgt.eyeOpenR,cam.eR);
    tgt.eyeX=clamp(cam.ex,-1,1);tgt.eyeY=clamp(cam.ey,-1,1);
    tgt.mouthOpen=Math.max(tgt.mouthOpen,cam.mo);
    tgt.brow=clamp(tgt.brow+(cam.br||0),-1,1);tgt.mouthForm=clamp(tgt.mouthForm+(cam.mf||0),-1,1);
    /* 2026-12-05 精细神态：导演层新增的嘴角歪斜/双眉角/虹膜缩放，这里落到引擎原生通道。
       deform() 早已有 mouthCAng/browAngL/browAngR/irisScale 的变形代码（零重影，不动原画），
       只是此前导演层从未输出、白名单也没放行，等于四个通道一直空转。 */
    tgt.mouthCAng=clamp(tgt.mouthCAng+(cam.mAng||0),-1,1);
    tgt.browAngL=clamp(tgt.browAngL+(cam.bAL||0),-1,1);
    tgt.browAngR=clamp(tgt.browAngR+(cam.bAR||0),-1,1);
    if(cam.isc!==undefined)tgt.irisScale=clamp(cam.isc,0.6,1.5);
    /* body 双来源：① 头部转角带动（cam.ax*0.25，原有）；② 显式 body 通道
       （音频摇摆节拍/agent 肢体，经 runtime.js 白名单扩展进入）。两者相加裁剪。 */
    tgt.body=clamp(tgt.body+cam.ax*0.25+(cam.body||0),-2.4,2.4);  /* 同放宽：body 实测断层增长最慢，parameterRanges=±2.4 */
    /* 2026-12-05：手臂/手部动作全部停用（重影问题）。
       cam 里即使带了 armYL/armYR/armLSwing/shL..wrR 也不再吸收 → 这些字段
       对渲染完全无影响，手臂保持原画静态姿态。
       表情（ex/ey/mo/br/mf）、头部（ax/ay/az）、身体（body）、口型（mo）不受影响。 */
    // tgt.armYL=...; tgt.armYR=...; tgt.armLSwing=...; tgt.shL=...; （已停用）
  }
  if(!camLive&&auto.mouse&&mouse.in){tgt.angleX=clamp(mouse.x*0.9,-1,1);tgt.angleY=clamp(-mouse.y*0.7,-1,1);tgt.eyeX=clamp(mouse.x*1.2,-1,1);tgt.eyeY=clamp(-mouse.y*0.8,-1,1);}
  if(auto.idle&&!camLive){
    tgt.angleX+=0.13*Math.sin(t*0.42)+0.05*Math.sin(t*1.13);
    tgt.angleY+=0.08*Math.sin(t*0.31+1.7);
    tgt.angleZ+=0.07*Math.sin(t*0.23+0.5);
    tgt.body+=0.10*Math.sin(t*0.19+2.1);
  }
  if(auto.rand&&!camLive){
    if(now>nextRnd){nextRnd=now+1400+Math.random()*2600;
      rnd.ax=(Math.random()*2-1)*0.55;rnd.ay=(Math.random()*2-1)*0.40;rnd.az=(Math.random()*2-1)*0.35;
      rnd.bd=(Math.random()*2-1)*0.30;rnd.ex=(Math.random()*2-1)*0.60;rnd.ey=(Math.random()*2-1)*0.35;}
    tgt.angleX=clamp(tgt.angleX+rnd.ax,-1,1);tgt.angleY=clamp(tgt.angleY+rnd.ay,-1,1);
    tgt.angleZ=clamp(tgt.angleZ+rnd.az,-1,1);tgt.body=clamp(tgt.body+rnd.bd,-1,1);
    tgt.eyeX=clamp(tgt.eyeX+rnd.ex,-1,1);tgt.eyeY=clamp(tgt.eyeY+rnd.ey,-1,1);
  }
  const remoteMicLive=OBS_MODE&&performance.now()-remoteMicAt<500;
  if(auto.talk&&!camLive&&!auto.mic&&!remoteMicLive&&!activePreset){
    if(now>nextTalkState){talkOn=!talkOn;nextTalkState=now+(talkOn?1200+Math.random()*2200:600+Math.random()*1800);}
    if(talkOn&&now>nextSyl){nextSyl=now+70+Math.random()*110;talkTgt=Math.random()<0.25?0.04:0.25+Math.random()*0.75;}
    if(!talkOn)talkTgt=0;
    talkV+=(talkTgt-talkV)*Math.min(1,dt*22);
    tgt.mouthOpen=Math.max(tgt.mouthOpen,talkV);
  }
  if(auto.blink&&!camLive&&!activePreset){
    if(blinkT<0&&now>nextBlink){blinkT=0;blinkBounceStarted=false;blinkVariant=hasEyeClose2&&Math.random()<0.2?2:1;nextBlink=now+1600+Math.random()*3800;if(Math.random()<0.18)nextBlink=now+280;}
    if(blinkT>=0){blinkT+=dt;
      const d=blinkT,hold=blinkVariant===2?3.4:0.34;let v;
      if(d<0.08)v=1-d/0.08;else if(d<0.08+hold)v=0;else if(d<0.24+hold){
        v=(d-0.08-hold)/0.16;
        if(!blinkBounceStarted&&v>0.12){blinkBounceStarted=true;irisBounceT=0;}
      }else{v=1;blinkT=-1;}
      tgt.eyeOpenL=Math.min(tgt.eyeOpenL,v);tgt.eyeOpenR=Math.min(tgt.eyeOpenR,v);
    }
  }
  if(irisBounceT>=0){irisBounceT+=dt;if(irisBounceT>0.52)irisBounceT=-1;}
  if(auto.mic&&mic.active)tgt.mouthOpen=Math.max(tgt.mouthOpen,micLevel);
  if(remoteMicLive)tgt.mouthOpen=Math.max(tgt.mouthOpen,remoteMic);
  const kSmooth=1-Math.exp(-dt*14);
  /* 诊断注入：debugPose() 写入 T.__diagOverride，在此处覆盖 tgt。
     必须在这里（cur 平滑之前）注入，否则每帧 `cur+=（tgt-cur)*k` 会把注入值拉回 T。
     无注入时是空对象，零开销、正常路径完全不变。 */
  if(T.__diagOverride)for(const k in T.__diagOverride){const v=T.__diagOverride[k];if(k in tgt&&isFinite(v))tgt[k]=v;}
  for(const k in cur){tgt[k]=RT.clamp(tgt[k],...parameterRanges[k]);cur[k]+=(tgt[k]-cur[k])*kSmooth;}
  const e=Object.assign({},cur);
  e.irisBounceX=1;e.irisBounceY=1;
  if(irisBounceT>=0){
    const p=irisBounceT/0.52,damp=Math.exp(-2.2*p);
    const scale=1+0.18*Math.sin(p*Math.PI*4.0)*damp,squash=0.10*Math.sin(p*Math.PI*4.0+Math.PI/2)*damp;
    e.irisBounceX=scale*(1+squash);e.irisBounceY=scale*(1-squash);
  }
  camPhysScale+=((camLive?0.5:1)-camPhysScale)*Math.min(1,dt*4);   // calmer hair while tracking
  e.physAmp*=camPhysScale;e.soft*=camPhysScale;e.fhAmp*=camPhysScale;e.fhSoft*=camPhysScale;
  e.breath=0.5+0.5*Math.sin(t*2*Math.PI/3.4);
  e.breathHead=0.5+0.5*Math.sin(t*2*Math.PI/3.4-0.6);   // head follows chest with a lag
  updateSprings(e,t,dt,auto.idle);
  return e;
}

// ---------- render loop ----------
function render(e){
  /* 2026-12-05：手臂三段 FK 已停用（重影问题，用户决定放弃手臂动作）。
     armFK 保持 null → deform 里 armSeg 分支永不命中 → handwear 顶点零旋转。
     表情/头部/身体/呼吸/发丝/裙摆/挂件/口型全部不受影响。
     需要重新启用时见 handshapes/ARM_HAND_INTEGRATION.md。 */
  // armFK=computeArmFK(e);   // ← 停用：恢复此行即可重新启用三段关节
  const alt={L:false,R:false};
  for(const L of layers)if(L.fade==='eyeClose2'&&L.side&&L.visible&&L.opacity>0)alt[L.side]=true;
  const items=[],masks=[];
  for(const L of layers){
    const isMask=L.bn==='eyewhite'&&!!L.side;
    const alpha=L.visible?fadeAlpha(L,e,alt)*L.opacity:0;
    if(alpha<0.004&&!isMask)continue;
    deform(L,e);renderer.positions(L,L.cur);
    // 三角形按逐顶点深度排序：能力已实现于 renderer.sortedIndices，默认关闭。
    // 原因：B 线用 WebGL 单次 drawElements + 预乘 alpha 混合，重排索引会改变
    // 半透明边缘的混合次序而破碎；成熟 rig 能做是因为它用 Canvas2D 逐三角
    // clip+drawImage（每个三角是独立绘制调用）。保留开关供后续换渲染路径时启用。
    if(L.vdepth)renderer.sortedIndices(L,L.idxBase,L.idxSorted,!!TUNE.depthTuning.layerDepthSort);
    if(isMask)masks.push({L,side:L.side});
    if(alpha>=0.004)items.push({L,alpha,clip:L.bn==='irides'&&L.side?L.side:null});
  }
  const frame={width:CW,height:CH,background:exportBackground(),masks:maskFailed?[]:masks,items};
  try{renderer.draw(frame);}
  catch(err){
    if(maskFailed)throw err;
    maskFailed=true;status(err.message+'（瞳の切り抜きを無効にしました）',true);
    frame.masks=[];renderer.draw(frame);
  }
}
let maskFailed=false;
let last=performance.now(),simulationTime=last,fpsN=0,fpsT=last;
function tick(now){
  requestAnimationFrame(tick);
  const dt=Math.max(0,Math.min(0.05,(now-last)/1000));last=now;
  if(!OBS_MODE)updateMeter(now);
  if(!layers.length||!A||contextLost)return;
  if(anchorMode||!paused||!lastFrame){simulationTime+=dt*1000;lastFrame=animate(simulationTime,dt);dirty=true;}
  if(dirty||capturePending||(recorder&&recorder.active)){render(lastFrame);dirty=false;}
  if(capturePending){
    capturePending=false;
    cv.toBlob(blob=>{if(blob){download(blob,baseFileName()+'.png');status('PNGを書き出しました（'+CW+' × '+CH+'px'+(prefs.exportBg==='transparent'?'・透過':'')+'）');}else status('PNGを書き出せませんでした',true);},'image/png');
    invalidate();
  }
  fpsN++;if(now-fpsT>500){$('fps').textContent=Math.round(fpsN*1000/(now-fpsT))+' fps';fpsN=0;fpsT=now;}
}
cv.addEventListener('webglcontextlost',ev=>{ev.preventDefault();contextLost=true;capturePending=false;recorder?.cancel();status('描画が一時停止しました。復旧を待っています',true);});
cv.addEventListener('webglcontextrestored',()=>{
  try{
    const saved=currentRig?settingsSnapshot():null;layers=[];renderer.init();contextLost=false;
    if(currentRig){applyRig(currentRig);applySettings(saved);}
    status('描画を復旧しました');
  }catch(err){contextLost=true;status('描画の復旧に失敗しました。ページを再読み込みしてください',true);}
});
window.addEventListener('pagehide',()=>{mic.stop(true);camera.stop(true);liveTicker?.stop();liveTicker=null;sync.close();cancelLoad();recorder?.cancel();});

// Microphone sampling and the OBS relay run on a worker-driven ticker so they
// continue while the editor window is covered by OBS (rAF stops then).
let liveTicker=null;
function updateLiveTicker(){
  const need=!OBS_MODE&&(auto.cam||auto.mic);
  if(need&&!liveTicker)liveTicker=window.RigDevices.createTicker(20,()=>{
    micLevel=auto.mic&&mic.active?mic.sample(prefs.micGain,prefs.micGate):0;
    if(auto.cam||auto.mic)sync.publishTracking(liveTracking());
  });
  else if(!need&&liveTicker){liveTicker.stop();liveTicker=null;micLevel=0;}
}

// Read-only diagnostics for automated tests and bug reports.
Object.defineProperty(window,'Anime25D',{value:Object.freeze({version:APP_VERSION,state(){
  return {modelId,modelName,layers:layers.length,paused,anchorMode,activePreset,background,unsaved,
    anchors:JSON.parse(JSON.stringify(anchorOffsets)),params:Object.assign({},cur),auto:Object.assign({},auto),
    partPendulums:partPendulums?Object.fromEntries(Object.entries(partPendulums).map(([k,v])=>[k,v.seg.map(s=>+s.dx.toFixed(4))])):null,
    hairStrands:hairStrands.map(h=>({kind:h.kind,x:Math.round(h.x),idx:h.idx,
      rootY:Math.round(h.rootY),tipY:Math.round(h.tipY),
      len:Math.round(h.tipY-h.rootY),grow:+h.grow.toFixed(3),srcBn:h.srcBn,
      stiff:+h.stiff.dx.toFixed(4),soft:+h.soft.dx.toFixed(4),dbg:h.dbg||null})),
    hairGeom:{rootY:Math.round(hairRootY),tipY:Math.round(hairTipY),
      faceY0:Math.round(A.face.y0),faceY1:Math.round(A.face.y1),neckBottom:Math.round(A.neckBottom),
      /* applied：本层实际施加到位图坐标的最大水平位移（含 amp 调制）。
         这才是屏幕可见位移；hairStrands 的 dx 只是弹簧读数。 */
      applied:layers.filter(L=>L.hairFollow).map(L=>({bn:L.bn,ap:+(L._apMax||0).toFixed(3)})),
      layers:layers.filter(L=>L.hairFollow).map(L=>({name:L.name,bn:L.bn,top:Math.round(L.y),
        bottom:Math.round(L.y+L.h),uTop:+(((L.y-hairRootY)/Math.max(1,hairTipY-hairRootY))).toFixed(3),
        uBottom:+(((L.y+L.h-hairRootY)/Math.max(1,hairTipY-hairRootY))).toFixed(3)}))},
    cam:Object.assign({},cam),camLive:cam.live&&performance.now()-lastTrackingAt<1200,calibrated:!!prefs.calibration,
    view:Object.assign({},view),obs:sync.status,recording:!!(recorder&&recorder.active)};
},debugBacking(visible){
  // 诊断专用：切换补底层可见性，用于透明洞/重影对照验收。不影响导出与正常运行。
  for(const L of layers)if(L.backing)L.visible=!!visible;
  invalidate();
},/* 像素级命中判定（2026-12-03）：给桌宠透明窗判定"光标是否真的落在角色上"。
     viewport 是 fit 后的方形舞台，但角色只占其中一部分；若按矩形命中，
     舞台四角的大片透明区也会接管鼠标，干扰用户在桌面其他区域的操控。
     这里遍历可见层（含 backing 补底，避免发丝细缝穿透），按 alphaMap 判定。
       入参 (x,y) 为位图坐标；桌宠页需按 cv 的 rect 与 width 换算。
       返回 true 表示该像素处角色有实际内容。
     f×f 块最大值掩膜会把发丝边缘略微放大，故命中区比真实像素宽容约 f/2，
     这对点击/拖动是期望的（细发丝也点得到），但远小于整个方形舞台。 */
hitTestPixel(x,y){
  for(const L of layers){
    if(!L.visible||L.hidden)continue;
    if(x<L.x||x>L.x+L.w||y<L.y||y>L.y+L.h)continue;
    if(layerAlphaAt(L,x,y)>12)return true;
  }
  return false;
},debugHairProbe(points){
  /* 诊断专用：在指定 (x,y) 上直接读出头发位移的各分量，
     用于验证"前发/侧发/后发/上衣"是否走了不同的物理通道。
     kind 返回**该点采样权重最大的发束类别**（不是层的类别）——
     一个层（如 back hair）横跨整个画布，按层判类会把侧发误报成后发。 */
  if(!A)return null;
  return points.map(p=>{
    const sh=sampleHairShell(p.x);
    const strandDx=sampleHairStrands(p.x,p.y)||0;
    // 找权重最大的发束，反映该点真正由谁驱动
    let dom=null,domW=0;
    for(const h of hairStrands){
      const sigma=Math.max(6,(h.tipY-h.rootY)*0.055);
      const wx=Math.exp(-Math.pow((p.x-h.x)/sigma,2));
      const u=clamp((p.y-h.rootY)/Math.max(1,h.tipY-h.rootY),0,1);
      const w=wx*(0.30+0.70*u);
      if(w>domW){domW=w;dom=h;}
    }
    // 找最上层命中层。必须用**像素 alpha** 判定，不能只看 bbox：
    // back hair 的 bbox 横跨整个画布，若只按 bbox 取最上层，x=850 处会
    // 误判成前发（前发 z 更高但该点未必有像素），探针读数与真实渲染不符。
    let hit=null;
    for(const L of layers){
      if(!L.hairFollow||L.backing)continue;
      if(p.x<L.x||p.x>L.x+L.w||p.y<L.y||p.y>L.y+L.h)continue;
      if(!layerAlphaAt(L,p.x,p.y))continue;
      if(!hit||L.z>hit.z)hit=L;
    }
    const shareW=hit?((hit.hairKind==='frontHair'||hit.hairKind==='sideHair'||hit.hairKind==='ahoge')?0.25:1.0):0;
    let amp=0,u=0;
    if(hit){u=smooth((p.y-hit.y)/Math.max(1,hit.h));amp=Math.pow(u,1.35)*2*1.35;}
    return {x:p.x,y:p.y,kind:dom?dom.kind:null,layer:hit?hit.name:null,domX:dom?dom.x:null,
      shell:sh?{upper:+sh.upper.stiff.toFixed(3),lower:+sh.lower.stiff.toFixed(3)}:null,
      strand:+strandDx.toFixed(3),u:+u.toFixed(3),amp:+amp.toFixed(3),shareW,
      applied:+((sh?sh.upper.stiff:0)*shareW+strandDx)*amp.toFixed(3)};
  });
},debugPose(values){
  // 诊断专用：注入一组参数用于逐姿态验收。正常运行不调用。
  // 注意：不能设 paused=true —— tick() 里 `if(anchorMode||!paused||!lastFrame)` 一旦
  // paused 为真且 lastFrame 存在就不再调用 animate()，而 lastFrame 是 render() 需要的
  // 完整帧（含 items/masks）。早先版本把它替换成 Object.assign({},cur) 导致 items 缺失、
  // 整帧不绘制（截图全为背景）= 测量假阳性。这里改为：只覆写 cur，保持动画运行，
  // 让下一帧 animate() 自然带入注入值。
  for(const [k,v] of Object.entries(values))if(k in cur&&isFinite(v))cur[k]=v;
  T.__diagOverride=Object.assign({},values);
  dirty=true;invalidate();
},debugPoseRelease(){
  // 解除诊断注入，恢复正常跟随。
  delete T.__diagOverride;dirty=true;invalidate();
},debugVertexRange(bn){
  /* 诊断专用：返回某头发层顶点缓冲（L.cur）当前的水平范围。
     这是 deform() 的**最终输出顶点**，等价于用户看到的像素位置，
     但不受渲染抗锯齿/抗噪门限干扰 —— 屏幕截图测像素差异率会被
     噪声底污染（实测物理全关时前发仍有 14% 的差异率），
     直接读顶点才能得到真实的位移幅度。 */
  const L=layers.find(x=>x.bn===bn&&!x.backing)||layers.find(x=>x.bn===bn);
  if(!L||!L.cur)return null;
  let mn=Infinity,mx=-Infinity,sx=0,n=0;
  for(let i=0;i<L.cur.length;i+=2){
    const v=L.cur[i];
    if(!isFinite(v))continue;
    if(v<mn)mn=v;if(v>mx)mx=v;sx+=v;n++;
  }
  return n?{bn:L.name,min:+mn.toFixed(3),max:+mx.toFixed(3),cx:+(sx/n).toFixed(3),n}:null;
}})});

// ---------- start ----------
if(OBS_MODE){
  auto.cam=true;
  sync.listen();
  (async()=>{
    await sync.ready;
    if(sync.status.relay&&sync.status.serverModel){await loadFromRelay(sync.status.serverModel.id);if(layers.length||relayLoadingId)return;}
    if(layers.length||relayLoadingId)return;   // a model arrived from the editor meanwhile
    const path=RT.safeRelativePath(QUERY.get('model')||'','.psd');
    if(path)await loadModel(fetchSource(path),path.split('/').pop(),{relay:false});
    else await loadSample('B');
  })();
}else{
  sync.startPolling();
  if(CAMERA_MODE)setAuto('cam',true);
}
requestAnimationFrame(tick);
})();
