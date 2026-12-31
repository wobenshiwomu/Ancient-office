# 其他内置 AI 角色纯权重修复验证记录

所有测量均在真实角色 VRM（`AI-Avatars/VRM/`，来源 VA-models，CC BY-NC-SA 4.0）与真实 `SkinnedMesh` 上完成；修复只写 `skinIndex`/`skinWeight`，`POSITION`/`NORMAL`/`UV`/morph/`boneInverses`/绑定矩阵与 `.vrm` 文件字节不变，二次调用幂等（0 改动）。

## 验收命令与结果

| 命令 | 结果 |
| --- | --- |
| `node --test tests/role-limb-repair.test.mjs` | 12/12 通过（~118 s） |
| `node --test tests/role-skirt-repair.test.mjs` | 7/7 通过（~61 s，同时生成本目录证据与图表） |
| `node --test tests/role-repair-integration.test.mjs` | 2/2 通过（~18 s；与 `loadOfficeRole` 相同顺序：绑定姿态先修袖口 → 坐姿求解 → 再修裙摆/下体；Gemini 组合修复与豆包 no-op，二次调用幂等） |

**顺序约束**：`role-limb-repair` 用绑定空间几何与 raw 骨骼**静止**位置比对，必须在应用坐姿前调用（`openVRM` 后立即调用）；`role-skirt-repair` 的顶点分类只在绑定空间进行、但前后拉伸报告基于当前骨骼姿态，因此在坐姿求解之后调用（也可在静止姿态调用，只是报告会显示无拉伸）。`loadOfficeRole` 已按此顺序接入。

测试角色 VRM 查找顺序：`ROLE_VRM_DIR` → `assets-local/` → `AI-Avatars/VRM/` → `~/codex-workspace/ai-avatars/`。

## 袖口/大臂（`src/role-limb-repair.ts`）

| 角色 | 修改顶点 | 移除 Hips 权重 | 袖口核心平均 Hips（左/右） | 袖口带 >0.12 坏点（左/右） |
| --- | ---: | ---: | --- | --- |
| GPT | 357 | 12.8 | 0.0061→0.0011 / 0.0062→0.0008 | 23→10 / 2→0 |
| Gemini | 4,370 | 244.0 | 0.0186→0.0024 / 0.0168→0.0019 | 362→27 / 338→58 |
| GLM | 1,470 | 70.2 | 0.0250→0.0041 / 0.0176→0.0046 | 99→28 / 144→46 |
| Grok | 877 | 55.1 | 0.0259→0.0066 / 0.0254→0.0085 | 189→124 / 201→136 |
| Qwen | 339 | 8.0 | 0.0091→0.0046 / 0.0088→0.0034 | 17→7 / 56→47 |
| Kimi | 762 | 20.8 | 0.0070→0.0026 / 0.0117→0.0045 | 50→35 / 57→47 |
| MiniMax | 2,688 | 120.1 | 0.0131→0.0019 / 0.0160→0.0017 | 170→32 / 244→77 |

- 测试确认：无新增爆炸长边（新增边界 >2.5x 且 >4cm 的拉伸边最多 3 条/姿态，测试上限 4；总爆炸边数不增加）；`POSITION`/绑定矩阵不变；袖口外顶点（发丝、下巴/脸、肩皮肤、裙布）不被修改；绑定姿态顶点差 ≤5.5e-8 m；二次调用 0 改动。
- 证据图：`cuff-hips-stray-before-after.png`（袖口带顶点按 Hips 权重着色，前/后）、`arm-edge-stretch-before-after.png`（手臂区域 >2.5x 边长边，4 种姿态前/后）。
- **大臂（Gemini/Grok）如实未启用**：大臂区域纯 `Spine`/`Neck` 顶点为与手臂在 T-pose 重叠的长发片；将混入的 `Spine`/`Neck` 转给 `UpperArm` 会在袖口边界制造新的 >2.5x 拉伸长边，因此 `upperArmApplied=false`。报告保留 `upperArm.before/after` 实测残差。
- **Qwen 右腿如实未修复**：右腿静止枢轴与左腿不同（大腿 47.79cm vs 59.11cm，髋 Z 偏移约 −26.4cm）；在不改 `boneInverses`/绑定矩阵/`POSITION` 的约束下无法纯权重修复，`qwenLegFixed=false`。
- `doubao`、`deepseek`（健康）与未知角色：完全跳过，权重不变。

## 裙摆/下体（`src/role-skirt-repair.ts`）

| 角色 | 类型姿态 >2.5x 裙摆边（前→后） | 降幅 | 最大拉伸比（前→后） | 桌面/坐姿（前→后） |
| --- | --- | ---: | --- | --- |
| Kimi | 4,301 → 38 | 99.1% | 14.76 → 4.92 | 4,419 → 48（98.9%） |
| GPT | 1,536 → 35 | 97.7% | 13.65 → 8.35 | 1,570 → 43（97.3%） |
| GLM | 162 → 10 | 93.8% | 13.12 → 3.28 | 181 → 31（82.9%） |
| Gemini | 1,231 → 116 | 90.6% | 7.47 → 15.74 | 1,224 → 173（85.9%） |
| MiniMax | 1,598 → 201 | 87.4% | 10.67 → 14.96 | 1,635 → 190（88.4%） |

- 根因：部分角色的撕裂不是纯裙布——MiniMax 约 87%、Gemini 约 34% 的撕裂边位于大腿/膝部皮肤（`Hips` 权重沿腿泄漏，如 MiniMax 膝部 `Hips 0.38 + UpLeg 0.48 + LowerLeg 0.14`）；Kimi/GPT/GLM 为长裙布上 `Hips` 与腿骨硬边界。修复因此重建整个髋下平滑权重场，而非只补裙布。
- 域外保证：只修改髋部以下权重行；手臂/袖口/脊柱/颈部/脚通道逐字节不变，纯手臂边（每角色 8k–25k 条）全部不变，域外无新增爆炸边。
- 已如实记录的限制：MiniMax/Gemini 最大单边拉伸比升高（`10.67→14.96x`、`7.47→15.74x`），来自髋侧紧邻手部的少数边（原始 `Hips 0.90 + ForeArm 0.10` 等）；超阈值边数仍分别下降 87%/91%。MiniMax 的腿部（大腿/膝）权重行属于必修改范围，以便消除膝部皮肤撕裂。
- 跳过角色：DeepSeek、Qwen、Grok、豆包、Claude、custom（权重完全不变）。

机器可读数据：`limb-fix-metrics.json`（已去除逐顶点渲染数组）、`skirt-repair-metrics.json`、`skirt-repair-chart.svg`。
