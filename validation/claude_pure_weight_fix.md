# 小克下巴/发丝/袖口修复与干净坐姿（纯权重路线）

## 1. 背景与路线修正

原模型（`02_Claude_V3.vrm`，SHA-256 `68d45e31…`）静态外观良好，但存在局部蒙皮错绑：下巴/下唇前下方顶点混入 `neck`/`spine2` 权重，在颈部弯曲或转头时被向下拉成尖锥；部分发丝与袖口混入手臂/躯干权重，产生拉扯。旧方案用"后蒙皮 PBD 裙摆 + 几何抬升 + 肩骨位移 + 50° 折颈"去掩盖，副作用严重（发丝翼片/白针、裙摆撕裂、姿态与 `human.update()` 互踩）。

本次从**原始 VRM 字节**重做，只做两件事：

1. **纯蒙皮权重修复**（`src/claude-rig-weights.ts` + `src/claude-fix.ts`）：只改写主 `SkinnedMesh` 的 `skinIndex` / `skinWeight`，不读写 `POSITION`/`NORMAL`/`UV`/morph，不移动骨骼枢轴、绑定矩阵或 `boneInverses`，不新增顶点位移属性或 PBD 后处理。原始 `.vrm` 文件字节保持不变。
2. **干净归一化骨骼坐姿**（`src/claude-pose.ts`）：只驱动 VRM 1.0 normalized humanoid 骨骼与根节点摆位，结束调用一次 `human.update()`；不折颈 50°、不做 raw 肩骨位移、不挂裙摆 PBD/扶手碰撞后处理，裙摆随原生蒙皮自然形变。

## 2. 权重修复具体内容

- 下巴/下唇前下方 85 个顶点（`|dx|≤1.8cm`、`hy∈[0.2,1.8]cm`、`hz≥6.9cm`，头骨原点系）的 `neck`/`spine2` 权重按单向约束收敛到 `head`：Head 平均 `0.7417 → 1.0000`，最低 `0.99958`。
- 表情 morph 面部 1497 个顶点的非 `head` 权重归一到 `head`：`0.9962 → 0.9998`；morph 几何本身不变。
- 发丝：仅对同时满足橙红发色贴图采样、内肩发区空间包络与手臂权重的顶点收敛手臂绑定；外展的 T-pose 侧发锁保留原手臂绑定，避免被头骨带成横向翼片；包络平滑限定在短边三角邻接内，不跨越长三角形渗漏到衣领/裙腰。发丝手臂权重 `0.6662 → 0.4089`，内肩发区 `0.0710 → 0.0078`，`creamSleeveTouched = 0`。
- 袖口：清除上臂/前臂袖口中混入的 `spine`/`neck`/`hips` 错配权重。
- 结果：修改 624 个顶点，移除手臂错绑权重 228.83；二次运行修改 0 顶点（幂等）。

## 3. 验证结果（本机真实 VRM / 真实 SkinnedMesh）

| 检查 | 结果 |
| --- | --- |
| 原 VRM 文件 SHA-256 / 字节 | 不变（`68d45e31…`） |
| `POSITION` / `NORMAL` / `UV` / morph / `boneInverses` 字节 | 全部一致 |
| 下巴平均下垂（type 干净坐姿） | `0.210 cm → 0.000 cm` |
| 下巴平均下垂（sit 干净坐姿） | `0.057 cm → 0.000 cm` |
| 头部转 ±31° 下巴平均下垂（type 基线 → 修复） | `0.277 / 0.274 cm → 0.000 cm`（最大 `0.518 cm → 0`） |
| `human.update()` 幂等（再次同步后蒙皮顶点最大差） | `< 1e-4 m`（姿态求解器自身实测 `0.0000000`） |
| 坐姿：鞋底贴地 / 指尖落键 / `ikErrorMax` / 颈头折角 | 全部通过（`ikErrorMax < 0.02 m`，折角 `< 25°`） |
| 每帧姿态更新中位数（Node 24 / Termux 4 核；优化前约 12.7 ms） | `type` 4.75 ms / `sit` 4.29 ms |
| `node --test tests/claude_weights_only.test.mjs` | 6/6 通过（含只改权重字节、幂等、姿态下无爆炸长边） |
| `npm run test:claude:mesh` | 通过（`validation/claude_mesh_regression_latest.json`） |
| `npm run test:vitality` | 10/10 通过 |

纯权重修复的 A/B 渲染证据（左=原始权重，右=纯权重修复；均在原始骨骼位置上渲染，未移动任何骨骼）：

![原始权重 vs 纯权重：avType 与坐姿前后/侧面/背面](screenshots/claude-pure-weight-01-avtype-desk-hair.png)

![肩部 3/4、侧脸下巴、转头 ±31°](screenshots/claude-pure-weight-02-shoulder-chin-headturn.png)

![袖口近景与下巴正面近景](screenshots/claude-pure-weight-03-cuff-face-detail.png)

## 4. 旧方案撤除内容

- 移除内置小克的 `createClaudeSkirtCorrection`（后蒙皮 PBD 裙摆/扶手碰撞）、`createNedoClothDriver` sidecar 启动与 `aClaudePoseDelta` 位移属性挂载。
- 移除 `createClaudePoseRig` 专用 50° 折颈、raw 肩骨位移与 `createDeskPose` 旧 profile；`src/claude-skirt.ts`、`src/nedo-cloth.ts` 与 `src/workpose.ts` 源码保留以兼容历史归档，但办公室入口不再加载它们。
- `README.md`、`NOTICE-CLAUDE.txt` 已按实际修改更新；`CLAUDE-SITFIX-REPORT.md` 顶部标注为历史记录。

## 5. 浏览器端到端测试说明

本机（Termux/Android，无 Chromium/Playwright）无法运行 `tests/offline_acceptance.py` 套件 1–6；已运行并通过纯静态套件 0（含发行 ZIP、源码 ZIP、许可关键字、内嵌 VRM SHA 校验）。套件 5/6 中与小克修复相关的断言已同步更新为纯权重架构（零几何抬升、无 PBD 位移属性、下巴 Head 权重、坐姿与侧视投影），待在带 Chromium 的环境复跑。离线单文件 `dist/portable/office.html` 已重建并内嵌原始 VRM（SHA 校验通过）。

## 6. 许可与署名

- 小克模型 CC BY-NC-SA 4.0：角色设计 ZipZipPipe，3D 模型 ApprenTice，VRM 转制 VA 项目贡献者；本次运行时权重与姿态改编已在 `NOTICE-CLAUDE.txt` 与 `README.md` 注明，原始 `.vrm` 字节未分发修改版。
- 活力动作素材：Overte/Hanami 派生的 Apache-2.0 动作与 founden-bot 的 CC0 动作，逐文件来源与修改说明见 `NOTICE-MOTIONS.txt`。
- 代码与模型许可严格分离，不混用。
