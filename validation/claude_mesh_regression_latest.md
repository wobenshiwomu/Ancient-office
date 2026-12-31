# 小克网格回归最新结果

执行命令 `npm run test:claude:mesh`，结果通过。

- 原始 VRM SHA-256 `68d45e31d4537fab19872629b2363b9971a7461e77d6a0c432fda4a5ea2a2f0c`
- 原始 VRM 文件保持不变
- `type` 和 `sit` 两种模式均通过
- 发丝修正未触碰衣袖
- 参与表情的 1,501 个面部顶点保持原始 Head 权重
- 下巴候选权重修改数为 0
- 下巴几何抬升点数为 0
- 坐姿专项继续执行裙摆与内腿局部修正
- type 模式普通缓存帧中位数约 `0.507 ms`
- sit 模式普通缓存帧中位数约 `0.702 ms`

详细机器可读结果见 `claude_mesh_regression_latest.json`。
