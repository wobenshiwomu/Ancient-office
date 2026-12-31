# 动作系统审计与 Gemini 猫猫工位修复

## 当前实现

- `src/studio/avatars.ts` 使用 VRM normalized humanoid bones 做程序化动作。已经覆盖 8 个通用角色的 `idle/sit/type/walk/wave/search/wait/error/completed`。
- `src/behavior.ts` 提供无计时器的行为状态机，`src/behavior-director.ts` 负责动作标签、目标和边界事件。显式动作、移动状态和交互目标有稳定的优先级。
- 当前通用 VRM 预览没有接入 `THREE.AnimationMixer`。动作由每帧骨骼目标生成，角色切换能工作，但 `sit/type/search/error` 之间仍不是完整的 clip cross-fade。
- `DeskPose` 目前只负责 `sit/type`。`search/wait/error/completed` 会保留动作轮廓，但不会把手重新约束到键盘或鼠标目标。

## Gemini 猫猫的实际问题与修复

原始包围盒和骨骼测量显示 Gemini 模型的 neutral pose 是站立姿态。模型在当前缩放下大致为 `y=[-0.719, 0.726]`，hips 约 `0.161`，head 约 `0.460`，桌面原来位于 `y=0.32`，所以桌板会穿过髋部和下躯干。

已在 `src/gemini-demo-page.ts` 做局部修复：

- 工位整体下移 `0.16`，让桌面落到髋部线。
- 所有非协作状态加入坐姿下肢折叠，左右大腿约 `-1.38`，小腿约 `1.38`。
- 角色根节点抬到约 `0.12`，避免坐姿下沉。
- 工作、搜索和等待状态用基于骨骼父级坐标的 aim 约束，把双手落到键盘区域。
- 显示器移到角色右侧，避免遮住脸和右臂。

验证截图：

- `/workspace/gemini-cat-working-fixed.png`
- `/workspace/gemini-cat-after-seat.png`

## GitHub 模板调研

### `norio/vrm-game-starter`

[仓库](https://github.com/norio/vrm-game-starter) 使用 `AnimationMixer`、动作 Map、`crossFadeFrom` 和 one-shot finished 事件，并有 VRM 1.0/0.x 重定向器。代码是 MIT。它适合借鉴状态播放和 cross-fade。示例仓库里的 VRoid 和 Quaternius 动画资产仍需单独审查，不能直接当作项目资产发布。

### `nirholas/three-ws-retarget`

[仓库](https://github.com/nirholas/three-ws-retarget) 提供 Mixamo/VRM canonical retarget、`crossfadeTo`、upper-body overlay 和 one-shot 播放，代码是 Apache-2.0。GitHub 仓库是 generated mirror，不能独立构建。它默认遍历 raw skeleton，而当前项目使用 normalized bones 再调用 `vrm.update()`，直接接入会被 normalized-to-raw 同步覆盖，需要额外桥接，当前不直接引入。

### `tk256ailab/vrm-viewer`

[仓库](https://github.com/tk256ailab/vrm-viewer) 适合 VRMA 加载和 `AnimationMixer` cross-fade，代码是 MIT。它没有当前项目需要的行为状态机和上半身分层，示例 VRM/VRMA 资产也要单独核对授权。

### 结论

现阶段不把第三方模板整包搬进来。当前项目的 normalized pose、桌面 IK、VRM `update()` 和 spring bone 顺序需要先统一，否则外部 mixer 会互相覆盖。下一步若要升级动作质量，优先抽取 `norio` 的状态播放模式，再为 normalized bones 加一个小型 clip adapter，保持更新顺序为：基础动作 → 桌面 IK → 头部/表情叠加 → 单次 `vrm.update()` → spring bones。

## 已执行验证

- `npx tsc --noEmit` 通过。
- `tests/gemini-cat-demo.test.mjs` 3/3 通过。
- `tests/behavior-director.test.mjs` 5/5 通过。
- 之前的 8 角色 × 9 动作有限值批测通过。
- 浏览器视觉验收已确认 Gemini 工作态双手在键盘上，协作态仍显示导航路径。

仍需注意，所有大型 VRM 的完整软件渲染批量截图在当前环境很慢，因此没有把未完成的全量浏览器运行宣称为通过。
