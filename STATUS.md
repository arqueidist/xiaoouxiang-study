# 小偶像学习站进度

最后更新 2026-12-12 18:56 +08:00 · Codex

## 当前阶段
- v3.1 本地实现和验收完成，尚未提交或推送。基于本地 3f85b99 的 659 条问答重建 docs/。

## 本次完成与关键路径
- site/app.js、site/index.html、site/styles.css 实现吃瓜流勾选、全量筛选、四步精读包和剪贴板回退。
- site/learning.js 共享精读格式和闪卡调度，site/sync.js 保留原选帖面板及最新 20 条快捷复制。
- 闪卡支持三档评分、到期/生词优先、快捷键、旧掌握记录及进度 JSON 备份恢复。每日已刷按本地日期和词去重。
- build_site.py 内联全部脚本，docs/index.html 离线重载通过。data/ 全部 14 个文件 SHA-256 不变。
- tests/test_site_build.py 与原有 Anki 测试共 11 项，tests/test_app_logic.mjs 共 5 项，均通过。
- 用项目虚拟环境运行 tests/edge_smoke.py，Edge 390×844 和 1280×800 均通过，截图在 %TEMP%\xiaoouxiang-e2e\。
- 测试拦截剪贴板写入并模拟权限拒绝，验证全文、回退、到期重出、进度恢复及离线刷新。

## 未完成或卡点
- git fetch 后 origin/main 为 43feb05，比本地多一次自动抓取。本次按数据零改动要求未合并远端数据。

## 下一步
- 后续获准同步及发布时，先核对最新 main，保留云端抓取结果并重新构建、验收，避免覆盖远端新帖。
