# Ancient-office 有效成果归档清单

本次归档只包含源码、测试、验证报告和一张可复核的 Gemini 工位截图。未把临时构建产物、旧版 dist 哈希文件或未验证的全量浏览器结果当作源码成果提交。

## 已归档的有效内容

- 办公室角色选择和动作调试入口
- 11 个角色注册与懒加载
- 9 种办公室动作状态
- 8 个通用 VRM 的动作 profile
- 试衣间批量导入与只读验收脚本
- 家具批处理可观察性报告
- Gemini 猫猫的桌子、电脑、键盘、鼠标和坐姿修复
- Gemini 猫猫动作审计和 GitHub 模板比较
- 小克面部审计后的只读下巴策略
- 小克头发、裙摆和坐姿回归测试
- 其他角色的 VRM 1.0 骨骼审计

## 验证命令

```sh
npx tsc --noEmit
npm run build
npm run test:batch
npm run test:claude:mesh
node --test tests/behavior.test.mjs tests/behavior-director.test.mjs tests/gemini-cat-demo.test.mjs tests/navigation.test.mjs
```

## 结果说明

源码测试和生产构建通过。8 个通用角色的 9 动作有限值批测通过。大型 VRM 的完整软件渲染批量截图在当前环境很慢，因此仍保留报告中的待完成标记，没有伪造全量视觉通过。

原始 VRM 二进制没有被修改。之前已有的未归档 Claude 临时 dist 变化仍保持在工作区外，不影响本次源码归档。
