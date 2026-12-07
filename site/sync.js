(() => {
  const sheet = byId("sync-sheet");
  if (!sheet) return;

  const repository = "arqueidist/xiaoouxiang-study";
  const apiBase = `https://api.github.com/repos/${repository}/actions`;
  const workflow = "/workflows/daily_update.yml";
  const tokenKey = "mond-notebook-github-token";
  const interval = 10_000;
  const tokenInput = byId("sync-token");
  const status = byId("sync-status");
  const dispatch = byId("dispatch-sync");
  const manual = byId("manual-sync");
  const runLink = byId("sync-run-link");
  const reload = byId("reload-latest");
  const opener = byId("open-sync");
  let activeRun = null;

  function readToken() {
    try {
      return localStorage.getItem(tokenKey) || "";
    } catch {
      return "";
    }
  }

  function updateTokenControls() {
    const saved = Boolean(readToken());
    tokenInput.placeholder = saved ? "Token 已保存，可输入新的替换" : "粘贴细粒度 Token";
    byId("remove-token").hidden = !saved;
  }

  function reloadLatest() {
    tokenInput.value = "";
    const url = new URL("./index.html", location.href);
    url.searchParams.set("_refresh", String(Date.now()));
    location.replace(url.href);
  }

  async function github(path, token, options = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await fetch(apiBase + path, {
        ...options,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          ...(options.body ? { "Content-Type": "application/json" } : {}),
        },
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        signal: controller.signal,
      });
      if (!response.ok) throw Object.assign(new Error("GitHub API"), { status: response.status });
      return response.status === 204 ? null : await response.json();
    } finally {
      clearTimeout(timeout);
    }
  }

  function finish(run, message, completed = false, fallback = false) {
    if (activeRun !== run) return;
    activeRun = null;
    dispatch.disabled = false;
    status.textContent = message;
    manual.hidden = !fallback;
    reload.hidden = !completed;
  }

  function rememberRun(run, id) {
    if (!Number.isSafeInteger(id) || id < 1) return;
    run.id = id;
    runLink.href = `https://github.com/${repository}/actions/runs/${id}`;
    runLink.hidden = false;
  }

  function schedule(run) {
    setTimeout(() => poll(run), interval);
  }

  const rejected = error => [401, 403, 404].includes(error.status);
  const tokenError = "GitHub 拒绝了请求。请检查 Token 是否有效，并确认它有此仓库的 Actions 读写权限。";

  async function poll(run) {
    if (activeRun !== run) return;
    const token = readToken();
    if (!token) return finish(run, "Token 已清除，可到 GitHub 查看运行。", false, true);
    if (Date.now() - run.started > 20 * 60_000) {
      return finish(run, "暂时无法确认完成状态，可到 GitHub 查看本次运行。", false, true);
    }
    try {
      let result;
      if (run.id) {
        result = await github(`/runs/${run.id}`, token);
      } else {
        const listing = await github(`${workflow}/runs?branch=main&event=workflow_dispatch&per_page=20`, token);
        result = (listing.workflow_runs || []).find(item => item.display_title === `Pages 同步 ${run.requestId}`);
      }
      if (activeRun !== run) return;
      if (result) {
        rememberRun(run, result.id);
        if (result.status === "completed") {
          if (result.conclusion === "success") return finish(run, "已完成，Pages 已部署。可以重载最新页面。", true);
          return finish(run, result.conclusion === "cancelled" ? "本次运行已取消。" : "本次更新未成功，请查看 GitHub 运行记录。", false, true);
        }
      }
      status.textContent = result && result.status === "in_progress" ? "抓取部署中…" : "排队中…";
    } catch (error) {
      if (rejected(error) && !(error.status === 404 && run.id && Date.now() - run.started < 60_000)) {
        return finish(run, tokenError, false, true);
      }
      if (activeRun !== run) return;
      status.textContent = "暂时无法读取进度，10 秒后会再试。";
    }
    schedule(run);
  }

  dispatch.addEventListener("click", async () => {
    if (activeRun) return;
    const token = readToken();
    if (!token) {
      status.textContent = "可以去 Actions 手动运行，或在下方保存此仓库的细粒度 Token。";
      manual.hidden = false;
      byId("token-settings").open = true;
      return;
    }
    const requestId = `${Date.now().toString(36)}-${crypto.getRandomValues(new Uint32Array(1))[0].toString(36)}`;
    const run = { requestId, id: null, started: Date.now() };
    activeRun = run;
    dispatch.disabled = true;
    reload.hidden = true;
    manual.hidden = true;
    runLink.hidden = true;
    status.textContent = "正在提交抓取请求…";
    try {
      const result = await github(`${workflow}/dispatches`, token, {
        method: "POST",
        body: JSON.stringify({ ref: "main", inputs: { sync_id: requestId } }),
      });
      if (activeRun !== run) return;
      if (result) rememberRun(run, result.workflow_run_id);
      status.textContent = "排队中…";
    } catch (error) {
      if (rejected(error)) return finish(run, tokenError, false, true);
      if (error.status && error.status < 500) return finish(run, "GitHub 未接受抓取请求，可前往 Actions 手动运行。", false, true);
      if (activeRun !== run) return;
      status.textContent = "暂未收到确认，正在查询本次运行…";
    }
    schedule(run);
  });

  byId("token-form").addEventListener("submit", event => {
    event.preventDefault();
    const value = tokenInput.value.trim();
    if (!value || /\s/.test(value)) {
      byId("token-status").textContent = "请粘贴完整 Token。";
      return;
    }
    try {
      localStorage.setItem(tokenKey, value);
      tokenInput.value = "";
      byId("token-status").textContent = "已保存在当前浏览器。";
      updateTokenControls();
    } catch {
      byId("token-status").textContent = "当前浏览器无法保存 Token，可使用 GitHub Actions 手动运行。";
    }
  });

  byId("remove-token").addEventListener("click", () => {
    try {
      localStorage.removeItem(tokenKey);
      tokenInput.value = "";
      byId("token-status").textContent = "已清除本地 Token。";
      updateTokenControls();
      if (activeRun) finish(activeRun, "已停止查询，可到 GitHub 查看运行。", false, true);
    } catch {
      byId("token-status").textContent = "当前浏览器无法清除 Token。";
    }
  });

  byId("clear-sync-cache").addEventListener("click", async event => {
    const control = event.currentTarget;
    control.disabled = true;
    status.textContent = "正在清理页面缓存…";
    const scope = new URL("./", location.href);
    const prefix = `mond-${scope.pathname}-`;
    const unregister = async () => {
      if (location.protocol === "file:" || !("serviceWorker" in navigator)) return;
      const registrations = await navigator.serviceWorker.getRegistrations();
      return Promise.allSettled(registrations.filter(item => item.scope === scope.href).map(item => item.unregister()));
    };
    const clearCaches = async () => {
      if (!("caches" in window)) return;
      const names = await caches.keys();
      return Promise.allSettled(names.filter(name => name.startsWith(prefix)).map(name => caches.delete(name)));
    };
    await Promise.allSettled([unregister(), clearCaches()]);
    reloadLatest();
  });

  byId("build-time").textContent = payload.build_time.label;
  byId("build-time").dateTime = payload.build_time.iso;
  byId("sync-mond-count").textContent = `${posts.length} 条`;
  const pendingItems = Array.isArray(payload.pending_items) ? payload.pending_items : [];
  const copyPending = byId("copy-pending");
  if (copyPending) {
    const copyStatus = byId("copy-status");
    const fallback = byId("copy-fallback");
    const exportSummary = byId("export-summary");
    const exportControls = byId("export-controls");
    const exportList = byId("export-list");
    const selectedCount = byId("export-selected-count");
    const selectAllButton = byId("export-select-all");
    const selectMembersButton = byId("export-select-members");
    const selectRecentButton = byId("export-select-recent");
    const clearButton = byId("export-clear");

    const formatSelectedDigest = selected => {
      const lines = [
        `# 近期 Mond 新帖 · 待精读（已选 ${selected.length} 条）`,
        "",
        "请按固定四步顺序分析（先讲瓜 → 再拆词 → 更新成员档案 → 最后给标准格式 patch.json，包含 vocab、profiles 和 notes，按原帖 URL 索引）。",
        "",
      ];
      for (const [index, item] of selected.entries()) {
        lines.push(
          `## ${index + 1}. ${item.source} · ${item.date_full}`,
          "",
          `原帖 URL：${item.url}`,
          "",
          item.title,
          "",
          item.text,
          ""
        );
      }
      return `${lines.join("\n").trimEnd()}\n`;
    };

    if (exportSummary) {
      exportSummary.textContent = pendingItems.length
        ? `📋 选帖导出（待精读 ${pendingItems.length} 条）`
        : "📋 选帖导出（暂无待精读新帖）";
    }

    if (!pendingItems.length) {
      if (exportControls) exportControls.hidden = true;
      copyPending.disabled = true;
      copyStatus.textContent = "暂无待精读新帖。";
    } else if (exportList) {
      const recentItems = pendingItems.filter(item => item.is_recent);
      const initial = (recentItems.length ? recentItems : pendingItems.slice(0, 10)).slice(0, 25);
      const selectedUrls = new Set(initial.map(item => item.url));
      const checkboxes = new Map();

      const updateSelectionUi = () => {
        const count = selectedUrls.size;
        if (selectedCount) selectedCount.textContent = `已选 ${count} / ${pendingItems.length} 条`;
        copyPending.textContent = `📋 复制已选帖子（${count} 条）`;
        copyPending.disabled = count === 0;
        for (const [url, input] of checkboxes) input.checked = selectedUrls.has(url);
      };

      const applySelection = items => {
        selectedUrls.clear();
        for (const item of items) selectedUrls.add(item.url);
        fallback.hidden = true;
        copyStatus.textContent = "";
        updateSelectionUi();
      };

      const memberItems = pendingItems.filter(item => Array.isArray(item.tags) && item.tags.length > 0);
      if (selectMembersButton) selectMembersButton.disabled = !memberItems.length;
      if (selectRecentButton) selectRecentButton.hidden = !recentItems.length;

      for (const item of pendingItems) {
        const row = element("label", "export-item");
        const input = document.createElement("input");
        input.type = "checkbox";
        input.addEventListener("change", () => {
          if (input.checked) selectedUrls.add(item.url);
          else selectedUrls.delete(item.url);
          fallback.hidden = true;
          copyStatus.textContent = "";
          updateSelectionUi();
        });
        checkboxes.set(item.url, input);

        const body = element("span", "export-item-body");
        const meta = element("span", "export-meta");
        meta.append(element("span", "export-date", item.date_label));
        if (item.is_recent) meta.append(element("span", "export-badge export-badge-recent", "近7天"));
        if (item.has_api_note) meta.append(element("span", "export-badge", "已AI初译"));
        for (const name of (item.tags || []).slice(0, 3)) {
          meta.append(element("span", "export-badge export-badge-member", name));
        }
        const preview = element("span", "export-preview", item.title || item.text || "");
        preview.lang = "ja";
        body.append(meta, preview);
        row.append(input, body);
        exportList.append(row);
      }

      selectAllButton?.addEventListener("click", () => applySelection(pendingItems));
      selectMembersButton?.addEventListener("click", () => applySelection(memberItems));
      selectRecentButton?.addEventListener("click", () => applySelection(recentItems));
      clearButton?.addEventListener("click", () => applySelection([]));

      updateSelectionUi();

      copyPending.addEventListener("click", async () => {
        const chosen = pendingItems.filter(item => selectedUrls.has(item.url));
        if (!chosen.length) return;
        const text = formatSelectedDigest(chosen);
        fallback.hidden = true;
        try {
          await navigator.clipboard.writeText(text);
          copyStatus.textContent = `已复制 ${chosen.length} 条选中帖子，可直接粘贴发给 AI 精读。`;
        } catch {
          fallback.value = text;
          fallback.hidden = false;
          fallback.focus();
          fallback.select();
          copyStatus.textContent = "无法访问剪贴板，请复制下方已选中的文本。";
        }
      });
    } else {
      copyPending.disabled = !payload.pending_count;
      if (copyPending.disabled) copyStatus.textContent = "暂无待精读新帖。";
      copyPending.addEventListener("click", async () => {
        fallback.hidden = true;
        const text = payload.pending_digest || formatSelectedDigest(pendingItems);
        try {
          await navigator.clipboard.writeText(text);
          copyStatus.textContent = `已复制 ${payload.pending_count} 条近期新帖。`;
        } catch {
          fallback.value = text;
          fallback.hidden = false;
          fallback.focus();
          fallback.select();
          copyStatus.textContent = "无法访问剪贴板，请复制下方已选中的文本。";
        }
      });
    }
  }
  const feedCountsEl = byId("sync-feed-counts");
  if (!nonMondEnabled && availableFeedGroups.length <= 1) {
    feedCountsEl.hidden = true;
  } else {
    const counts = new Map(feedGroups.map(group => [group, 0]));
    for (const post of feed) if (counts.has(post.group)) counts.set(post.group, counts.get(post.group) + 1);
    for (const [name, count] of counts) {
      const entry = element("div");
      entry.append(element("dt", "", name), element("dd", "", `${count} 条`));
      feedCountsEl.append(entry);
    }
  }

  opener.addEventListener("click", () => {
    closeDefinition();
    updateTokenControls();
    if (typeof sheet.showModal === "function") sheet.showModal();
    else sheet.setAttribute("open", "");
  });
  byId("close-sync").addEventListener("click", () => {
    tokenInput.value = "";
    if (typeof sheet.close === "function") sheet.close();
    else sheet.removeAttribute("open");
    opener.focus();
  });
  sheet.addEventListener("close", () => { tokenInput.value = ""; });
  reload.addEventListener("click", reloadLatest);
})();
