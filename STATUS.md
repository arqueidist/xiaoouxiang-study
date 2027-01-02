# 项目进度
最后更新  2027-01-02 11:42 +08:00 · Antigravity

当前阶段
- **P0 手机端「视频遇词 × Gemini 精讲」学习闭环已对齐远端最新存档（`d81f11e`）并提交推送至 `origin/main`**：在零新增外部依赖前提下打通随手记、待精讲收件箱、视频口语 Gemini 提示词、一键回贴入库、例句级语境与挖空及 v2 完整本机备份，全部单测、双端冒烟与 Codex 只读审查修复均已通过。

本次完成与关键路径
- **后端补丁与构建契约升级**：[merge_patch.py](file:///h:/gachi/xiaoouxiang-study/merge_patch.py) 与 [build_site.py](file:///h:/gachi/xiaoouxiang-study/build_site.py) 扩展 `examples[].note`（单句语境说明，避免旧词吞掉新讲解）与 `examples[].cloze`（显式活用/缩约挖空片段），统一前后端去重与缺失字段回填，完全兼容既有 301 词与 Anki 导出。
- **手机端一站式随手记与 Gemini 闭环**：[site/index.html](file:///h:/gachi/xiaoouxiang-study/site/index.html)、[site/styles.css](file:///h:/gachi/xiaoouxiang-study/site/styles.css)、[site/sync.js](file:///h:/gachi/xiaoouxiang-study/site/sync.js) 新增顶栏 `＋ 随手记`（带角标）与 `<dialog closedby="any">` 底部抽屉（含 Safari 回退与防穿透滚动）：支持 3 秒记词并记住上次来源、待精讲勾选与批量复制视频口语专用 Gemini 提示词、同抽屉贴回回复预览入库（默认推荐仅存本机保护私有/FC 摘录，云端同步附公开仓库二次确认）以及 `🎯 立即刷刚收录的新词`（独立「本次导入」牌组）。
- **多语境挖空与完整本机防丢备份**：[site/learning.js](file:///h:/gachi/xiaoouxiang-study/site/learning.js)、[site/practice.js](file:///h:/gachi/xiaoouxiang-study/site/practice.js)、[site/app.js](file:///h:/gachi/xiaoouxiang-study/site/app.js) 支持 `cloze` 精准高亮/挖空与多例句「换一句」、新增「本次导入」与「近期新收」分组，并升级 v2 完整本机备份（闪卡进度 + 本机私有补丁 + 待精讲草稿，8 MB 上限，向下兼容 v1 导入，恢复前预检合并并在写入失败时完整回滚）。
- **验证与 Codex 只读审查**：经 `codex_review` 独立审查并修复 3 项 P1（v2 备份补全 `profiles`/`notes` 校验与预检、云端导入成功暂存后再清理待精讲、自动清理严格限定为本次实际发给 Gemini 的条目）与 5 项 P2（v2 恢复失败原子回滚、待精讲 200 条满额拒增防丢、取消全选状态保持、「本次导入」牌组隔离、完整备份导出/导入 8 MB 上限统一）；重建 `docs/` 后 Python 单测 **31/31**、Node 逻辑测试 **18/18**、Edge 冒烟（390×844 & 1280×800 含离线重载）全通过。

未完成或卡点
- 无阻塞项。

下一步
- 等待 GitHub Actions 自动部署 GitHub Pages 后在手机浏览器打开线上地址体验「＋ 随手记 → Gemini 精讲 → 贴回入库 → 本次导入刷词」全流程。
