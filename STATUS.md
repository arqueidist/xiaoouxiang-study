# 小偶像学习站进度

最后更新 2026-12-23 · Antigravity

## 当前阶段
- Wave 3（P2 站内检索、未读过滤、URL 归一化收敛与暗色模式打磨）已完成并重建 `docs/`，`data/` 零改动。

## 本次完成与关键路径
- 站内搜索与未读过滤：`site/index.html`、`site/app.js`、`site/learning.js` 在「吃瓜」与「学习」页新增关键词搜索（匹配日文原文、中文摘要/瓜点、成员名），「学习」页新增「仅看未读」开关。
- URL 归一化与暗色样式收敛：将 `patchUrl` 与 `learningUrl` 统一为 `site/learning.js` 导出的 `normalizeUrl` / `learningUrl`；修复 `site/styles.css` 中 `#import-preview`、`#import-local-bar` 与 `#import-input` 的暗色模式变量适配。
- 静态站重建：运行 `build_site.build(update_digest=False)` 重建 `docs/`（671 条问答、283 条成员标签），`git status --short data/` 为空。
- 验收：`.\.mond-venv\Scripts\python.exe -m unittest discover -s tests` **22/22 通过**；`node --test tests/test_app_logic.mjs` **13/13 通过**（含新增 URL 归一化、搜索与未读过滤单测）。

## 未完成或卡点
- 无阻断项；改动保留在工作区，尚未提交推送。

## 下一步
- 确认改动后按需提交并推送至 `origin/main` 触发 GitHub Pages 更新。
