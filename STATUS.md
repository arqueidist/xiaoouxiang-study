# 项目进度
最后更新  2026-12-25 13:38 +08:00 · Antigravity

当前阶段
- **Wave 4 字幕摘录语料兼容升级已合入远端 `main` 并推送（`data/` 零改动）**：全面兼容来自 `03_subtitle_studio` 的地道口语与敬语/タメ口切换词条、原句例句与语气备注，已基于远端最新抓取数据重建 `docs/`。

本次完成与关键路径
- **词库与补丁契约扩展**：`merge_patch.py`、`site/learning.js`、`site/sync.js` 将合法分类扩展至 4 类（新增 `口语表达`、`敬语/タメ口切换`），并支持可选 `examples`（允许本地字幕无 URL 来源）与 `note`（语气/敬语备注），已有词条可增量补充新例句而不覆盖既有内容。
- **静态构建、闪卡展示与 Anki 导出**：`build_site.py` 为手动/字幕存入的例句标 `stored: true` 并与 Mond 命中例句合并去重；`site/app.js`、`site/index.html`、`site/styles.css` 在闪卡背面展示语气备注与无链接字幕来源，并区分已落盘例句与自动生成例句以防本机补丁被误清；`export_anki.py` 兼容字幕例句与备注并保留精修 Mond 语境与链接。
- **验证与 Codex Review**：执行 `build_site.build(update_digest=False)` 重建 `docs/index.html` 与 `docs/sw.js`（`git status --short data/` 为空）；新增 `tests/test_merge_patch.py` 并扩充既有单测，Python 单测 **29/29 通过**、Node 逻辑测试 **14/14 通过**、Edge 冒烟（390×844 & 1280×800）0 报错。经 Codex Review 修复 `--curated-only` 精修例句保留、字幕 URL 保留与 `remainingPatch()` 区分静态例句 3 项问题。

未完成或卡点
- 无阻塞项；已基于远端最新 `main`（`43a7f4a`）重建并推送，`data/` 未做任何修改。

下一步
- 从 `03_subtitle_studio` 摘录地道表达后，可直接粘贴补丁或在同步远端 `main` 后一键合并进词库。
