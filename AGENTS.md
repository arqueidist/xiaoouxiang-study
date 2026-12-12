# AGENTS.md — 个人日语学习与追星吃瓜自动化项目（`xiaoouxiang-study`）

> 本文件为 Antigravity 与 Codex 共用的项目长期记忆与协作规范。任何新会话接入 `H:\gachi\xiaoouxiang-study` 时，请先阅读并严格遵守本文件。

---

## 一、项目基本信息与环境

- **项目定位**：抓取日本饭圈匿名提问箱 Mond（主源：`https://mond.how/tomoko_equall`，聚焦指原系女团尤其是 `≠ME`），用于学习地道日语（饭圈黑话 + SNS 高频口语）并追踪偶像本人的性格/营业反差，最终打包为手机端单手浏览的静态 PWA 网页。
- **本地工作目录**：`H:\gachi\xiaoouxiang-study`
- **共享依赖目录**：`H:\gachi\software\` 和 `H:\gachi\model\` 仍原地保留在 `H:\gachi\`，供其他项目使用。
- **Python 虚拟环境**：`.\.mond-venv\Scripts\python.exe`
- **GitHub 仓库**：`https://github.com/arqueidist/xiaoouxiang-study`（默认分支 `main`）
- **线上手机端 PWA**：`https://arqueidist.github.io/xiaoouxiang-study/`
- **网络注意**：本机直连 GitHub 经常超时，推送远端、拉取同步与核对远端状态通常通过 **Codex 的 GitHub 连接器**完成。

---

## 二、核心个人偏好与不可违背的规则

### 1. 严格只看小偶像本人（同担拒否铁律）
- 整理人物档案（`data/profiles.json`）与瓜点时，**只提取和记录偶像成员本人的性格、舞台表现、营业反差和事件**。
- **严禁**整理或总结粉丝群体画像；学习流中尽量过滤纯撕粉丝、纯骂战的帖子。

### 2. 分析新帖的固定输出顺序
当用户发来新帖子要求精读/吃瓜时，必须严格按以下四步顺序输出：
1. **先讲瓜**：用自然地道的中文把这批帖子在聊什么瓜、背景梗和语气讲透；
2. **再拆词**：提取值得学的新词（分「饭圈黑话」与「SNS高频词」，附假名读音、中文含义和原句）；
3. **更新成员档案**：严格只补充小偶像本人的新侧面；
4. **最后给补丁**：在最底部附带标准格式的 `patch.json`（用于导入小站）。

### 3. 内容聚焦方向
- **默认仅看 Mond**：不想要まとめ站和ガルちゃん的噪音；页面默认仅看 Mond，且导出复制新帖时支持自主勾选（v3.1 规划）。
- **学习流精简原则**：普通短帖一眼能扫懂，只有**包含值得学习的生词/表达或重要成员反差**的帖子才标记 `study_worthy: true` 进入「学习」模式。

---

## 三、代码架构与核心文件（`H:\gachi\xiaoouxiang-study`）

### 抓取层
- `mond_crawler.py`：通过 Mond 公开 GraphQL 接口增量抓取（连续遇到 5 条已存帖子自动停止，支持 `--full` 全量，含 Playwright 兜底）。
- `feed_crawler.py` & `data/sources.json`：v2 曾接入五大阵营（指原系 / 乃木坂46 / 櫻坂46 / 日向坂46 / AKB48）的まとめ RSS 与ガルちゃん；**v3.1 规划**为默认关闭非 Mond 源（`enable_non_mond_feeds: false`）并保持界面默认只看 Mond。

### 分析与合并层
- `ai_analyzer.py`：可选的轻量 API 翻译脚本（仅分析指原系，注入 `vocab.json` 与 `profiles.json` 当词典，只写 `data/ai_notes.json` 且不碰词库和档案；未配 API Key 时自动跳过返回 0）。
- `merge_patch.py`：将人工精修的 `patch.json`（含 `vocab`、`profiles`、`notes`）安全合并进 `data/` 并自动重建网页。精修笔记标记为 `source: "curated"`，优先级高于 API 翻译且永不被覆盖。
- `study_data.py`：学习数据辅助处理模块。

### 构建与部署层
- `build_site.py` + `site/*` → `docs/index.html`：生成全内联单文件手机端 PWA（4 个 Tab：吃瓜 / 学习 / 档案 / 闪卡；支持生肉点词查义弹窗、折叠翻译、右上角「🔄 刷新」弹窗含 GitHub Token 远程触发抓取与强制清缓存重载、以及待精读新帖复制导出）。
- `.github/workflows/daily_update.yml`：每天北京时间 08:00、20:00（UTC 00:00、12:00 / 日本时间 09:00、21:00）自动运行增量抓取、重建网页并部署 GitHub Pages，支持 `workflow_dispatch` 手动触发。

### 核心数据文件（`data/`）
- `data/mond_tomoko_equall.json`：Mond 问答主库。
- `data/profiles.json`：小偶像性格与营业反差档案（涵盖 `≠ME` 现役全员、2026 选秀《名無しのシンデレラ》候选生、及 `=LOVE` / `≒JOY` 部分成员）。
- `data/vocab.json`：饭圈黑话 + SNS 高频日语词库。
- `data/ai_notes.json`：精修（`source: "curated"`）或 API 生成的翻译、瓜点与 `study_worthy` 标记。

---

## 四、Antigravity 与 Codex 协作分工及防冲突规范

### 1. 分工原则
- **Antigravity（项目总管 / 吃瓜与日语分析搭档 / 架构师）**：
  - 直接阅读 `H:\gachi\xiaoouxiang-study` 代码与数据；
  - 按四步顺序分析新抓回来的 Mond 生肉帖子（讲瓜 → 拆词 → 更档案 → 生成 `patch.json`）；
  - 设计新功能或排查 Bug；
  - 执行本地脚本测试、运行 `merge_patch.py` 和 `build_site.py`；
  - 编写清晰、可直接复制给 Codex 执行的任务指令。
- **Codex（批量编码与 GitHub 同步执行者）**：
  - 批量修改代码；
  - 通过 **GitHub 连接器**拉取/同步远端 `main` 最新提交、推送本地变更到 `arqueidist/xiaoouxiang-study` 的 `main` 分支，并核对 GitHub Actions 部署状态。

### 2. 防数据打架铁律（必须严格遵守）
- 云端 GitHub Actions 每天早晚会自动抓取新的 Mond 帖子并提交到 `main` 分支。
- **每次准备修改代码、合并 `patch.json` 或下发推送指令前，必须先提醒/指挥 Codex 拉取并同步远端 `main` 的最新数据（尤其是 `data/mond_tomoko_equall.json`、`data/gossip_feed.json`、`data/update.json` 等）**，严禁用本地旧数据直接覆盖远端新抓的帖子。
- **严禁提交无关或临时文件进 Git**：不要提交 `.mond-venv/`、`logs/`、临时 `patch.json`，以及本地个人媒体目录（如 `model/`、`raw/`、`software/`、`sub/`、`图片/`、`熟肉/`、`直拍/`、`糯米/` 等）。

---

## Git 操作与跨项目依赖

- 未经作者明确指令，禁止自动执行 `git commit`、`git checkout`、`git reset`、`git rebase`。 按上文同步远端数据时，同样遵守这条操作授权边界。
- `H:\gachi\software\` 和 `H:\gachi\model\` 内供其他项目使用的本地依赖保持原地。在 `xiaoouxiang-study` 任务中，禁止清理、移动这些依赖或将其纳入 Git 跟踪。
- Git 直连超时并改用 GitHub 连接器更新远端后，本地提交 SHA 和远端 SHA 可能不同，`origin/main` 也可能过期。下一次本地推送前先运行 `git fetch origin main`，核对双方提交和文件差异，保留远端新改动并安全对齐历史。若 fetch 仍失败，先通过连接器核对远端 main；禁止按旧引用直接推送或强推。
