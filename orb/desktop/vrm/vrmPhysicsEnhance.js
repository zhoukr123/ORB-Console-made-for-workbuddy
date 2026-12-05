/**
 * VRM 物理增强（前沿做法：应用侧按 humanoid 骨骼补碰撞体）
 *
 * 问题：VRM spring bone 碰撞是单向的——collider 推开发丝/裙摆，但模型只带
 * 头/胸/肩/腰/腿 collider，手部没有。手经过头发时发丝检测不到手，直接穿过。
 * 解法：运行时给双手+前臂+小臂挂胶囊 collider，加入所有头发/裙摆 spring 的
 * colliderGroups。这样手一动，发丝被 collider 推开，产生真实形变。
 *
 * 同时提供 idle A-pose：VRM rest 必须是 T-pose 才能正确重定向 VRMA，
 * 但展示基准态可为 A-pose——idle 时给 upperArm 施加下垂旋转，动作播放时淡出。
 */
import * as THREE from 'three';
import {
  VRMSpringBoneCollider,
  VRMSpringBoneColliderShapeCapsule,
  VRMSpringBoneColliderShapeSphere,
} from '@pixiv/three-vrm';

const V = (x, y, z) => new THREE.Vector3(x, y, z);

/**
 * 给 vrm 补手部/手臂碰撞体，并加入物理 spring 的碰撞组。
 * @param {object} vrm three-vrm 实例
 * @param {object} opt { handRadius, armRadius, headHairOnly }
 */
export function enhanceHandColliders(vrm, opt = {}) {
  const result = { added: 0, groups: 0, skipped: false };
  try {
    const mgr = vrm.springBoneManager;
    if (!mgr) { result.skipped = true; return result; }
    const humanoid = vrm.humanoid;
    if (!humanoid) { result.skipped = true; return result; }

    // 收集要挂 collider 的骨：手 + 前臂（左右）
    const targets = [
      ['leftHand',  opt.handRadius || 0.045, 'hand'],
      ['rightHand', opt.handRadius || 0.045, 'hand'],
      ['leftLowerArm',  opt.armRadius || 0.040, 'arm'],
      ['rightLowerArm', opt.armRadius || 0.040, 'arm'],
      ['leftUpperArm',  opt.armRadius || 0.042, 'arm'],
      ['rightUpperArm', opt.armRadius || 0.042, 'arm'],
    ];
    const newColliders = [];
    for (const [boneName, radius, kind] of targets) {
      const bone = humanoid.getRawBoneNode(boneName);
      if (!bone) continue;
      // 胶囊：从 bone 原点到其 local +Y 末端（骨骼方向），半径覆盖手/臂粗细
      const len = kind === 'hand' ? 0.055 : 0.10;
      const shape = new VRMSpringBoneColliderShapeCapsule({
        offset: V(0, -len * 0.5, 0),
        tail: V(0, len * 0.5, 0),
        radius,
      });
      const col = new VRMSpringBoneCollider(shape);
      bone.add(col);           // 挂在骨上，随骨骼移动
      col.updateWorldMatrix(true, false);
      newColliders.push(col);
      result.added++;
    }
    if (!newColliders.length) { result.skipped = true; return result; }

    // 遍历所有 spring joint，把新 collider 追加到它们的 colliderGroups
    // 用 Set 去重；每个 joint 的 colliderGroups 是数组
    const joints = mgr.joints;
    // v43修复：挂件类 spring（布偶/包/珠子/链子/蝴蝶结）不加入手臂碰撞体。
    // 待机时手臂下垂到腰侧，半径0.04-0.045m的手臂胶囊会顶住这些小挂件
    // （hitRadius仅0.012-0.03m），spring每帧反复推挤→抽搐折线。
    // 手臂碰撞体只用于头发/裙摆的"手拨开发丝"效果。
    const isAccessory = (joint) => {
      let node = joint.bone || joint.node;
      const nm = (node && node.name) || '';
      return /plush|bag|bead|chain|bow/i.test(nm);
    };
    joints.forEach((joint) => {
      if (!joint.colliderGroups) joint.colliderGroups = [];
      if (isAccessory(joint)) return;   // 挂件跳过手臂碰撞体
      for (const col of newColliders) {
        // 找或建一个包含该 col 的 group
        let grp = joint.colliderGroups.find((g) => g.colliders && g.colliders.includes(col));
        if (!grp) {
          // 复用 joint 已有的第一个 group（把 col 追加进去），避免新建 group 影响 helper
          grp = joint.colliderGroups[0];
          if (grp && grp.colliders) {
            grp.colliders.push(col);
          }
        }
      }
    });
    result.groups = newColliders.length;
    return result;
  } catch (e) {
    result.error = String(e && e.message || e);
    return result;
  }
}

/**
 * idle A-pose：返回每帧应用到 upperArm 的旋转量。
 * amount 0=纯 T（VRM rest），1=完全 A（手臂下垂约 58°）。
 * 用 damping 平滑，避免动作切换时跳变。
 */
export function createIdleAPose(vrm) {
  const st = { amount: 0, target: 0, enabled: true };
  const upperArms = {};
  try {
    for (const nm of ['leftUpperArm', 'rightUpperArm']) {
      upperArms[nm] = vrm.humanoid.getRawBoneNode(nm);
    }
  } catch (e) {}
  // 记录 rest：四元数 + 世界矩阵（用矩阵法避免局部四元数变成扭转）
  const restQ = {};
  const restMat = {};
  for (const nm in upperArms) {
    const b = upperArms[nm];
    if (!b) continue;
    restQ[nm] = b.quaternion.clone();
    restMat[nm] = b.matrix.clone();
  }

  st.update = (dt, idleWeight) => {
    if (!st.enabled) return;
    // idleWeight: 1=完全待机(应用A-pose), 0=正在播动作(回T让VRMA驱动)
    st.target = idleWeight;
    st.amount += (st.target - st.amount) * Math.min(1, dt * 6);
    const a = st.amount;
    if (a < 0.005) {
      // 完全回 T：恢复 rest（动作由 VRMA 驱动）
      for (const nm in upperArms) {
        const b = upperArms[nm];
        if (b && restQ[nm]) b.quaternion.copy(restQ[nm]);
      }
      return;
    }
    const deg = 58 * a;
    for (const nm in upperArms) {
      const b = upperArms[nm];
      if (!b || !restQ[nm]) continue;
      // 骨骼局部+Y沿世界±X(手臂外展方向)。下垂=绕世界Z轴把±X转到-Y。
      // 在骨骼局部空间施加等价格：先用 rest 四元数求局部空间里的世界Z轴，再绕它转。
      const rest = restQ[nm];
      const worldZ = V(0, 0, 1).applyQuaternion(rest.clone().invert());
      // left(+X)绕Z负角→下垂；right(-X)绕Z正角→下垂
      const sign = nm === 'leftUpperArm' ? -1 : 1;
      const qLocal = new THREE.Quaternion().setFromAxisAngle(worldZ, THREE.MathUtils.degToRad(deg * sign));
      b.quaternion.copy(rest).multiply(qLocal);
    }
  };
  return st;
}

export default { enhanceHandColliders, createIdleAPose };
