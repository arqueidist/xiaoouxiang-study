"use strict";

const byId = id => document.getElementById(id);
const payload = JSON.parse(byId("site-data").textContent);
const { posts, update } = payload;
if (typeof setWordVariants === "function") setWordVariants(payload.word_variants || {});
const baseData = { groups: payload.groups, vocab: payload.vocab, notes: payload.notes || {} };
const groups = [], vocab = [], localKey = "mond-notebook-local-patches";
let localPatches = [];
try { const saved = JSON.parse(localStorage.getItem(localKey) || "[]"); if (Array.isArray(saved)) localPatches = saved; } catch {}
let captureInbox = [];
try {
  const savedInbox = JSON.parse(localStorage.getItem(CAPTURE_INBOX_KEY) || "[]");
  if (Array.isArray(savedInbox)) {
    captureInbox = savedInbox.map(item => { try { return normalizeCaptureItem(item); } catch { return null; } }).filter(Boolean);
  }
} catch {}
const sessionImportWords = new Set();
const lastBatchWords = new Set();
function saveInbox() {
  if (captureInbox.length) localStorage.setItem(CAPTURE_INBOX_KEY, JSON.stringify(captureInbox));
  else localStorage.removeItem(CAPTURE_INBOX_KEY);
}
const memberKey = value => value.normalize("NFKC").toLowerCase().replace(/ß/g,"ss").replace(/ς/g,"σ");
function findMember(group,name) {
  const key=memberKey(name), members=group?.members || [];
  let found=members.filter(m=>memberKey(m.name)===key);
  if (!found.length) found=members.filter(m=>(m.aliases || []).some(a=>memberKey(a)===key));
  if (found.length>1) throw Error(`成员名称有歧义，请改用全名：${group.name} / ${name}`);
  return found[0];
}
function mergeOverlay(target,patch) {
  for (const item of patch.vocab || []) {
    mergeVocabEntry(target.vocab, item);
  }
  for (const item of patch.profiles || []) {
    const groupName=item.group.trim(), name=item.name.trim(); let group=target.groups.find(g=>g.name===groupName);
    if (!group) { group={name:groupName,members:[]}; target.groups.push(group); }
    let member=findMember(group,name);
    if (!member) { member={id:`${groupName}/${name}`,name,aliases:[],bio:item.bio || "",recent_updates:[]}; group.members.push(member); }
    member.aliases=[...new Set([...(member.aliases || []),...(item.aliases || []).map(a=>a.trim())])]; member.recent_updates ||= [];
    const u={date:item.update.date.trim(),text:item.update.text.trim()};
    if (!member.recent_updates.some(x=>x.date===u.date && x.text===u.text)) member.recent_updates.push(u);
  }
  for (const [url,note] of Object.entries(patch.notes || {})) {
    const key=normalizeUrl(url); for (const old of Object.keys(target.notes)) if (normalizeUrl(old)===key) delete target.notes[old];
    target.notes[url]={zh_summary:note.zh_summary,gossip_point:note.gossip_point,study_worthy:note.study_worthy,source:"curated"};
  }
}
function remainingPatch(patch) {
  const remain={vocab:[],profiles:[],notes:{}};
  remain.vocab = (patch.vocab || []).filter(v => isVocabPatchPending(v, baseData.vocab));
  remain.profiles=(patch.profiles || []).filter(p=>{const g=baseData.groups.find(x=>x.name===p.group.trim()),m=findMember(g,p.name.trim()); return !m || !(m.recent_updates || []).some(u=>u.date===p.update.date.trim() && u.text===p.update.text.trim()) || (p.aliases || []).some(a=>!(m.aliases || []).includes(a.trim()));});
  for (const [url,n] of Object.entries(patch.notes || {})) {const existing=Object.entries(baseData.notes).find(([u,v])=>normalizeUrl(u)===normalizeUrl(url) && v.source==="curated"); if (!existing || ["zh_summary","gossip_point","study_worthy"].some(k=>existing[1][k]!==n[k])) remain.notes[url]=n;}
  return remain;
}
function saveLocal() { if(localPatches.length) localStorage.setItem(localKey,JSON.stringify(localPatches)); else localStorage.removeItem(localKey); }
try {
  // A later local note supersedes an earlier one, even after the later note reaches the static build.
  const laterNotes=new Set();
  for(let i=localPatches.length-1;i>=0;i--){const p=localPatches[i]; if(!p.notes) continue; for(const url of Object.keys(p.notes)){const key=normalizeUrl(url); if(laterNotes.has(key)) delete p.notes[url]; else laterNotes.add(key);}}
  localPatches=localPatches.map(remainingPatch).filter(p=>p.vocab.length || p.profiles.length || Object.keys(p.notes).length); saveLocal();
} catch {}
const initialData=JSON.parse(JSON.stringify(baseData)); for(const patch of localPatches) mergeOverlay(initialData,patch);
groups.push(...initialData.groups); vocab.push(...initialData.vocab);

const postsById = new Map(posts.map(post => [post.id, post]));
function clipWithHighlights(text, matches, limit) {
  const chars = Array.from(text || "");
  if (chars.length <= limit) return { text: text || "", highlights: matches || [] };
  let cut = limit;
  while (cut > 0 && /\s/.test(chars[cut - 1])) cut--;
  const clipped = chars.slice(0, cut).join("") + "…";
  const kept = (matches || []).filter(([, end]) => end <= cut);
  return { text: clipped, highlights: kept };
}
function hydrateFeedPost(item) {
  if (!item || typeof item !== "object") return item;
  if (item.post_id && postsById.has(item.post_id)) {
    const orig = postsById.get(item.post_id);
    const useQuestion = Boolean(orig.question?.trim());
    const titleSrc = useQuestion ? orig.question : orig.answer;
    const titleHi = useQuestion ? orig.highlights?.question : orig.highlights?.answer;
    const t = clipWithHighlights(titleSrc, titleHi, 120);
    const s = useQuestion ? clipWithHighlights(orig.answer, orig.highlights?.answer, 180) : { text: "", highlights: [] };
    const highlights = {};
    if (t.highlights.length) highlights.title = t.highlights;
    if (s.highlights.length) highlights.snippet = s.highlights;
    return {
      ...item,
      url: item.url || orig.url,
      title: t.text,
      snippet: s.text,
      tags: orig.tags || [],
      has_member: Boolean(orig.has_member),
      highlights,
    };
  }
  return item;
}
const isFeedPost = post => post && typeof post.id === "string" && typeof post.title === "string" && typeof post.url === "string";
const feed = Array.isArray(payload.feed) ? payload.feed.map(hydrateFeedPost).filter(post => isFeedPost(post) && post.source_type === "Mond") : [];
const feedGroups = Array.isArray(payload.feed_groups) ? payload.feed_groups : [];
const nonMondEnabled = false;
const availableFeedGroups = [...new Set(feed.map(post => post.group).filter(Boolean))];
const availableMondAccounts = [...new Set([
  ...(payload.mond_accounts || []), ...feed.map(post => post.source_name)
].filter(Boolean))];
const feedById = new Map(feed.map(post => [post.id, post]));
const defaultAutoStudy = new Set(feed.filter(post => post.auto_study).map(post => post.id));
const vocabByWord = new Map(vocab.map(term => [term.word, term]));
const PAGE_SIZE = 16;
const members = new Map(groups.flatMap(group => group.members.map(member => [member.id, member])));
const memberCounts = countMemberTags(posts, members);
const latestBatch = new Set(update.latest_batch_ids);
const tabs = [...document.querySelectorAll(".tabs [role=tab]")];
const membersOnly = byId("members-only");
const memberFilter = byId("member-filter");
const newOnly = byId("new-only");
const unknownOnly = byId("unknown-only");
const unreadOnly = byId("unread-only");
const feedSearch = byId("feed-search");
const readerSearch = byId("reader-search");
const definition = byId("definition");

let profileGroup = 0;
let filtered = [];
let history = [];
let activePost = null;
let definitionTrigger = null;
let definitionTerm = null;
let activeTab = "flashcards";
const tabScroll = new Map();
let vocabGroup = "全部";
let deck = [];
let flipped = false;
let practiceMode = "flip";
let vocabSort = "freq";
let shownVocab = 24;
const VOCAB_PAGE_SIZE = 24;
let feedGroup = "全部";
let feedSource = "全部";
let shownFeed = PAGE_SIZE;
let studySource = byId("study-all") ? "all" : "mond";
let studyDirty = false;

function readStorage(key) {
  try {
    const saved = JSON.parse(localStorage.getItem(`mond-notebook-${key}`));
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

function loadProgress(key) {
  return new Set(readStorage(key));
}

function saveProgress(key, values) {
  try {
    localStorage.setItem(`mond-notebook-${key}`, JSON.stringify([...values]));
  } catch {
    // Keep the current session usable when storage is blocked by the browser.
  }
}

const read = loadProgress("read");
const progress = loadFlashProgress(readStorage("vocab"), key => localStorage.getItem(key));
let { cards, remembered } = progress;
byId("storage-warning").textContent = progress.warning || "";
const favorites = new Map(readStorage("favorites").filter(isFeedPost).map(post => [post.id, post]));

function element(tag, className = "", content = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = content;
  return node;
}

function button(label, handler, className = "") {
  const control = element("button", className, label);
  control.type = "button";
  control.addEventListener("click", handler);
  return control;
}

const speaker = createSpeaker(window);
let slowSpeech = false;
window.addEventListener("pagehide", speaker.stop);

function showSpeed(control) {
  control.textContent = slowSpeech ? "0.8x 慢速" : "1.0x 常速";
  control.setAttribute("aria-pressed", slowSpeech);
}

function audioControls(text, label = "朗读") {
  const row = element("div", "audio-controls");
  const status = element("span", "audio-status");
  status.setAttribute("role", "status");
  const play = button("▶ " + label, () => {
    status.textContent = "";
    speaker.speak(text, slowSpeech, message => { status.textContent = message; });
  }, "listen");
  const speed = button("", () => {
    slowSpeech = !slowSpeech;
    document.querySelectorAll(".speech-speed").forEach(showSpeed);
  }, "speech-speed");
  speed.setAttribute("aria-label", "慢速朗读");
  showSpeed(speed);
  row.append(play, speed, status);
  return row;
}

function setSource(link, source) {
  try {
    const url = new URL(source);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return false;
    link.href = url.href;
    return true;
  } catch {
    return false;
  }
}

const originalsByUrl = new Map(posts.filter(post => post.url).map(post => [learningUrl(post), post]));
const legacyReadIds = new Map([...feed, ...favorites.values()].map(post => [learningUrl(post), post.id]));
const automaticStudy = [];
const notes = new Map();
for (const [url, note] of Object.entries(initialData.notes || {})) {
  const key = learningUrl({ url });
  if (!notes.has(key) || note.source === "curated") notes.set(key, note);
}

function refreshStudyFlags() {
  const selected = new Map();
  for (const post of feed) {
    const key = learningUrl(post);
    const note = notes.get(key);
    post.auto_study = note?.source === "curated" ? post.group === "指原系" && note.study_worthy === true :
      defaultAutoStudy.has(post.id);
    if (post.auto_study) selected.set(key, originalsByUrl.get(key) || post);
  }
  for (const [key, post] of originalsByUrl) {
    const note = notes.get(key);
    if (note?.source === "curated" && note.study_worthy === true) selected.set(key, post);
  }
  automaticStudy.splice(0, automaticStudy.length, ...selected.values());
}
refreshStudyFlags();
function noteDetails(post) {
  const note = notes.get(learningUrl(post));
  if (!note) return null;
  const details = element("details", "study-note");
  const summary = element("summary", "", "💡 查看翻译与瓜点");
  summary.append(element("span", "note-source", note.source === "curated" ? "✨ 精修解析" : "🤖 AI 翻译"));
  details.append(summary, element("p", "", note.zh_summary));
  if (note.gossip_point) details.append(element("p", "", `瓜点：${note.gossip_point}`));
  return details;
}

function showTab(id) {
  if (id === activeTab) return;
  speaker.stop();
  tabScroll.set(activeTab, window.scrollY);
  closeDefinition();
  if (id === "reader" && studyDirty) filterPosts({ preferred: activePost && learningUrl(activePost) });
  for (const tab of tabs) {
    const active = tab.getAttribute("aria-controls") === id;
    byId(tab.getAttribute("aria-controls")).hidden = !active;
    tab.setAttribute("aria-selected", active);
    tab.tabIndex = active ? 0 : -1;
  }
  activeTab = id;
  if (id === "flashcards") selectVocabGroup(vocabGroup);
  window.scrollTo(0, tabScroll.get(id) || 0);
}

for (const [index, tab] of tabs.entries()) {
  tab.addEventListener("click", () => showTab(tab.getAttribute("aria-controls")));
  tab.addEventListener("keydown", event => {
    const next = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length,
      Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    tabs[next].click();
    tabs[next].focus();
  });
}

function setChoices(container, selected) {
  for (const choice of container.children) choice.setAttribute("aria-pressed", choice.dataset.choice === String(selected));
}

function openMember(id) {
  studySource = "mond";
  membersOnly.checked = true;
  memberFilter.value = id;
  newOnly.checked = false;
  if (unreadOnly) unreadOnly.checked = false;
  if (readerSearch) readerSearch.value = "";
  filterPosts();
  showTab("reader");
  window.scrollTo(0, 0);
  memberFilter.focus({ preventScroll: true });
}

function openOriginal(post) {
  studySource = "mond";
  membersOnly.checked = false;
  memberFilter.value = "";
  newOnly.checked = false;
  if (unknownOnly) unknownOnly.checked = false;
  if (unreadOnly) unreadOnly.checked = false;
  if (readerSearch) readerSearch.value = "";
  filterPosts({ preferred: learningUrl(post) });
  showTab("reader");
  scrollToPost();
  byId("result-label").focus({ preventScroll: true });
}

function feedMetadata(post) {
  const utc = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}):\d{2}(?:\+00:00|Z)$/.exec(post.published_at);
  const labelTime = post.published_label || (utc && `${utc[1]} ${utc[2]} UTC`);
  const time = labelTime ? element("time", "", labelTime) : element("span", "", "发布时间未提供");
  if (labelTime) time.dateTime = post.published_at;
  const meta = [element("span", "name-tag", post.group), element("span", "name-tag", post.source_type)];
  const label = (post.source_name || "").replace(/^ガルちゃん · /, "");
  if (label && label !== post.group) meta.push(element("span", "mond-source", label));
  meta.push(time);
  if (Number.isInteger(post.comment_count)) meta.push(element("span", "", `${post.comment_count} 条评论`));
  return meta;
}

function updateStar(control, post) {
  const saved = favorites.has(post.id);
  const automatic = post.auto_study && !saved;
  control.textContent = automatic ? "✓ 已自动加入学习" : saved ? "★ 已加入学习" : "⭐ 收入学习库";
  control.classList.toggle("auto-study", Boolean(automatic));
  control.disabled = Boolean(automatic);
  control.setAttribute("aria-pressed", saved);
}

function toggleFavorite(post, control) {
  if (favorites.has(post.id)) {
    favorites.delete(post.id);
  } else {
    // A saved article keeps its text and word keys after it rolls out of the live list.
    const highlights = Object.fromEntries(Object.entries(post.highlights || {}).map(([field, matches]) =>
      [field, matches.map(([start, end, index]) => [start, end, vocab[index].word])]));
    favorites.set(post.id, { ...post, highlights });
  }
  saveProgress("favorites", favorites.values());
  studyDirty = true;
  updateStar(control, post);
}

async function copyAnalysis(chosen, fallback, status) {
  if (!chosen.length) return;
  const text = formatAnalysis(chosen, members);
  fallback.hidden = true;
  try {
    await navigator.clipboard.writeText(text);
    status.textContent = `已复制 ${chosen.length} 条选中帖子，可直接粘贴给 AI 精读。`;
  } catch {
    status.textContent = "无法访问剪贴板，请长按复制下方文本。";
    fallback.value = text;
    fallback.hidden = false;
    fallback.focus();
    fallback.select();
  }
}

let selecting = false;
const selectedUrls = new Set();
const selectionBar = byId("selection-bar");
const selectionFallback = byId("selection-fallback");
const selectionStatus = byId("selection-status");

function matchingFeed() {
  const query = feedSearch?.value || "";
  return feed.filter(post => (feedGroup === "全部" || post.group === feedGroup) &&
    (feedSource === "全部" || post.source_name === feedSource) &&
    matchesSearchQuery(originalsByUrl.get(learningUrl(post)) || post, query, notes, members));
}

function updateSelection() {
  const copy = byId("copy-selection");
  copy.textContent = `复制选中帖（${selectedUrls.size} 条）`;
  copy.disabled = !selectedUrls.size;
  selectionFallback.hidden = true;
  selectionStatus.textContent = "";
}

function selectMatching(predicate) {
  selectedUrls.clear();
  for (const post of matchingFeed()) {
    const key = learningUrl(post);
    const original = originalsByUrl.get(key);
    if (original && predicate(original, key)) selectedUrls.add(key);
  }
  for (const input of byId("gossip-list").querySelectorAll(".post-select")) {
    input.checked = selectedUrls.has(input.value);
  }
  updateSelection();
}

byId("toggle-selection").addEventListener("click", event => {
  selecting = !selecting;
  event.currentTarget.setAttribute("aria-pressed", selecting);
  event.currentTarget.textContent = selecting ? "退出勾选" : "勾选导出";
  selectionBar.hidden = !selecting;
  if (!selecting) selectedUrls.clear();
  updateSelection();
  renderGossip();
});
byId("select-filtered").addEventListener("click", () => selectMatching(() => true));
byId("select-pending").addEventListener("click", () => selectMatching((post, key) => notes.get(key)?.source !== "curated"));
byId("select-members").addEventListener("click", () => selectMatching(post => post.tags.length > 0));
byId("clear-selection").addEventListener("click", () => selectMatching(() => false));
byId("copy-selection").addEventListener("click", () => {
  copyAnalysis([...selectedUrls].map(key => originalsByUrl.get(key)), selectionFallback, selectionStatus);
});

function gossipCard(post) {
  const highlights = post.highlights || {};
  const article = element("article", "card gossip-card");
  const key = learningUrl(post);
  const original = originalsByUrl.get(key);
  if (selecting && original) {
    const input = element("input", "post-select");
    input.type = "checkbox";
    input.value = key;
    input.checked = selectedUrls.has(key);
    input.setAttribute("aria-label", `勾选帖子 ${original.question.slice(0, 30)}`);
    input.addEventListener("change", () => {
      if (input.checked) selectedUrls.add(key);
      else selectedUrls.delete(key);
      updateSelection();
    });
    article.append(input);
  }
  const meta = element("div", "post-meta");
  meta.append(...feedMetadata(post));
  for (const keyword of (post.matched_keywords || []).slice(0, 2)) {
    meta.append(element("span", "keyword-badge", `命中：${keyword}`));
  }
  const title = element("h2");
  title.lang = "ja";
  renderOriginal(title, post.title, highlights.title);
  article.append(meta, title);
  if (post.snippet) {
    const snippet = element("div", "original");
    snippet.lang = "ja";
    renderOriginal(snippet, post.snippet, highlights.snippet);
    article.append(snippet);
  }
  article.append(audioControls([post.title, post.snippet].filter(Boolean).join("\n")));
  const footer = element("footer", "post-footer");
  const star = button("", () => toggleFavorite(post, star), "secondary");
  updateStar(star, post);
  const link = element("a", "", "看原帖 ↗");
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  footer.append(star);
  if (original) footer.append(button("精读全文", () => openOriginal(original), "secondary"));
  if (setSource(link, post.url)) footer.append(link);
  article.append(footer);
  const note = noteDetails(post);
  if (note) article.append(note);
  return article;
}

function renderGossip(append = false) {
  closeDefinition();
  const matches = matchingFeed();
  const list = byId("gossip-list");
  if (append) list.append(...matches.slice(shownFeed - PAGE_SIZE, shownFeed).map(gossipCard));
  else list.replaceChildren(...matches.slice(0, shownFeed).map(gossipCard));
  const hasQuery = Boolean(feedSearch?.value.trim());
  const message = !feed.length ? "吃瓜流暂时没有可用话题，请稍后刷新。" :
    hasQuery ? "没有匹配当前关键词的吃瓜话题。" : "当前阵营和来源组合没有话题。";
  const allSources = feedGroup === "全部" && feedSource === "全部" && !hasQuery;
  if (byId("feed-empty")) {
    byId("feed-empty").hidden = Boolean(matches.length);
    byId("feed-empty-message").textContent = message;
    byId("reset-feed").hidden = allSources;
  } else if (!matches.length) {
    // A previously cached v2 document may still request the standalone script.
    const empty = element("div", "card empty", message);
    if (!allSources) empty.append(button("重置筛选", resetFeed, "secondary"));
    list.append(empty);
  }
  byId("feed-status").textContent = `${matches.length} 条 Mond 问答 · 按发布时间排序`;
  byId("more-gossip").hidden = matches.length <= shownFeed;
  setChoices(byId("feed-groups"), feedGroup);
  setChoices(byId("feed-sources"), feedSource);
}

const showGroupStrip = false;
byId("feed-groups").hidden = !showGroupStrip;
byId("feed-sources").hidden = availableMondAccounts.length <= 1;

for (const [id, options] of [["feed-groups", ["全部", ...feedGroups]], ["feed-sources", ["全部", ...availableMondAccounts]]]) {
  for (const choice of options) {
    const label = id === "feed-groups" && choice !== "AKB48" ? choice.replace(/46$/, "") : choice;
    const control = button(label, () => {
      if (id === "feed-groups") feedGroup = choice;
      else feedSource = choice;
      shownFeed = PAGE_SIZE;
      renderGossip();
    });
    control.dataset.choice = choice;
    byId(id).append(control);
  }
}
byId("more-gossip").addEventListener("click", () => {
  shownFeed += PAGE_SIZE;
  renderGossip(true);
});
function resetFeed() {
  feedGroup = "全部";
  feedSource = "全部";
  if (feedSearch) feedSearch.value = "";
  shownFeed = PAGE_SIZE;
  renderGossip();
  if (!byId("feed-groups").hidden && byId("feed-groups").firstElementChild) {
    byId("feed-groups").firstElementChild.focus();
  } else if (!byId("feed-sources").hidden) {
    byId("feed-sources").firstElementChild?.focus();
  } else if (feedSearch) {
    feedSearch.focus();
  }
}
const resetFeedButton = byId("reset-feed");
if (resetFeedButton) resetFeedButton.addEventListener("click", resetFeed);
feedSearch?.addEventListener("input", () => {
  shownFeed = PAGE_SIZE;
  renderGossip();
});

function renderProfiles() {
  setChoices(byId("profile-groups"), profileGroup);
  const now = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const today = now.toISOString().slice(0, 10);
  const sevenDays = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const cards = groups[profileGroup].members.map(member => {
    const card = element("article", "card profile-card");
    const heading = element("div", "profile-heading");
    const name = element("h2", "", member.name);
    name.lang = "ja";
    heading.append(name);
    if (member.display) heading.append(element("span", "", member.display));
    const updates = [...(member.recent_updates || [])].sort((a, b) => b.date.localeCompare(a.date));
    if (updates.some(item => item.date >= sevenDays && item.date <= today)) {
      heading.append(element("span", "profile-new", "NEW"));
    }
    card.append(heading);
    if (member.bio) card.append(element("p", "", member.bio));
    if (updates.length) {
      const list = element("ul", "profile-updates");
      for (const update of updates) {
        const item = element("li");
        const date = element("time", "", update.date);
        date.dateTime = update.date;
        item.append(date, element("p", "", update.text));
        list.append(item);
      }
      card.append(element("h3", "updates-heading", "近期更新"), list);
    }
    const related = button(`查看她的相关生肉原帖（${memberCounts.get(member.id) || 0} 条）`, () => openMember(member.id), "secondary");
    card.append(related);
    return card;
  });
  byId("profile-cards").replaceChildren(...cards);
}

const groupLabels = ["≠ME 现役", "选秀候选生", "姐妹团"];
function rebuildProfileControls() {
  const previous=memberFilter.value; byId("profile-groups").replaceChildren(); memberFilter.replaceChildren(new Option("全部成员", ""));
  for (const [index,group] of groups.entries()) {
    const choice=button(groupLabels[index] || group.name,()=>{profileGroup=index;renderProfiles();}); choice.dataset.choice=index; byId("profile-groups").append(choice);
    const options=document.createElement("optgroup"); options.label=group.name; for(const member of group.members) options.append(new Option(member.name,member.id)); memberFilter.append(options);
  }
  memberFilter.value=previous;
}
rebuildProfileControls();

function postKey(post) { return post.id || post.url; }

function savedPosts() {
  return [...favorites.values()].map(post => originalsByUrl.get(learningUrl(post)) || feedById.get(post.id) || post);
}

function hasUnknownVocab(post) {
  return Object.values(post.highlights || {}).some(matches => matches.some(([, , term]) => {
    const entry = typeof term === "string" ? vocabByWord.get(term) : vocab[term];
    return entry && !remembered.has(entry.word);
  }));
}

function filterPosts({ preferred = null } = {}) {
  studyDirty = false;
  setChoices(byId("study-sources"), studySource);
  byId("mond-filters").hidden = !["all", "mond"].includes(studySource);
  const mond = posts.filter(post => (!membersOnly.checked || post.has_member) &&
    (!newOnly.checked || latestBatch.has(postKey(post))));
  const saved = savedPosts();
  const sources = { all: [...saved, ...automaticStudy, ...mond], mond, auto: automaticStudy, saved };
  const query = readerSearch?.value || "";
  const matching = sources[studySource].filter(post =>
    (!memberFilter.value || (post.tags || []).includes(memberFilter.value)) &&
    (!unknownOnly?.checked || hasUnknownVocab(post)) &&
    (!unreadOnly?.checked || isPostUnread(post, read, legacyReadIds)) &&
    matchesSearchQuery(post, query, notes, members));
  const dateKey = post => (post.published_at || post.created_at || "").slice(0, 19);
  filtered = [...new Map(matching.map(post => [learningUrl(post), post])).values()]
    .sort((a, b) => dateKey(b).localeCompare(dateKey(a)));
  history = [];
  activePost = filtered.find(post => learningUrl(post) === preferred) || filtered[0] || null;
  renderPost();
}

function showDefinition(term, trigger) {
  const alreadyOpen = !definition.hidden && definitionTrigger === trigger;
  closeDefinition();
  if (alreadyOpen) return;
  definitionTrigger = trigger;
  definitionTerm = term;
  trigger.setAttribute("aria-expanded", "true");
  byId("definition-word").textContent = term.word;
  byId("definition-reading").textContent = term.reading;
  const catEl = byId("definition-category");
  if (catEl) {
    catEl.textContent = term.category || "";
    catEl.hidden = !term.category;
  }
  byId("definition-meaning").textContent = term.meaning;
  renderUsageNote(byId("definition-usage"), term.note);
  byId("definition-audio").replaceChildren(audioControls(term.reading || term.word));
  updateDefinitionProgress();
  definition.hidden = false;
  if (trigger === document.activeElement) byId("close-definition").focus({ preventScroll: true });
}

function closeDefinition(restoreFocus = false) {
  definition.hidden = true;
  if (definitionTrigger) {
    definitionTrigger.setAttribute("aria-expanded", "false");
    if (restoreFocus) definitionTrigger.focus({ preventScroll: true });
  }
  definitionTrigger = null;
  definitionTerm = null;
}

function renderOriginal(target, text, highlights = []) {
  const fragment = document.createDocumentFragment();
  // The builder records character offsets. Array.from keeps emoji as one character.
  const characters = Array.from(text || "");
  let offset = 0;
  for (const [start, end, term] of highlights) {
    const entry = typeof term === "string" ? vocabByWord.get(term) : vocab[term];
    if (!entry) continue;
    const matched = characters.slice(start, end).join("");
    fragment.append(characters.slice(offset, start).join(""));
    const control = button(matched, () => showDefinition(entry, control), "word-hit");
    control.setAttribute("aria-expanded", "false");
    control.setAttribute("aria-controls", "definition");
    fragment.append(control);
    offset = end;
  }
  fragment.append(characters.slice(offset).join(""));
  target.replaceChildren(fragment);
  if (!text) target.append(element("span", "", "暂缺正文"));
}

function updatePostProgress() {
  const done = postReadKeys(activePost).some(key => read.has(key));
  byId("post-progress").textContent = done ? "已读 / 已掌握" : "标为已读/已掌握";
  byId("post-progress").setAttribute("aria-pressed", done);
}

function postReadKeys(post) {
  const key = learningUrl(post);
  return [postKey(post), legacyReadIds.get(key)].filter(Boolean);
}

function renderPost() {
  closeDefinition();
  byId("no-post").hidden = Boolean(activePost);
  byId("post-card").hidden = !activePost;
  byId("reader-actions").hidden = !activePost;
  byId("random").disabled = filtered.length < 2;
  byId("result-label").textContent = activePost ?
    `第 ${filtered.indexOf(activePost) + 1} 条 · 共 ${filtered.length} 条` : "共 0 条";
  if (!activePost) {
    byId("no-post").textContent = studySource === "saved" && !savedPosts().length ?
      "还没有收藏。可以在吃瓜页把帖子收入学习库。" : studySource === "mond" && newOnly.checked && !latestBatch.size ?
      "暂无增量批次。关闭「仅看最近新增」即可浏览存档。" : "没有符合筛选条件的原帖。";
    return;
  }
  const isGossip = isFeedPost(activePost);
  const meta = isGossip ? feedMetadata(activePost) : [
    element("span", "name-tag", "Mond"),
    element("span", "mond-source", activePost.source_name || "tomoko_equall"),
    element("span", "", activePost.created_at.slice(0, 10) || "日期不详")
  ];
  if (!isGossip) {
    for (const name of resolveMemberNames(activePost.tags, members)) meta.push(element("span", "name-tag", name));
    if (latestBatch.has(postKey(activePost))) meta.push(element("span", "name-tag", "最近新增"));
  }
  byId("post-meta").replaceChildren(...meta);
  byId("question-icon").hidden = isGossip;
  byId("answer-icon").hidden = isGossip;
  byId("question-label").textContent = isGossip ? "标题" : "提问";
  byId("answer-label").textContent = isGossip ? "摘要" : "回答";
  const highlights = activePost.highlights || {};
  renderOriginal(byId("question"), isGossip ? activePost.title : activePost.question, highlights[isGossip ? "title" : "question"]);
  renderOriginal(byId("answer"), isGossip ? activePost.snippet : activePost.answer, highlights[isGossip ? "snippet" : "answer"]);
  for (const id of ["question", "answer"]) {
    const text = byId(id).textContent;
    byId(id + "-audio").replaceChildren(...(text ? [audioControls(text)] : []));
  }
  const note = noteDetails(activePost);
  byId("reader-note")?.replaceChildren(...(note ? [note] : []));
  byId("post-link").hidden = !setSource(byId("post-link"), activePost.url);
  byId("previous").disabled = !history.length && filtered.indexOf(activePost) === 0;
  byId("next").disabled = filtered.indexOf(activePost) === filtered.length - 1;
  updatePostProgress();
}

function scrollToPost() {
  byId("result-label").scrollIntoView({ block: "start" });
}

function randomPost() {
  if (filtered.length < 2) return;
  const index = filtered.indexOf(activePost);
  const draw = Math.floor(Math.random() * (filtered.length - 1));
  history.push(activePost);
  activePost = filtered[draw >= index ? draw + 1 : draw];
  renderPost();
  scrollToPost();
}

byId("previous").addEventListener("click", () => {
  activePost = history.pop() || filtered[filtered.indexOf(activePost) - 1];
  renderPost();
  scrollToPost();
});
byId("post-progress").addEventListener("click", () => {
  const keys = postReadKeys(activePost);
  if (keys.some(key => read.has(key))) keys.forEach(key => read.delete(key));
  else read.add(keys[0]);
  saveProgress("read", read);
  if (unreadOnly?.checked) {
    filterPosts();
    return;
  }
  updatePostProgress();
});
for (const input of [membersOnly, memberFilter, newOnly]) input.addEventListener("change", filterPosts);
unknownOnly?.addEventListener("change", filterPosts);
unreadOnly?.addEventListener("change", filterPosts);
readerSearch?.addEventListener("input", () => filterPosts());
document.querySelector(".reader-filters")?.addEventListener("submit", event => event.preventDefault());
for (const control of byId("study-sources").children) control.addEventListener("click", () => {
  studySource = control.dataset.choice;
  filterPosts();
});
byId("random").addEventListener("click", randomPost);
byId("next").addEventListener("click", () => {
  const next = filtered[filtered.indexOf(activePost) + 1];
  if (!next) return;
  history = [];
  activePost = next;
  renderPost();
  scrollToPost();
});
byId("close-definition").addEventListener("click", () => closeDefinition(true));
function updateDefinitionProgress() {
  const known = remembered.has(definitionTerm.word);
  const control = byId("definition-progress");
  control.textContent = known ? "已记住 · 标为还不熟" : "还不熟 · 标为已记住";
}

byId("definition-progress").addEventListener("click", () => {
  if (!definitionTerm) return;
  const { word } = definitionTerm;
  const known = !remembered.has(word);
  const previous = cards.get(word);
  // Word popovers change mastery without counting as a flashcard review.
  cards.set(word, { step: known ? 1 : 0, due: Date.now() + (known ? MASTER_DAYS[0] * DAY : 0),
    reviewed: previous?.reviewed || 0 });
  setVocabProgress(word, known);
  selectVocabGroup(vocabGroup);
  updateDefinitionProgress();
});
byId("definition-to-dict")?.addEventListener("click", () => {
  if (!definitionTerm) return;
  const targetWord = definitionTerm.word;
  closeDefinition();
  practiceMode = "browse";
  dictating = false;
  vocabGroup = "全部";
  const searchEl = byId("vocab-search");
  if (searchEl) searchEl.value = targetWord;
  shownVocab = VOCAB_PAGE_SIZE;
  showTab("flashcards");
  selectVocabGroup("全部");
  window.scrollTo(0, 0);
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !definition.hidden) closeDefinition(true);
});
document.addEventListener("pointerdown", event => {
  if (!definition.hidden && !definition.contains(event.target) && !event.target.closest(".word-hit")) closeDefinition();
});

function renderUsageNote(container, note) {
  if (!container) return;
  const rows = typeof parseUsageNote === "function" ? parseUsageNote(note) : [];
  if (!rows.length) {
    container.replaceChildren();
    container.hidden = true;
    return;
  }
  const list = element("span", "usage-list");
  for (const row of rows) {
    const line = element("span", "usage-row");
    if (row.label) {
      const warn = row.label === "注意" || row.label === "语气";
      line.append(element("span", warn ? "usage-tag usage-tag-warn" : "usage-tag", row.label));
    }
    line.append(element("span", "usage-text", row.text));
    list.append(line);
  }
  container.replaceChildren(list);
  container.hidden = false;
}

function renderHighlightedQuote(target, text, term, extraForms = []) {
  const parts = typeof highlightTermParts === "function" ? highlightTermParts(text, term, undefined, extraForms) : [{ text, hit: false }];
  const frag = document.createDocumentFragment();
  for (const part of parts) {
    if (part.hit) frag.append(element("mark", "term-hit", part.text));
    else frag.append(part.text);
  }
  target.replaceChildren(frag);
}

function buildExampleFigure(example, term) {
  const figure = element("figure");
  const quote = element("blockquote");
  quote.lang = "ja";
  const extraForms = typeof example.cloze === "string" && example.cloze.trim() ? [example.cloze.trim()] : [];
  renderHighlightedQuote(quote, example.text, term, extraForms);
  figure.append(quote, audioControls(example.text, "朗读原句"));
  if (typeof example.note === "string" && example.note.trim()) {
    figure.append(element("p", "example-note", example.note.trim()));
  }
  const link = element("a", "", "查看原帖");
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  const collection = typeof example.collection === "string" ? example.collection.trim() : "";
  if (setSource(link, example.url)) {
    const caption = element("figcaption", "", collection ? `${collection} · ` : "");
    const original = originalsByUrl.get(learningUrl(example));
    if (original) caption.append(button("站内精读", () => openOriginal(original), "secondary"), " ");
    caption.append(link);
    figure.append(caption);
  } else if (collection) {
    figure.append(element("figcaption", "example-source", collection));
  }
  return figure;
}

let dictating = false;
let dictationCandidates = [];
let dictationCandidateIndex = 0;
const answerInput = byId("dictation-input");
const result = byId("dictation-result");

function currentDictationCandidate() {
  return dictationCandidates[dictationCandidateIndex] || dictationCandidates[0] || null;
}

function renderDictationCandidate(term) {
  const candidate = currentDictationCandidate();
  if (!candidate) return;
  const metaEl = byId("dictation-meta");
  const sourceEl = byId("dictation-source");
  const switchBtn = byId("dictation-switch");
  const collection = typeof candidate.example?.collection === "string" ? candidate.example.collection.trim() : "";
  if (sourceEl) sourceEl.textContent = collection;
  if (switchBtn) {
    switchBtn.hidden = dictationCandidates.length <= 1;
    switchBtn.textContent = `换一句 (${dictationCandidateIndex + 1}/${dictationCandidates.length})`;
  }
  if (metaEl) metaEl.hidden = !collection && dictationCandidates.length <= 1;
  byId("dictation-quote").textContent = candidate.masked;
  byId("dictation-meaning").textContent = term.meaning;
  byId("dictation-audio").replaceChildren(audioControls(candidate.text, "朗读原句"));
  answerInput.value = "";
  result.textContent = "";
  const exNoteEl = byId("dictation-example-note");
  if (exNoteEl) { exNoteEl.textContent = ""; exNoteEl.hidden = true; }
  renderUsageNote(byId("dictation-usage"), "");
}

function renderDictation(term) {
  dictationCandidates = typeof makeClozeCandidates === "function" ? makeClozeCandidates(term) : [];
  dictationCandidateIndex = 0;
  renderDictationCandidate(term);
}

function showAnswer(reveal) {
  if (!dictating || !deck.length) return;
  const term = deck[0];
  const candidate = currentDictationCandidate();
  const extraForms = candidate?.cloze ? [candidate.cloze] : [];
  const { correct, difference } = checkAnswer(term, answerInput.value, undefined, extraForms);
  if (!reveal && !correct && !difference) {
    result.textContent = "请先输入原词、活用形或假名。";
    return;
  }
  const hint = reveal ? "答案" : correct ? "答对了" : `从第 ${difference} 个字符起不同`;
  const clozeLabel = candidate?.cloze && candidate.cloze !== term.word ? ` · 句中形：${candidate.cloze}` : "";
  result.textContent = `${hint} · ${term.word}（${term.reading}）${clozeLabel}`;
  result.classList.toggle("miss", !reveal && !correct);
  const exNoteEl = byId("dictation-example-note");
  const exNote = typeof candidate?.example?.note === "string" ? candidate.example.note.trim() : "";
  if (exNoteEl) {
    exNoteEl.textContent = exNote ? `本句语境：${exNote}` : "";
    exNoteEl.hidden = !exNote;
  }
  renderUsageNote(byId("dictation-usage"), term.note);
  flipped = true;
  byId("flash-grades").hidden = false;
  answerInput.blur();
}

byId("dictation").addEventListener("submit", event => {
  event.preventDefault();
  showAnswer(false);
});
byId("reveal-answer").addEventListener("click", () => showAnswer(true));
byId("dictation-switch")?.addEventListener("click", () => {
  if (!dictating || !deck.length || dictationCandidates.length <= 1) return;
  dictationCandidateIndex = (dictationCandidateIndex + 1) % dictationCandidates.length;
  flipped = false;
  byId("flash-grades").hidden = true;
  renderDictationCandidate(deck[0]);
});
answerInput.addEventListener("input", () => {
  result.textContent = "";
  const exNoteEl = byId("dictation-example-note");
  if (exNoteEl) { exNoteEl.textContent = ""; exNoteEl.hidden = true; }
  renderUsageNote(byId("dictation-usage"), "");
  flipped = false;
  byId("flash-grades").hidden = true;
});

function renderFlashSide() {
  const term = deck[0];
  byId("flash-card").setAttribute("aria-expanded", flipped);
  const metaEl = byId("flash-meta");
  if (metaEl) {
    metaEl.replaceChildren();
    if (term.category) metaEl.append(element("span", "name-tag", term.category));
    if (Number.isFinite(term.freq) && term.freq > 0) metaEl.append(element("span", "vocab-freq", `原帖 ${term.freq} 次`));
  }
  byId("flash-word").textContent = term.word;
  byId("flash-hint").hidden = flipped;
  byId("flash-back").hidden = !flipped;
  byId("flash-examples").hidden = !flipped;
  byId("flash-grades").hidden = !flipped;
  if (!flipped) return;
  byId("flash-reading").textContent = term.reading;
  byId("flash-meaning").textContent = term.meaning;
  renderUsageNote(byId("flash-note"), term.note);
  const entries = Array.isArray(term.examples) ? term.examples : [];
  const examples = entries.filter(example => typeof example?.text === "string" && example.text.trim())
    .map(example => buildExampleFigure(example, term));
  if (!examples.length) examples.push(element("p", "", "本存档暂无包含这个词的原句。"));
  const heading = entries.some(ex => !ex?.url && ex?.collection) ? "原句例句" : "原帖例句";
  byId("flash-examples").replaceChildren(element("h2", "", heading), ...examples);
}

function vocabCard(term) {
  const card = element("article", "card vocab-card");
  const head = element("div", "vocab-head");
  const titleGroup = element("div", "vocab-title-group");
  const wordRow = element("div", "vocab-word-row");
  const wordEl = element("span", "vocab-word", term.word);
  wordEl.lang = "ja";
  wordRow.append(wordEl);
  if (term.reading) {
    const readEl = element("span", "vocab-reading", term.reading);
    readEl.lang = "ja";
    wordRow.append(readEl);
  }
  const badges = element("div", "vocab-badges");
  if (term.category) badges.append(element("span", "name-tag", term.category));
  if (Number.isFinite(term.freq) && term.freq > 0) badges.append(element("span", "vocab-freq", `原帖 ${term.freq} 次`));
  titleGroup.append(wordRow, badges);
  const known = remembered.has(term.word);
  const toggle = button(known ? "✓ 已掌握" : "标记掌握", () => {
    const nextKnown = !remembered.has(term.word);
    const previous = cards.get(term.word);
    cards.set(term.word, { step: nextKnown ? 1 : 0, due: Date.now() + (nextKnown ? MASTER_DAYS[0] * DAY : 0),
      reviewed: previous?.reviewed || 0 });
    setVocabProgress(term.word, nextKnown);
    updateFlashStats();
    updateArchiveHeader();
    if (vocabGroup === "未掌握" || vocabSort === "unmastered") renderVocabBrowser();
    else {
      toggle.textContent = nextKnown ? "✓ 已掌握" : "标记掌握";
      toggle.setAttribute("aria-pressed", nextKnown);
    }
  }, "secondary vocab-toggle");
  toggle.setAttribute("aria-pressed", known);
  head.append(titleGroup, toggle);
  card.append(head, element("p", "vocab-meaning", term.meaning));
  card.append(audioControls(term.reading || term.word, "朗读词条"));
  if (typeof term.note === "string" && term.note.trim()) {
    const usageBox = element("div", "flash-note");
    renderUsageNote(usageBox, term.note);
    card.append(usageBox);
  }
  const validExamples = (Array.isArray(term.examples) ? term.examples : [])
    .filter(example => typeof example?.text === "string" && example.text.trim());
  if (validExamples.length) {
    const exBox = element("div", "vocab-examples");
    exBox.append(buildExampleFigure(validExamples[0], term));
    if (validExamples.length > 1) {
      const more = element("details", "more-examples");
      more.append(element("summary", "", `查看更多真实原句（+${validExamples.length - 1} 条）`));
      for (const extra of validExamples.slice(1)) more.append(buildExampleFigure(extra, term));
      exBox.append(more);
    }
    card.append(exBox);
  }
  return card;
}

function getRecentWords() {
  return recentVocabSet(vocab, localPatches, sessionImportWords, Date.now());
}

function renderVocabBrowser(append = false) {
  const browser = byId("vocab-browser");
  if (!browser) return;
  const query = byId("vocab-search")?.value || "";
  const matches = filterVocab(vocab, { category: vocabGroup, query, remembered, sort: vocabSort, recentWords: getRecentWords(), batchWords: lastBatchWords });
  const list = byId("vocab-list");
  if (append) list.append(...matches.slice(shownVocab - VOCAB_PAGE_SIZE, shownVocab).map(vocabCard));
  else list.replaceChildren(...matches.slice(0, shownVocab).map(vocabCard));
  const sortLabels = { freq: "原帖高频优先", unmastered: "未掌握优先", recent: "最新收录优先", default: "默认顺序" };
  byId("vocab-browser-status").textContent = `匹配 ${matches.length} / ${vocab.length} 词 · ${sortLabels[vocabSort] || ""}`;
  byId("vocab-empty").hidden = Boolean(matches.length);
  byId("more-vocab").hidden = matches.length <= shownVocab;
}

let flashMode = "due";
let refreshTimer;

function updateArchiveHeader() {
  byId("update-label").textContent = `词库 ${vocab.length} 词 · 已掌握 ${remembered.size} 词`;
  byId("new-count").textContent = `原帖存档 ${posts.length} 条`;
  const syncVocabCount = byId("sync-vocab-count");
  if (syncVocabCount) syncVocabCount.textContent = `${vocab.length} 词`;
}

function updateFlashStats() {
  const now = Date.now();
  const { due, reviewed, known } = flashStats(vocab, cards, remembered, now);
  const rate = Math.round(known * 100 / (vocab.length || 1));
  byId("flash-due").textContent = due;
  byId("flash-reviewed").textContent = reviewed;
  byId("flash-rate").textContent = known > 0 && rate === 0 ? "<1%" : `${rate}%`;
  const progressEl = byId("flash-progress");
  progressEl.max = vocab.length || 1;
  progressEl.value = known;
  byId("flash-status").hidden = practiceMode === "browse";
  byId("flash-status").textContent = `当前 ${deck.length} 张 · 已掌握 ${known}/${vocab.length} 个词`;
  updateArchiveHeader();

  // Wake up at the next deadline or at local midnight, even with an empty deck.
  clearTimeout(refreshTimer);
  const midnight = new Date(now);
  let wake = midnight.setHours(24, 0, 0, 0);
  for (const { due } of cards.values()) if (due > now) wake = Math.min(wake, due);
  refreshTimer = setTimeout(() => {
    if (activeTab !== "flashcards") return;
    if (practiceMode === "browse" || flipped || (dictating && (answerInput.value || document.activeElement === answerInput))) updateFlashStats();
    else selectVocabGroup(vocabGroup);
  }, wake - now + 1);
}

function renderDeck() {
  flipped = false;
  const browsing = practiceMode === "browse";
  byId("flash-modes").hidden = browsing;
  byId("vocab-browser").hidden = !browsing;
  if (browsing) {
    byId("flash-body").hidden = true;
    byId("no-flash").hidden = true;
    byId("flash-grades").hidden = true;
    updateFlashStats();
    speaker.stop();
    renderVocabBrowser();
    return;
  }
  byId("flash-body").hidden = !deck.length;
  byId("no-flash").hidden = Boolean(deck.length);
  byId("flash-grades").hidden = true;
  updateFlashStats();
  speaker.stop();
  byId("no-flash").textContent = dictating
    ? "当前范围没有可挖空的原句。试试「全部词卡」或切回翻卡复习。"
    : "当前没有待刷词卡。可以切换分类、选择「全部词卡」或进入「词典用法」。";
  if (!deck.length) return;
  const term = deck[0];
  byId("dictation").hidden = !dictating;
  byId("flash-card").hidden = dictating;
  byId("flash-audio").hidden = dictating;
  byId("flash-examples").hidden = true;
  byId("next-interval").textContent = `${masteryDays(cards.get(term.word))} 天后`;
  if (dictating) renderDictation(term);
  else {
    byId("flash-audio").replaceChildren(audioControls(term.reading || term.word));
    renderFlashSide();
  }
}

function matchesGroup(term) {
  if (vocabGroup === "全部") return true;
  if (vocabGroup === "本次导入") return lastBatchWords.has(term.word);
  if (vocabGroup === "近期新收") return getRecentWords().has(term.word);
  if (vocabGroup === "未掌握") return !remembered.has(term.word);
  return term.category === vocabGroup;
}

function localPatchWordSet() {
  const words = new Set();
  for (const patch of localPatches) {
    for (const v of patch?.vocab || []) {
      if (typeof v?.word === "string" && v.word.trim()) words.add(v.word.trim());
    }
  }
  return words;
}

function selectVocabGroup(group) {
  vocabGroup = group;
  dictating = practiceMode === "dictate";
  shownVocab = VOCAB_PAGE_SIZE;
  let terms = vocab.filter(term => matchesGroup(term) && (!dictating || makeCloze(term)));
  if (group === "本次导入") {
    const order = [...lastBatchWords];
    terms = [...terms].sort((a, b) => order.indexOf(a.word) - order.indexOf(b.word));
  } else if (group === "近期新收") {
    const localWords = localPatchWordSet();
    const rank = term => lastBatchWords.has(term.word) ? 0 : sessionImportWords.has(term.word) ? 1 : localWords.has(term.word) ? 2 : 3;
    terms = [...terms].sort((a, b) => (rank(a) - rank(b)) || String(b.added_at || "").localeCompare(String(a.added_at || "")));
  }
  deck = reviewQueue(terms, cards, remembered, Date.now(), flashMode === "all");
  if (group === "本次导入" && lastBatchWords.size) {
    const order = [...lastBatchWords];
    deck = [...deck].sort((a, b) => order.indexOf(a.word) - order.indexOf(b.word));
  } else if (group === "近期新收" && sessionImportWords.size) {
    const freshBatch = deck.filter(term => sessionImportWords.has(term.word));
    const rest = deck.filter(term => !sessionImportWords.has(term.word));
    deck = [...freshBatch, ...rest];
  }
  setChoices(byId("practice-modes"), practiceMode);
  setChoices(byId("flash-modes"), flashMode);
  setChoices(byId("vocab-groups"), group);
  renderDeck();
}

function persistProgress(nextCards, nextRemembered) {
  // One authoritative write keeps the schedule and the mastery set consistent.
  localStorage.setItem(SRS_KEY, encodeProgress(nextCards, nextRemembered));
  saveProgress("vocab", nextRemembered);
  byId("storage-warning").textContent = "";
}

function setVocabProgress(word, known) {
  if (known) remembered.add(word);
  else remembered.delete(word);
  try {
    persistProgress(cards, remembered);
  } catch {
    byId("storage-warning").textContent = "进度仅在本次打开期间有效，请导出备份。";
  }
  if (unknownOnly?.checked) studyDirty = true;
}

function advanceFlash(grade) {
  if (!flipped || !deck.length) return;
  const { word } = deck[0];
  cards.set(word, schedule(cards.get(word), grade, Date.now()));
  setVocabProgress(word, grade === 3);
  if (flashMode === "all") {
    // Rotate free practice so early reviews cannot keep the same word on top.
    const current = deck.shift();
    if (matchesGroup(current)) deck.push(current);
    deck = reviewQueue(deck, cards, remembered, Date.now(), true);
    renderDeck();
  } else {
    selectVocabGroup(vocabGroup);
  }
  if (deck.length) (dictating ? answerInput : byId("flash-card")).focus({ preventScroll: true });
  else byId("flash-modes").querySelector('[aria-pressed="true"]').focus();
}

byId("open-backup").addEventListener("click", event => {
  const panel = byId("flash-backup");
  panel.hidden = !panel.hidden;
  event.currentTarget.setAttribute("aria-expanded", !panel.hidden);
});
byId("export-full-backup")?.addEventListener("click", () => {
  const status = byId("backup-status");
  const serialized = encodeFullBackup(cards, remembered, localPatches, captureInbox);
  const byteSize = new Blob([serialized]).size;
  if (byteSize > MAX_FULL_BACKUP_BYTES) {
    status.textContent = `完整备份体积（${(byteSize / 1048576).toFixed(1)} MB）超出单文件导入上限（${MAX_FULL_BACKUP_BYTES / 1048576} MB），请先清理旧补丁或分批导出。`;
    return;
  }
  const blob = new Blob([serialized], { type: "application/json" });
  const link = element("a");
  link.href = URL.createObjectURL(blob);
  link.download = `mond-full-backup-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  status.textContent = "已导出完整本机备份。";
});
byId("export-progress").addEventListener("click", () => {
  const blob = new Blob([encodeProgress(cards, remembered)], { type: "application/json" });
  const link = element("a");
  link.href = URL.createObjectURL(blob);
  link.download = `mond-progress-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});
byId("import-progress").addEventListener("click", () => byId("progress-file").click());
byId("progress-file").addEventListener("change", async event => {
  const file = event.target.files[0];
  if (!file) return;
  event.target.value = "";
  const status = byId("backup-status");
  status.textContent = "";
  let next;
  try {
    if (file.size > MAX_FULL_BACKUP_BYTES) throw Error();
    const rawText = await file.text();
    next = decodeAnyBackup(rawText);
    if (next.version === 1 && file.size > MAX_PROGRESS_BYTES) throw Error();
    if (next.version === 2) {
      // Dry-run patch overlay before touching localStorage so invalid patches can never brick startup.
      const trial = JSON.parse(JSON.stringify(baseData));
      for (const patch of next.localPatches) mergeOverlay(trial, patch);
    }
  } catch {
    status.textContent = "无法导入，请选择有效的 v1 进度备份（≤2 MB）或 v2 完整备份（≤8 MB）。原进度已保留。";
    return;
  }
  const summary = next.version === 2
    ? `完整备份含 ${next.cards.size} 条调度记录、${next.remembered.size} 个已掌握词、${next.localPatches.length} 批本机私有补丁、${next.inbox.length} 条待精讲。替换本机数据？`
    : `备份含 ${next.cards.size} 条调度记录、${next.remembered.size} 个已掌握词。替换本机闪卡进度？`;
  if (!confirm(summary)) return;
  const prevStorage = [SRS_KEY, "mond-notebook-vocab", localKey, CAPTURE_INBOX_KEY].map(key => {
    try { return [key, localStorage.getItem(key)]; } catch { return [key, null]; }
  });
  const prevPatches = localPatches;
  const prevInbox = captureInbox;
  try {
    persistProgress(next.cards, next.remembered);
    if (next.version === 2) {
      localPatches = next.localPatches;
      saveLocal();
      captureInbox = next.inbox;
      saveInbox();
    }
  } catch {
    localPatches = prevPatches;
    captureInbox = prevInbox;
    for (const [key, val] of prevStorage) {
      try {
        if (val === null) localStorage.removeItem(key);
        else localStorage.setItem(key, val);
      } catch {}
    }
    status.textContent = "无法写入浏览器存储，已回滚并保留原数据。";
    return;
  }
  ({ cards, remembered } = next);
  studyDirty = true;
  if (next.version === 2) {
    lastBatchWords.clear();
    patchBridge.refresh();
    document.dispatchEvent(new Event("mond-inbox-changed"));
    status.textContent = "已恢复完整本机备份（进度、私有词条与待精讲）。";
  } else {
    selectVocabGroup(vocabGroup);
    status.textContent = "已恢复闪卡进度。";
  }
});

function rebuildVocabControls() {
  byId("vocab-groups").replaceChildren();
  const recent = getRecentWords();
  const categories = ["全部"];
  if (lastBatchWords.size > 0) categories.push("本次导入");
  if (recent.size > 0) categories.push("近期新收");
  categories.push(...new Set(vocab.map(term => term.category)), "未掌握");
  for (const group of categories) {
    const label = group === "本次导入"
      ? `🎯 本次导入 (${lastBatchWords.size})`
      : group === "近期新收"
        ? `✨ 近期新收 (${recent.size})`
        : group;
    const choice = button(label, () => selectVocabGroup(group));
    choice.dataset.choice = group;
    byId("vocab-groups").append(choice);
  }
}
rebuildVocabControls();
for (const control of byId("practice-modes").children) {
  control.addEventListener("click", () => {
    practiceMode = control.dataset.choice;
    dictating = practiceMode === "dictate";
    selectVocabGroup(vocabGroup);
  });
}
byId("vocab-search")?.addEventListener("input", () => {
  shownVocab = VOCAB_PAGE_SIZE;
  renderVocabBrowser();
});
byId("vocab-sort")?.addEventListener("change", event => {
  vocabSort = event.target.value;
  shownVocab = VOCAB_PAGE_SIZE;
  renderVocabBrowser();
});
byId("more-vocab")?.addEventListener("click", () => {
  shownVocab += VOCAB_PAGE_SIZE;
  renderVocabBrowser(true);
});
byId("flash-card").addEventListener("click", () => {
  flipped = !flipped;
  renderFlashSide();
});
for (const control of byId("flash-modes").children) {
  control.addEventListener("click", () => {
    flashMode = control.dataset.choice;
    selectVocabGroup(vocabGroup);
  });
}
["again", "fuzzy", "remember"].forEach((id, index) => {
  byId(id).addEventListener("click", () => advanceFlash(index + 1));
});
document.addEventListener("keydown", event => {
  if (activeTab !== "flashcards" || practiceMode === "browse" || !deck.length || event.defaultPrevented || event.isComposing ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.target.isContentEditable ||
      event.target.closest("input, textarea, select, dialog, [role=textbox]") || byId("sync-sheet").open || byId("capture-sheet")?.open) return;
  if (!dictating && !event.target.closest(".audio-controls") && (event.code === "Space" || event.key === " ")) {
    event.preventDefault();
    if (!event.repeat) byId("flash-card").click();
  } else if (flipped && ["1", "2", "3"].includes(event.key)) {
    event.preventDefault();
    if (!event.repeat) advanceFlash(Number(event.key));
  }
});

updateArchiveHeader();
byId("batch-label").textContent = update.latest_batch_at_local ? `${update.latest_batch_at_local} · ${latestBatch.size} 条` : "暂无增量批次";
renderProfiles();
renderGossip();
filterPosts();
selectVocabGroup("全部");

const patchBridge={
  get patches(){return localPatches;}, groups,vocab,notes,feed,posts,url:normalizeUrl,findMember,
  getInbox(){return captureInbox;},
  setInbox(next){captureInbox=next; try{saveInbox();}catch{throw Error("无法保存待精讲列表，请检查浏览器存储权限或空间");} document.dispatchEvent(new Event("mond-inbox-changed"));},
  markSessionWords(words){for(const w of words || []) if(typeof w==="string" && w.trim()) sessionImportWords.add(w.trim());},
  startRecentStudy(words){
    lastBatchWords.clear();
    for(const w of words || []) if(typeof w==="string" && w.trim()) lastBatchWords.add(w.trim());
    this.markSessionWords(words);
    practiceMode="flip";
    dictating=false;
    flashMode="all";
    rebuildVocabControls();
    showTab("flashcards");
    selectVocabGroup(lastBatchWords.size ? "本次导入" : getRecentWords().size ? "近期新收" : "全部");
    window.scrollTo(0, 0);
  },
  add(patch){
    localPatches.push(patch);
    try{saveLocal();}catch(e){localPatches.pop(); throw Error("无法保存本机补丁，请检查浏览器存储权限或空间");}
    this.markSessionWords((patch.vocab || []).map(v => v.word));
    this.refresh();
  },
  clear(){localPatches=[]; sessionImportWords.clear(); lastBatchWords.clear(); saveLocal(); this.refresh();},
  refresh(){
    const next=JSON.parse(JSON.stringify(baseData)); for(const patch of localPatches) mergeOverlay(next,patch);
    groups.splice(0,groups.length,...next.groups); vocab.splice(0,vocab.length,...next.vocab); vocabByWord.clear(); vocab.forEach(v=>vocabByWord.set(v.word,v));
    members.clear(); memberCounts.clear(); for(const g of groups) for(const m of g.members){members.set(m.id,m);} for(const [id,count] of countMemberTags(posts,members)) memberCounts.set(id,count);
    notes.clear(); for(const [url,n] of Object.entries(next.notes)){const key=learningUrl({url}); if(!notes.has(key) || n.source==="curated") notes.set(key,n);}
    refreshStudyFlags();
    profileGroup=Math.min(profileGroup,groups.length-1); rebuildProfileControls(); rebuildVocabControls(); renderProfiles(); renderGossip(); filterPosts(); selectVocabGroup(vocabGroup); document.dispatchEvent(new Event("mond-patches-changed"));
  }
};

if (location.protocol !== "file:" && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" })
    .catch(error => console.warn("Service worker registration failed", error));
}
