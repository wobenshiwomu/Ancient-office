# 小克网格回归最新结果（纯权重 + 干净坐姿）

执行命令 `npm run test:claude:mesh`，结果通过。

- 原始 VRM SHA-256 `68d45e31d4537fab19872629b2363b9971a7461e77d6a0c432fda4a5ea2a2f0c`，原文件保持不变；主 SkinnedMesh 的 `POSITION` 字节未改动。
- 架构：原始 VRM 纯 `skinIndex`/`skinWeight` 修复 + 干净归一化骨骼坐姿；无 `aClaudePoseDelta`、无几何抬升、无骨骼枢轴/绑定矩阵改动、无 50° 折颈与 raw 肩骨位移。
- 权重修复（`fixBuiltinClaude`）：修改 624 个顶点，移除手臂错绑权重 228.83；下巴/下唇 85 点 Head 权重平均 `0.7417 → 1.0000`（最低 `0.99958`）；发丝手臂权重 `0.6662 → 0.4089`（内肩发区 `0.0710 → 0.0078`）；`creamSleeveTouched = 0`；表情 morph 面 1497 点 Head 权重 `0.9962 → 0.9998`；二次运行修改 0 顶点（幂等）。
- 下巴相对头骨刚性（85 个下巴/下唇采样点）：
  - `type` 干净坐姿平均下垂 `0.210 cm → 0.000 cm`；`sit` `0.057 cm → 0.000 cm`。
  - 头部左右转 ±31°：`type` 基线平均 `0.277 / 0.274 cm`（最大 `0.518 / 0.517 cm`）→ 修复后 `0.000 cm`；`sit` `0.101 / 0.098 cm` → `0.000 cm`。
- 坐姿：鞋底贴地、指尖落键、`ikErrorMax < 0.02 m`、颈头相对折角 `< 25°`、`human.update()` 幂等（`maxDiff < 1e-4`）等断言全部通过。
- 每帧姿态更新中位数：`type` 4.75 ms、`sit` 4.29 ms（本机 Node 24 / Termux 4 核；含 `av.update()`、姿态求解与矩阵更新；此前未优化版约 12.7 ms）。
- 同一时间戳重复应用结果一致（`genericDeterministic = true`）。

详细机器可读结果见 `claude_mesh_regression_latest.json`；纯权重模块单测另见 `node --test tests/claude_weights_only.test.mjs`（6/6 通过）。
