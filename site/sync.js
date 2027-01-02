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

  async function clearSiteCaches() {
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
  }

  async function github(path, token, options = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25_000);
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
      if (!response.ok) {
        let detail = "";
        try { detail = (await response.json())?.message || ""; } catch {}
        throw Object.assign(new Error(detail || "GitHub API"), { status: response.status, detail });
      }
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
        body: JSON.stringify({ ref: "main", inputs: { sync_id: requestId, crawl_scope: byId("sync-crawl-scope").value } }),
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
    await clearSiteCaches();
    reloadLatest();
  });

  byId("build-time").textContent = payload.build_time.label;
  byId("build-time").dateTime = payload.build_time.iso;
  byId("sync-mond-count").textContent = `${posts.length} 条`;
  const copyPending = byId("copy-pending");
  if (copyPending) {
    const panel = byId("export-panel");
    const range = byId("export-range"), from = byId("export-date-from"), to = byId("export-date-to");
    const source = byId("export-source");
    const list = byId("export-list"), fallback = byId("copy-fallback"), status = byId("copy-status");
    const selected = new Set();
    let listDirty = true;
    const pendingByUrl = new Map();
    for (const post of posts) {
      if (!post.url) continue;
      const key = learningUrl(post);
      if (pendingByUrl.has(key)) continue;
      pendingByUrl.set(key, {
        key, post, ...postTime(post), account: post.source_name || "tomoko_equall"
      });
    }
    const candidates = [...pendingByUrl.values()];
    if (source) {
      const accounts = [...new Set([...availableMondAccounts, ...candidates.map(item => item.account)])];
      byId("export-source-filter").hidden = accounts.length <= 1;
      source.append(...accounts.map(account => new Option(account, account)));
    }
    let visible = [];
    let pending = [];
    const refreshStatus = () => {
      const inView = visible.filter(item => selected.has(item.key)).length;
      let characters = 0;
      for (const key of selected) {
        const { post } = pendingByUrl.get(key);
        characters += post.question.length + post.answer.length;
      }
      const length = selected.size ? ` · 原文约 ${characters.toLocaleString()} 字` : "";
      byId("export-selected-count").textContent = `共选 ${selected.size} 条 · 当前范围 ${inView}/${visible.length} 条${length}`;
      copyPending.disabled = !selected.size;
      byId("copy-new").disabled = !visible.length;
      copyPending.textContent = `📋 复制已选帖子（${selected.size} 条）`;
    };
    const inRange = item => {
      if (range.value === "all") return true;
      if (range.value === "custom") return Boolean(item.day) && (!from.value || item.day >= from.value) && (!to.value || item.day <= to.value);
      return item.date >= Date.now() - Number(range.value) * 86400000 && item.date <= Date.now();
    };
    const renderList = () => {
      const rows = document.createDocumentFragment();
      for (const item of visible) {
        const row = element("label", "export-item"), input = document.createElement("input");
        input.type = "checkbox";
        input.checked = selected.has(item.key);
        input.addEventListener("change", () => { if (input.checked) selected.add(item.key); else selected.delete(item.key); fallback.hidden = true; status.textContent = ""; refreshStatus(); });
        const body = element("span", "export-item-body"), meta = element("span", "export-meta");
        meta.append(element("span", "export-date", item.label));
        const account = item.account;
        if (account !== "tomoko_equall") {
          meta.append(element("span", "export-badge mond-source", account));
          if (item.post.matched_keywords?.length) {
            meta.append(element("span", "keyword-badge", `命中：${item.post.matched_keywords[0]}`));
          }
        }
        if (item.date >= Date.now() - 7 * 86400000 && item.date <= Date.now()) meta.append(element("span", "export-badge export-badge-recent", "近7天"));
        if (notes.get(item.key)?.source === "api") meta.append(element("span", "export-badge", "已 AI 初译"));
        for (const id of (item.post.tags || []).slice(0, 3)) {
          const member = members.get(id);
          if (member) meta.append(element("span", "export-badge export-badge-member", member.name));
        }
        const preview = element("span", "export-preview", item.post.question || item.post.answer); preview.lang = "ja";
        body.append(meta, preview); row.append(input, body); rows.append(row);
        input.dataset.key = item.key;
      }
      if (!visible.length) rows.append(element("p", "empty", "这个范围内没有待精读帖子。"));
      list.replaceChildren(rows);
      listDirty = false;
    };
    const render = () => {
      byId("export-custom-dates").hidden = range.value !== "custom";
      pending = candidates.filter(item => notes.get(item.key)?.source !== "curated");
      visible = pending.filter(item => inRange(item) && (!source?.value || item.account === source.value));
      byId("export-summary").textContent = `📋 选帖导出（待精读 ${pending.length} 条）`;
      for (const key of selected) if (notes.get(key)?.source === "curated") selected.delete(key);
      if (!panel || panel.open) renderList();
      else listDirty = true;
      fallback.hidden = true; status.textContent = ""; refreshStatus();
    };
    const choose = (items, clearAll = false) => {
      if (clearAll) selected.clear();
      else for (const item of visible) selected.delete(item.key);
      for (const item of items) selected.add(item.key);
      if (!listDirty) {
        list.querySelectorAll("input[type=checkbox]").forEach(input => { input.checked = selected.has(input.dataset.key); });
      }
      fallback.hidden = true; status.textContent = ""; refreshStatus();
    };
    if (!candidates.some(item => inRange(item) && notes.get(item.key)?.source !== "curated")) range.value = "all";
    panel?.addEventListener("toggle", () => { if (panel.open && listDirty) renderList(); });
    [range, from, to, source].forEach(control => control?.addEventListener("change", render));
    [20, 50, 100].forEach(n => byId(`export-select-${n}`).addEventListener("click", () => choose(visible.slice(0, n))));
    byId("export-select-all").addEventListener("click", () => choose(visible));
    byId("export-select-members").addEventListener("click", () => choose(visible.filter(item => item.post.tags.length)));
    byId("export-clear").addEventListener("click", () => choose([], true));
    document.addEventListener("mond-patches-changed", render);
    render();
    choose(visible.slice(0, 20));
    copyPending.addEventListener("click", () => {
      copyAnalysis(pending.filter(item => selected.has(item.key)).map(item => item.post), fallback, status);
    });
    byId("copy-new").addEventListener("click", () => {
      copyAnalysis(visible.slice(0, 20).map(item => item.post), fallback, status);
    });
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

  const importInput=byId("import-input"), importPreview=byId("import-preview"), importStatus=byId("import-status"), importRunLink=byId("import-run-link");
  const importButtons=["import-apply-local","import-apply-cloud","import-download"].map(byId);
  let parsedPatch=null, cloudBusy=false;
  const textField=(obj,key)=>{const v=obj && obj[key]; if(typeof v!=="string" || !v.trim()) throw Error(`${key} 必须是非空字符串`); return v.trim();};
  function validatePatch(p) {
    if(!p || typeof p!=="object" || Array.isArray(p)) throw Error("补丁须为 JSON 对象");
    const extra=Object.keys(p).filter(k=>!["vocab","profiles","notes"].includes(k)); if(extra.length) throw Error("未知顶层字段："+extra.join("、"));
    const vs="vocab" in p ? p.vocab : [], ps="profiles" in p ? p.profiles : [], ns="notes" in p ? p.notes : {};
    if(!Array.isArray(vs) || !Array.isArray(ps) || !ns || typeof ns!=="object" || Array.isArray(ns)) throw Error("vocab 和 profiles 须为数组，notes 须为对象");
    if(!vs.length && !ps.length && !Object.keys(ns).length) throw Error("补丁不能为空");
    for(const v of vs){validateVocabEntry(v);}
    const testGroups=JSON.parse(JSON.stringify(patchBridge.groups));
    for(const x of ps){const group=textField(x,"group"), name=textField(x,"name"), stamp=textField(x.update,"date"); textField(x.update,"text");
      if(!/^\d{4}-\d{2}-\d{2}$/.test(stamp) || stamp.startsWith("0000-") || !Number.isFinite(Date.parse(stamp)) || new Date(stamp).toISOString().slice(0,10)!==stamp) throw Error("update.date 必须是有效的 YYYY-MM-DD 日期");
      if(x.aliases!==undefined && x.aliases!==null && (!Array.isArray(x.aliases) || x.aliases.some(a=>typeof a!=="string" || !a.trim()))) throw Error("aliases 必须是非空字符串数组");
      if(x.bio!==undefined && x.bio!==null && typeof x.bio!=="string") throw Error("bio 必须是字符串");
      let g=testGroups.find(g=>g.name===group); if(!g){g={name:group,members:[]};testGroups.push(g);} let m=patchBridge.findMember(g,name); if(!m){m={name,aliases:[]};g.members.push(m);} m.aliases=[...new Set([...m.aliases,...(x.aliases || []).map(a=>a.trim())])];
    }
    const urls=new Set(); for(const [url,n] of Object.entries(ns)){const key=patchBridge.url(url); if(urls.has(key)) throw Error("补丁内 URL 归一化后重复："+url); urls.add(key); textField(n,"zh_summary"); if(typeof n.gossip_point!=="string" || typeof n.study_worthy!=="boolean") throw Error("笔记须包含字符串 gossip_point 和布尔值 study_worthy");}
    return p;
  }
  function extractPatch(text) {
    let lastValidationError = null;
    try{return {patch:validatePatch(JSON.parse(text)),multiple:false};}catch(e) { if(/^\s*[\[{]/.test(text)) { try {JSON.parse(text); throw e;} catch(inner){if(inner===e) throw inner;} } }
    const blocks=[...text.matchAll(/```(?:json)?[ \t]*\r?\n([\s\S]*?)```/gi)];
    for(let i=blocks.length-1;i>=0;i--) { let obj; try{obj=JSON.parse(blocks[i][1]);}catch{continue;} try{return {patch:validatePatch(obj),multiple:blocks.length>1 && i===blocks.length-1};}catch(e){lastValidationError=lastValidationError||e;} }
    // Find balanced objects from the end, ignoring braces inside JSON strings.
    const starts=[], candidates=[]; let quoted=false, escaped=false;
    for(let i=0;i<text.length;i++){const c=text[i]; if(quoted){if(escaped) escaped=false; else if(c==="\\") escaped=true; else if(c==='"') quoted=false; continue;} if(c==='"'){quoted=true;continue;} if(c==="{") starts.push(i); else if(c==="}" && starts.length){const start=starts.pop(); candidates.push(text.slice(start,i+1));}}
    for(const candidate of candidates.reverse()) { let obj; try{obj=JSON.parse(candidate);}catch{continue;} try{return {patch:validatePatch(obj),multiple:false};}catch(e){lastValidationError=lastValidationError||e;} }
    throw lastValidationError || Error("未找到符合补丁契约的 JSON；请检查字段、日期和分类。");
  }
  function showLocalBar(){byId("import-local-bar").hidden=!patchBridge.patches.length; byId("import-local-count").textContent=`当前有 ${patchBridge.patches.length} 批本机临时补丁。新词全文高亮和例句将在云端构建后生效。`;}
  function download(value){const blob=new Blob([JSON.stringify(value,null,2)],{type:"application/json"}), a=document.createElement("a"); a.href=URL.createObjectURL(blob); a.download="patch.json"; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),1000);}
  function previewLines(p, multiple) {
    const lines=[], vocabCopy=JSON.parse(JSON.stringify(patchBridge.vocab)), added=[], updatedWords=[]; let skipped=0;
    for(const v of p.vocab || []) {const status=mergeVocabEntry(vocabCopy, v); if(status==="added") added.push(v.word.trim()); else if(status==="updated") updatedWords.push(v.word.trim()); else skipped++;}
    const extraUpdated=updatedWords.length ? `、补充例句/备注 ${updatedWords.length} 条` : "";
    lines.push(`词库：新增 ${added.length} 条${extraUpdated}、跳过已存在 ${skipped} 条${added.length ? "；新增："+added.join("、") : ""}`);
    const gs=JSON.parse(JSON.stringify(patchBridge.groups)), updated=new Set(); let warning=false;
    for(const x of p.profiles || []) {let g=gs.find(g=>g.name===x.group.trim()); if(!g){g={name:x.group.trim(),members:[]};gs.push(g); warning=true;} let m=patchBridge.findMember(g,x.name.trim()); if(!m){m={name:x.name.trim(),aliases:[]};g.members.push(m);warning=true;} updated.add(g.name+"/"+m.name); m.aliases=[...new Set([...m.aliases,...(x.aliases||[]).map(a=>a.trim())])];}
    if((p.profiles || []).length) lines.push(`档案：更新 ${updated.size} 位成员${warning ? "；⚠️ 将新建成员/分组，请核对拼写" : ""}`);
    const urls=Object.keys(p.notes || {}), siteUrls=new Set([...patchBridge.feed,...patchBridge.posts].filter(x=>x.url).map(x=>patchBridge.url(x.url)));
    if(urls.length) lines.push(`精读笔记：写入 ${urls.length} 条；覆盖已有精修 ${urls.filter(u=>patchBridge.notes.get(patchBridge.url(u))?.source==="curated").length} 条；未匹配站内原帖 ${urls.filter(u=>!siteUrls.has(patchBridge.url(u))).length} 条`);
    if(multiple) lines.push("已选用多个代码块中的最后一个合法补丁。");
    return { lines, touchedWords: [...new Set([...added, ...updatedWords])] };
  }
  function preview(p,multiple){
    const { lines } = previewLines(p, multiple);
    if(!lines.some(line => line.startsWith("档案："))) lines.splice(1, 0, "档案：更新 0 位成员");
    if(!lines.some(line => line.startsWith("精读笔记："))) lines.splice(2, 0, "精读笔记：写入 0 条；覆盖已有精修 0 条；未匹配站内原帖 0 条");
    importPreview.replaceChildren(...lines.map(line=>element("p","",line))); importPreview.hidden=false;
  }
  function invalidate(){parsedPatch=null; importPreview.hidden=true; importButtons.forEach(b=>b.disabled=true);}
  importInput.addEventListener("input",invalidate);
  byId("import-file").addEventListener("change",async e=>{const f=e.target.files[0];if(f){importInput.value=await f.text();invalidate();}});
  byId("import-parse").addEventListener("click",()=>{invalidate();try{const result=extractPatch(importInput.value);parsedPatch=result.patch;preview(parsedPatch,result.multiple);importButtons.forEach(b=>b.disabled=false);importStatus.textContent="校验通过，请核对预览。";}catch(e){importStatus.textContent=e.message;}});
  byId("import-clear").addEventListener("click",()=>{importInput.value="";byId("import-file").value="";invalidate();importStatus.textContent="";});
  byId("import-apply-local").addEventListener("click",()=>{try{patchBridge.add(parsedPatch);importStatus.textContent="已在本机生效。";}catch(e){importStatus.textContent=e.message;}});
  byId("import-download").addEventListener("click",()=>download(parsedPatch));
  byId("import-export-local").addEventListener("click",()=>{
    const combined={vocab:[],profiles:[],notes:{}};
    for(const patch of patchBridge.patches){combined.vocab.push(...(patch.vocab || []));combined.profiles.push(...(patch.profiles || []));for(const [url,note] of Object.entries(patch.notes || {})){for(const old of Object.keys(combined.notes)) if(patchBridge.url(old)===patchBridge.url(url)) delete combined.notes[old];combined.notes[url]=note;}}
    download(combined);
  });
  byId("import-clear-local").addEventListener("click",()=>{try{patchBridge.clear();importStatus.textContent="已清除本机临时补丁。";}catch(e){importStatus.textContent=e.message;}});
  document.addEventListener("mond-patches-changed",showLocalBar);showLocalBar();
  byId("open-import-from-profiles").addEventListener("click",()=>{opener.click();byId("import-panel").open=true;byId("import-panel").scrollIntoView({block:"start"});});
  async function dispatchCloudPatch(patch, statusEl, runLinkEl, buttonEl, onStaged) {
    if (cloudBusy || !patch) return;
    const token = readToken();
    if (!token) { statusEl.textContent = "请先到右上角「⚙️ 导入/同步 → 云端抓取设置 → GitHub Token」保存 Actions 读写 Token；也可直接点「仅存本机」。"; return; }
    const compact = JSON.stringify(patch);
    if (compact.length > 55000) { statusEl.textContent = "超出 GitHub Actions 单次输入上限，请下载 patch.json 或分批导入。"; return; }
    const requestId = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    try { patchBridge.add(patch); } catch (e) { statusEl.textContent = e.message; return; }
    if (typeof onStaged === "function") onStaged();
    cloudBusy = true; buttonEl.disabled = true; statusEl.textContent = "已暂存本机，正在提交云端导入…";
    runLinkEl.href = `https://github.com/${repository}/actions/workflows/import_patch.yml`; runLinkEl.hidden = false;
    const start = Date.now(); let runId = null;
    try {
      try {
        const res = await github("/workflows/import_patch.yml/dispatches", token, { method: "POST", body: JSON.stringify({ ref: "main", inputs: { patch_json: compact, sync_id: requestId } }) });
        if (res && Number.isSafeInteger(res.workflow_run_id) && res.workflow_run_id > 0) { runId = res.workflow_run_id; runLinkEl.href = `https://github.com/${repository}/actions/runs/${runId}`; }
        statusEl.textContent = "已提交云端，排队中…";
      } catch (e) {
        if (rejected(e)) { statusEl.textContent = tokenError + " 补丁仍保存在本机。"; return; }
        if (e.status && e.status < 500) { statusEl.textContent = `GitHub 未接受补丁请求（HTTP ${e.status}${e.detail ? "：" + e.detail : ""}）。补丁仍保存在本机。`; return; }
        statusEl.textContent = "暂未收到提交确认，正在查询云端是否已开始运行…";
      }
      while (Date.now() - start < 20 * 60_000) {
        await new Promise(resolve => setTimeout(resolve, interval));
        const currentToken = readToken(); if (!currentToken) { statusEl.textContent = "Token 已清除，可到 GitHub 查看运行。补丁仍保存在本机。"; return; }
        let run = null;
        try {
          if (runId) run = await github(`/runs/${runId}`, currentToken);
          else { const listing = await github("/workflows/import_patch.yml/runs?branch=main&event=workflow_dispatch&per_page=20", currentToken); run = (listing.workflow_runs || []).find(r => r.display_title === `补丁导入 ${requestId}`); }
        } catch (e) {
          if (rejected(e) && !(e.status === 404 && runId && Date.now() - start < 60_000)) { statusEl.textContent = tokenError + " 补丁仍保存在本机。"; return; }
          statusEl.textContent = "网络波动，暂时无法读取进度，10 秒后自动重试…（云端可能仍在运行）";
          continue;
        }
        if (!run) { statusEl.textContent = "云端排队中，10 秒后继续查询…"; continue; }
        runId = run.id; runLinkEl.href = `https://github.com/${repository}/actions/runs/${run.id}`; runLinkEl.hidden = false;
        if (run.status === "completed") {
          if (run.conclusion === "success") { statusEl.textContent = "云端导入和部署成功，正在清缓存并重载…"; await clearSiteCaches(); reloadLatest(); return; }
          statusEl.textContent = `云端运行结束（${run.conclusion || "未知"}），请点击下方链接查看；补丁仍保存在本机。`; return;
        }
        statusEl.textContent = run.status === "in_progress" ? "云端合并与部署中…" : `云端排队中（${run.status}）…`;
      }
      statusEl.textContent = "等待云端超时，请点击下方链接查看运行状态；补丁仍保存在本机。";
    } finally { cloudBusy = false; buttonEl.disabled = !patch; }
  }
  byId("import-apply-cloud").addEventListener("click", () => dispatchCloudPatch(parsedPatch, importStatus, importRunLink, byId("import-apply-cloud")));

  // Mobile-first video capture & Gemini loop bottom sheet
  const captureSheet = byId("capture-sheet");
  const captureOpener = byId("open-capture");
  if (captureSheet && captureOpener) {
    const captureTabs = byId("capture-tabs");
    const panels = {
      add: byId("capture-add-panel"),
      inbox: byId("capture-inbox-panel"),
      import: byId("capture-import-panel"),
    };
    const termInput = byId("capture-term");
    const contextInput = byId("capture-context");
    const sourceInput = byId("capture-source");
    const timecodeInput = byId("capture-timecode");
    const addStatus = byId("capture-add-status");
    const addFallback = byId("capture-add-fallback");
    const inboxList = byId("capture-inbox-list");
    const inboxEmpty = byId("capture-inbox-empty");
    const inboxCount = byId("capture-inbox-count");
    const inboxStatus = byId("capture-inbox-status");
    const inboxFallback = byId("capture-inbox-fallback");
    const copyPromptBtn = byId("capture-copy-prompt");
    const clearCheckedBtn = byId("capture-clear-checked");
    const captureImportInput = byId("capture-import-input");
    const captureImportPreview = byId("capture-import-preview");
    const captureImportStatus = byId("capture-import-status");
    const captureImportLocalBtn = byId("capture-import-local");
    const captureImportCloudBtn = byId("capture-import-cloud");
    const captureStudyNewBtn = byId("capture-study-new");
    const capturePruneWrap = byId("capture-prune-wrap");
    const capturePruneCheck = byId("capture-prune-inbox");
    const captureImportRunLink = byId("capture-import-run-link");
    const badgeEl = byId("capture-badge");
    const inboxTabCount = byId("capture-inbox-tab-count");

    let captureTab = "add";
    const selectedIds = new Set();
    let lastSentIds = new Set();
    let inboxInitialized = false;
    let captureParsedPatch = null;
    let captureTouchedWords = [];

    function readLastSource() {
      try { return localStorage.getItem(CAPTURE_SOURCE_KEY) || ""; } catch { return ""; }
    }
    function writeLastSource(value) {
      try {
        if (value) localStorage.setItem(CAPTURE_SOURCE_KEY, value);
        else localStorage.removeItem(CAPTURE_SOURCE_KEY);
      } catch {}
    }

    async function copyPromptText(text, fallbackEl, statusEl, successMessage) {
      fallbackEl.hidden = true;
      try {
        if (!navigator.clipboard?.writeText) throw Error("no clipboard");
        await navigator.clipboard.writeText(text);
        statusEl.textContent = successMessage;
      } catch {
        fallbackEl.value = text;
        fallbackEl.hidden = false;
        fallbackEl.focus();
        fallbackEl.select();
        statusEl.textContent = "未能自动写入剪贴板，请长按下方文本框全选复制，发给 Gemini。";
      }
    }

    function updateBadges() {
      const count = patchBridge.getInbox().length;
      if (badgeEl) {
        badgeEl.textContent = String(count);
        badgeEl.hidden = count === 0;
      }
      if (inboxTabCount) inboxTabCount.textContent = count ? `(${count})` : "";
    }

    function switchCaptureTab(next) {
      captureTab = next;
      setChoices(captureTabs, next);
      for (const [key, panel] of Object.entries(panels)) panel.hidden = key !== next;
      if (next === "inbox") renderInbox();
      if (next === "import") updatePruneControl();
      if (next === "add") {
        if (!sourceInput.value) sourceInput.value = readLastSource();
        termInput.focus();
      }
    }

    function updateInboxButtons() {
      const items = patchBridge.getInbox();
      const checkedCount = items.filter(item => selectedIds.has(item.id)).length;
      const selectAllBtn = byId("capture-select-all");
      if (selectAllBtn) selectAllBtn.textContent = items.length && checkedCount === items.length ? "取消全选" : "全选";
      inboxCount.textContent = `已选 ${checkedCount}/${items.length} 条`;
      copyPromptBtn.disabled = checkedCount === 0;
      copyPromptBtn.textContent = `📋 复制已选给 Gemini 精讲（${checkedCount} 条）`;
      clearCheckedBtn.disabled = checkedCount === 0;
      updatePruneControl();
    }

    function activeSentIds() {
      const validIds = new Set(patchBridge.getInbox().map(item => item.id));
      return [...lastSentIds].filter(id => validIds.has(id));
    }

    function updatePruneControl() {
      const sent = activeSentIds();
      capturePruneWrap.hidden = sent.length === 0;
      const labelSpan = capturePruneWrap.querySelector("span");
      if (labelSpan && sent.length) {
        labelSpan.textContent = `入库后自动清理刚发给 Gemini 的 ${sent.length} 条待精讲`;
      }
    }

    function renderInbox() {
      const items = patchBridge.getInbox();
      const validIds = new Set(items.map(item => item.id));
      for (const id of [...selectedIds]) if (!validIds.has(id)) selectedIds.delete(id);
      if (!inboxInitialized && items.length) {
        items.forEach(item => selectedIds.add(item.id));
        inboxInitialized = true;
      }
      const frag = document.createDocumentFragment();
      for (const item of items) {
        const row = element("label", "export-item");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = selectedIds.has(item.id);
        checkbox.addEventListener("change", () => {
          if (checkbox.checked) selectedIds.add(item.id);
          else selectedIds.delete(item.id);
          inboxFallback.hidden = true;
          inboxStatus.textContent = "";
          updateInboxButtons();
        });
        const body = element("span", "export-item-body");
        const head = element("span", "capture-item-head");
        const termSpan = element("span", "capture-item-term", item.term);
        termSpan.lang = "ja";
        const del = button("×", event => {
          event.preventDefault();
          event.stopPropagation();
          selectedIds.delete(item.id);
          try {
            patchBridge.setInbox(patchBridge.getInbox().filter(entry => entry.id !== item.id));
          } catch (e) { inboxStatus.textContent = e.message; }
        }, "capture-item-del");
        del.setAttribute("aria-label", `删除 ${item.term}`);
        head.append(termSpan, del);
        body.append(head);
        if (item.context) {
          const ctx = element("span", "export-preview", item.context);
          ctx.lang = "ja";
          body.append(ctx);
        }
        const meta = element("span", "export-meta");
        const loc = [item.source, item.timecode].filter(Boolean).join(" ");
        if (loc) meta.append(element("span", "export-badge", loc));
        const stamp = new Date(item.createdAt + 8 * 3600000).toISOString().slice(5, 16).replace("T", " ");
        meta.append(element("span", "export-date", stamp));
        body.append(meta);
        row.append(checkbox, body);
        frag.append(row);
      }
      inboxList.replaceChildren(frag);
      inboxEmpty.hidden = items.length > 0;
      inboxList.hidden = items.length === 0;
      updateBadges();
      updateInboxButtons();
    }

    function saveCaptureEntry() {
      const current = patchBridge.getInbox();
      if (current.length >= MAX_INBOX_ITEMS) {
        throw Error(`待精讲已达上限（${MAX_INBOX_ITEMS} 条），请先在「待精讲」中整理或删除部分条目后再记录。`);
      }
      const item = normalizeCaptureItem({
        term: termInput.value,
        context: contextInput.value,
        source: sourceInput.value,
        timecode: timecodeInput.value,
      }, Date.now());
      const next = [item, ...current];
      patchBridge.setInbox(next);
      selectedIds.add(item.id);
      inboxInitialized = true;
      if (item.source) writeLastSource(item.source);
      termInput.value = "";
      contextInput.value = "";
      timecodeInput.value = "";
      return item;
    }

    panels.add.addEventListener("submit", event => {
      event.preventDefault();
      addFallback.hidden = true;
      try {
        const item = saveCaptureEntry();
        addStatus.textContent = `已存入待精讲：「${item.term}」（共 ${patchBridge.getInbox().length} 条）。可继续看视频或切到「待精讲」一键发给 Gemini。`;
        termInput.focus();
      } catch (e) {
        addStatus.textContent = e.message;
      }
    });

    byId("capture-save-copy").addEventListener("click", async () => {
      addFallback.hidden = true;
      try {
        const item = saveCaptureEntry();
        lastSentIds = new Set([item.id]);
        updatePruneControl();
        const prompt = formatVideoGeminiPrompt([item]);
        await copyPromptText(prompt, addFallback, addStatus, `已存入待精讲并复制精讲提示词（「${item.term}」），直接去 Gemini 粘贴即可。`);
      } catch (e) {
        addStatus.textContent = e.message;
      }
    });

    byId("capture-select-all").addEventListener("click", () => {
      const items = patchBridge.getInbox();
      inboxInitialized = true;
      if (selectedIds.size === items.length) selectedIds.clear();
      else items.forEach(item => selectedIds.add(item.id));
      renderInbox();
    });

    clearCheckedBtn.addEventListener("click", () => {
      if (!selectedIds.size) return;
      try {
        patchBridge.setInbox(patchBridge.getInbox().filter(item => !selectedIds.has(item.id)));
        for (const id of selectedIds) lastSentIds.delete(id);
        selectedIds.clear();
        inboxStatus.textContent = "已删除选中的待精讲条目。";
      } catch (e) {
        inboxStatus.textContent = e.message;
      }
    });

    copyPromptBtn.addEventListener("click", async () => {
      const chosen = patchBridge.getInbox().filter(item => selectedIds.has(item.id));
      if (!chosen.length) return;
      lastSentIds = new Set(chosen.map(item => item.id));
      updatePruneControl();
      const prompt = formatVideoGeminiPrompt(chosen);
      await copyPromptText(prompt, inboxFallback, inboxStatus, `已复制 ${chosen.length} 条视频遇词精讲提示词，去 Gemini 粘贴后把回复贴到「📥 贴回入库」。`);
    });

    byId("capture-go-import").addEventListener("click", () => {
      switchCaptureTab("import");
      captureImportInput.focus();
    });

    function resetCaptureImport() {
      captureParsedPatch = null;
      captureTouchedWords = [];
      captureImportPreview.hidden = true;
      captureImportLocalBtn.disabled = true;
      captureImportCloudBtn.disabled = true;
      captureStudyNewBtn.hidden = true;
    }

    captureImportInput.addEventListener("input", resetCaptureImport);
    byId("capture-import-clear").addEventListener("click", () => {
      captureImportInput.value = "";
      captureImportStatus.textContent = "";
      resetCaptureImport();
    });

    byId("capture-import-parse").addEventListener("click", () => {
      resetCaptureImport();
      try {
        const result = extractPatch(captureImportInput.value);
        captureParsedPatch = result.patch;
        const { lines, touchedWords } = previewLines(captureParsedPatch, result.multiple);
        captureTouchedWords = touchedWords;
        captureImportPreview.replaceChildren(...lines.map(line => element("p", "", line)));
        captureImportPreview.hidden = false;
        captureImportLocalBtn.disabled = false;
        captureImportCloudBtn.disabled = false;
        captureImportStatus.textContent = "校验通过，请选择仅存本机或同步云端。";
      } catch (e) {
        captureImportStatus.textContent = e.message;
      }
    });

    function pruneSentInboxIfEnabled() {
      const sent = activeSentIds();
      if (!capturePruneWrap.hidden && capturePruneCheck.checked && sent.length) {
        const sentSet = new Set(sent);
        try {
          patchBridge.setInbox(patchBridge.getInbox().filter(item => !sentSet.has(item.id)));
          for (const id of sentSet) {
            selectedIds.delete(id);
            lastSentIds.delete(id);
          }
        } catch {}
      }
    }

    captureImportLocalBtn.addEventListener("click", () => {
      if (!captureParsedPatch) return;
      try {
        const words = (captureParsedPatch.vocab || []).map(v => v.word.trim()).filter(Boolean);
        patchBridge.add(captureParsedPatch);
        pruneSentInboxIfEnabled();
        const studyCount = captureTouchedWords.length || words.length;
        captureImportStatus.textContent = `已存入本机词库并立即生效（涉及 ${studyCount} 词）。建议定期到「进度备份 → 导出完整备份」防丢。`;
        if (studyCount > 0) {
          captureStudyNewBtn.textContent = `🎯 立即刷刚收录的 ${studyCount} 词`;
          captureStudyNewBtn.hidden = false;
        }
      } catch (e) {
        captureImportStatus.textContent = e.message;
      }
    });

    captureImportCloudBtn.addEventListener("click", async () => {
      if (!captureParsedPatch) return;
      if (!confirm("同步到公开云端词库会将本次词条和例句提交到公开 GitHub 仓库（所有人可见）。确认不含付费 FC 或私人笔记并继续？")) return;
      await dispatchCloudPatch(captureParsedPatch, captureImportStatus, captureImportRunLink, captureImportCloudBtn, pruneSentInboxIfEnabled);
    });

    captureStudyNewBtn.addEventListener("click", () => {
      const words = captureTouchedWords.length ? captureTouchedWords : (captureParsedPatch?.vocab || []).map(v => v.word);
      if (typeof captureSheet.close === "function") captureSheet.close();
      else captureSheet.removeAttribute("open");
      patchBridge.startRecentStudy(words);
    });

    for (const control of captureTabs.children) {
      control.addEventListener("click", () => switchCaptureTab(control.dataset.choice));
    }

    captureOpener.addEventListener("click", () => {
      closeDefinition();
      addStatus.textContent = "";
      addFallback.hidden = true;
      inboxStatus.textContent = "";
      inboxFallback.hidden = true;
      if (!sourceInput.value) sourceInput.value = readLastSource();
      if (typeof captureSheet.showModal === "function") captureSheet.showModal();
      else captureSheet.setAttribute("open", "");
      switchCaptureTab(captureTab);
    });

    byId("close-capture").addEventListener("click", () => {
      if (typeof captureSheet.close === "function") captureSheet.close();
      else captureSheet.removeAttribute("open");
      captureOpener.focus();
    });

    document.addEventListener("mond-inbox-changed", () => {
      updateBadges();
      if (captureSheet.open && captureTab === "inbox") renderInbox();
      if (captureSheet.open && captureTab === "import") updatePruneControl();
    });
    updateBadges();
  }

  // Light-dismiss fallback for browsers without native <dialog closedby="any"> (e.g. Safari)
  if (typeof HTMLDialogElement !== "undefined" && !("closedBy" in HTMLDialogElement.prototype)) {
    const outside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dialog.addEventListener("pointerdown", e => { pressedOutside = outside(e, dialog); });
      dialog.addEventListener("pointerup", e => { if (pressedOutside && outside(e, dialog) && dialog.open) dialog.close(); });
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
  reload.addEventListener("click", async () => { await clearSiteCaches(); reloadLatest(); });
})();
