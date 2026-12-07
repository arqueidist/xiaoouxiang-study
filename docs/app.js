"use strict";

const byId = id => document.getElementById(id);
const payload = JSON.parse(byId("site-data").textContent);
const { posts, groups, vocab, update } = payload;
const isFeedPost = post => post && typeof post.id === "string" && typeof post.title === "string" && typeof post.url === "string";
const feed = Array.isArray(payload.feed) ? payload.feed.filter(isFeedPost) : [];
const feedGroups = Array.isArray(payload.feed_groups) ? payload.feed_groups : [];
const nonMondEnabled = Boolean(payload.enable_non_mond_feeds);
const availableFeedGroups = [...new Set(feed.map(post => post.group).filter(Boolean))];
const availableFeedSources = [...new Set(feed.map(post => post.source_type).filter(Boolean))];
const defaultFeedSource = availableFeedSources.includes("Mond") ? "Mond" : "全部";
const feedById = new Map(feed.map(post => [post.id, post]));
const vocabByWord = new Map(vocab.map(term => [term.word, term]));
const PAGE_SIZE = 16;
const members = new Map(groups.flatMap(group => group.members.map(member => [member.id, member])));
const memberCounts = new Map([...members.keys()].map(id => [id, 0]));
for (const post of posts) {
  for (const tag of post.tags) memberCounts.set(tag, memberCounts.get(tag) + 1);
}
const latestBatch = new Set(update.latest_batch_ids);
const tabs = [...document.querySelectorAll(".tabs [role=tab]")];
const membersOnly = byId("members-only");
const memberFilter = byId("member-filter");
const newOnly = byId("new-only");
const unknownOnly = byId("unknown-only");
const definition = byId("definition");

let profileGroup = 0;
let filtered = [];
let history = [];
let activePost = null;
let definitionTrigger = null;
let vocabGroup = "全部";
let deck = [];
let flipped = false;
let feedGroup = "全部";
let feedSource = defaultFeedSource;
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
const remembered = loadProgress("vocab");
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

function learningUrl(post) {
  try {
    const url = new URL(post.url);
    url.hash = "";
    url.pathname = url.pathname.replace(/\/+$/, "");
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$)/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    return url.href;
  } catch {
    return postKey(post);
  }
}

const automaticStudy = feed.filter(post => post.auto_study);
const notes = new Map();
for (const [url, note] of Object.entries(payload.notes || {})) {
  const key = learningUrl({ url });
  if (!notes.has(key) || note.source === "curated") notes.set(key, note);
}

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
  closeDefinition();
  if (id === "reader" && studyDirty) filterPosts();
  for (const tab of tabs) {
    const active = tab.getAttribute("aria-controls") === id;
    byId(tab.getAttribute("aria-controls")).hidden = !active;
    tab.setAttribute("aria-selected", active);
    tab.tabIndex = active ? 0 : -1;
  }
  window.scrollTo(0, 0);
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
  filterPosts();
  showTab("reader");
  memberFilter.focus({ preventScroll: true });
}

function feedMetadata(post) {
  const utc = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}):\d{2}(?:\+00:00|Z)$/.exec(post.published_at);
  const labelTime = post.published_label || (utc && `${utc[1]} ${utc[2]} UTC`);
  const time = labelTime ? element("time", "", labelTime) : element("span", "", "发布时间未提供");
  if (labelTime) time.dateTime = post.published_at;
  const meta = [element("span", "name-tag", post.group), element("span", "name-tag", post.source_type)];
  const label = (post.source_name || "").replace(/^ガルちゃん · /, "");
  if (label && label !== post.group) meta.push(element("span", "", label));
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

function gossipCard(post) {
  const highlights = post.highlights || {};
  const article = element("article", "card gossip-card");
  const meta = element("div", "post-meta");
  meta.append(...feedMetadata(post));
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
  const footer = element("footer", "post-footer");
  const star = button("", () => toggleFavorite(post, star), "secondary");
  updateStar(star, post);
  const link = element("a", "", "看原帖 ↗");
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  footer.append(star);
  if (setSource(link, post.url)) footer.append(link);
  article.append(footer);
  const note = noteDetails(post);
  if (note) article.append(note);
  return article;
}

function renderGossip(append = false) {
  closeDefinition();
  const matches = feed.filter(post => (feedGroup === "全部" || post.group === feedGroup) &&
    (feedSource === "全部" || post.source_type === feedSource));
  const list = byId("gossip-list");
  if (append) list.append(...matches.slice(shownFeed - PAGE_SIZE, shownFeed).map(gossipCard));
  else list.replaceChildren(...matches.slice(0, shownFeed).map(gossipCard));
  const message = feed.length ? "当前阵营和来源组合没有话题。" : "吃瓜流暂时没有可用话题，请稍后刷新。";
  const allSources = feedGroup === "全部" && feedSource === defaultFeedSource;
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
  const unitLabel = !nonMondEnabled && defaultFeedSource === "Mond" ? "条 Mond 问答" : "条话题";
  byId("feed-status").textContent = `${matches.length} ${unitLabel} · 按发布时间排序`;
  byId("more-gossip").hidden = matches.length <= shownFeed;
  setChoices(byId("feed-groups"), feedGroup);
  setChoices(byId("feed-sources"), feedSource);
}

const showGroupStrip = nonMondEnabled || availableFeedGroups.length > 1;
const showSourceStrip = nonMondEnabled || availableFeedSources.length > 1;
byId("feed-groups").hidden = !showGroupStrip;
byId("feed-sources").hidden = !showSourceStrip;

for (const [id, options] of [["feed-groups", ["全部", ...feedGroups]], ["feed-sources", ["全部", "まとめ", "ガルちゃん", "Mond"]]]) {
  for (const choice of options) {
    const label = choice === "AKB48" ? choice : choice.replace(/46$/, "");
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
  feedSource = defaultFeedSource;
  shownFeed = PAGE_SIZE;
  renderGossip();
  if (!byId("feed-groups").hidden && byId("feed-groups").firstElementChild) {
    byId("feed-groups").firstElementChild.focus();
  }
}
const resetFeedButton = byId("reset-feed");
if (resetFeedButton) resetFeedButton.addEventListener("click", resetFeed);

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
    const related = button(`查看她的相关生肉原帖（${memberCounts.get(member.id)} 条）`, () => openMember(member.id), "secondary");
    card.append(related);
    return card;
  });
  byId("profile-cards").replaceChildren(...cards);
}

const groupLabels = ["≠ME 现役", "选秀候选生", "姐妹团"];
for (const [index, group] of groups.entries()) {
  const choice = button(groupLabels[index] || group.name, () => {
    profileGroup = index;
    renderProfiles();
  });
  choice.dataset.choice = index;
  byId("profile-groups").append(choice);
  const options = document.createElement("optgroup");
  options.label = group.name;
  for (const member of group.members) options.append(new Option(member.name, member.id));
  memberFilter.append(options);
}
memberFilter.prepend(new Option("全部成员", ""));
memberFilter.value = "";

function postKey(post) { return post.id || post.url; }

function savedPosts() {
  return [...favorites.values()].map(post => feedById.get(post.id) || post);
}

function hasUnknownVocab(post) {
  return Object.values(post.highlights || {}).some(matches => matches.some(([, , term]) => {
    const entry = typeof term === "string" ? vocabByWord.get(term) : vocab[term];
    return entry && !remembered.has(entry.word);
  }));
}

function filterPosts() {
  studyDirty = false;
  setChoices(byId("study-sources"), studySource);
  byId("mond-filters").hidden = !["all", "mond"].includes(studySource);
  const mond = posts.filter(post => (!membersOnly.checked || post.has_member) &&
    (!newOnly.checked || latestBatch.has(postKey(post))));
  const saved = savedPosts();
  const sources = { all: [...saved, ...automaticStudy, ...mond], mond, auto: automaticStudy, saved };
  const matching = sources[studySource].filter(post =>
    (!memberFilter.value || (post.tags || []).includes(memberFilter.value)) &&
    (!unknownOnly?.checked || hasUnknownVocab(post)));
  const dateKey = post => (post.published_at || post.created_at || "").slice(0, 19);
  filtered = [...new Map(matching.map(post => [learningUrl(post), post])).values()]
    .sort((a, b) => dateKey(b).localeCompare(dateKey(a)));
  history = [];
  activePost = filtered[0] || null;
  renderPost();
}

function showDefinition(term, trigger) {
  const alreadyOpen = !definition.hidden && definitionTrigger === trigger;
  closeDefinition();
  if (alreadyOpen) return;
  definitionTrigger = trigger;
  trigger.setAttribute("aria-expanded", "true");
  byId("definition-word").textContent = term.word;
  byId("definition-reading").textContent = term.reading;
  byId("definition-meaning").textContent = term.meaning;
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
  const done = read.has(postKey(activePost));
  byId("post-progress").textContent = done ? "已读 / 已掌握" : "标为已读/已掌握";
  byId("post-progress").setAttribute("aria-pressed", done);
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
  const meta = isGossip ? feedMetadata(activePost) : [element("span", "name-tag", "Mond"), element("span", "", activePost.created_at.slice(0, 10) || "日期不详")];
  if (!isGossip) {
    for (const tag of activePost.tags) meta.push(element("span", "name-tag", members.get(tag).name));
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
  const note = noteDetails(activePost);
  byId("reader-note")?.replaceChildren(...(note ? [note] : []));
  byId("post-link").hidden = !setSource(byId("post-link"), activePost.url);
  byId("previous").disabled = !history.length && filtered.indexOf(activePost) === 0;
  byId("next").disabled = filtered.length < 2;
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
  const key = postKey(activePost);
  if (read.has(key)) read.delete(key);
  else read.add(key);
  saveProgress("read", read);
  updatePostProgress();
});
for (const input of [membersOnly, memberFilter, newOnly]) input.addEventListener("change", filterPosts);
unknownOnly?.addEventListener("change", filterPosts);
for (const control of byId("study-sources").children) control.addEventListener("click", () => {
  studySource = control.dataset.choice;
  filterPosts();
});
for (const id of ["random", "next"]) byId(id).addEventListener("click", randomPost);
byId("close-definition").addEventListener("click", () => closeDefinition(true));
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !definition.hidden) closeDefinition(true);
});
document.addEventListener("pointerdown", event => {
  if (!definition.hidden && !definition.contains(event.target) && !event.target.closest(".word-hit")) closeDefinition();
});

function renderFlashSide() {
  const term = deck[0];
  byId("flash-card").setAttribute("aria-expanded", flipped);
  byId("flash-word").textContent = term.word;
  byId("flash-hint").hidden = flipped;
  byId("flash-back").hidden = !flipped;
  byId("flash-examples").hidden = !flipped;
  if (!flipped) return;
  byId("flash-reading").textContent = term.reading;
  byId("flash-meaning").textContent = term.meaning;
  const examples = term.examples.map(example => {
    const figure = element("figure");
    const quote = element("blockquote", "", example.text);
    quote.lang = "ja";
    figure.append(quote);
    const link = element("a", "", "查看原帖");
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    if (setSource(link, example.url)) {
      const caption = element("figcaption", "", `${example.collection} · `);
      caption.append(link);
      figure.append(caption);
    }
    return figure;
  });
  if (!examples.length) examples.push(element("p", "", "本存档暂无包含这个词的原句。"));
  byId("flash-examples").replaceChildren(element("h2", "", "原帖例句"), ...examples);
}

function renderDeck() {
  flipped = false;
  byId("flash-body").hidden = !deck.length;
  byId("no-flash").hidden = Boolean(deck.length);
  byId("flash-status").textContent = `当前 ${deck.length} 张 · 已记住 ${vocab.filter(term => remembered.has(term.word)).length}/${vocab.length} 个词`;
  if (deck.length) renderFlashSide();
}

function selectVocabGroup(group) {
  vocabGroup = group;
  deck = vocab.filter(term => group === "全部" || term.category === group ||
    group === "未掌握" && !remembered.has(term.word));
  setChoices(byId("vocab-groups"), group);
  renderDeck();
}

function advanceFlash(known) {
  const term = deck.shift();
  if (known) remembered.add(term.word);
  else remembered.delete(term.word);
  saveProgress("vocab", remembered);
  if (unknownOnly?.checked) studyDirty = true;
  if (!(known && vocabGroup === "未掌握")) deck.push(term);
  renderDeck();
  if (!deck.length) byId("vocab-groups").querySelector('[aria-pressed="true"]').focus();
}

for (const group of ["全部", ...new Set(vocab.map(term => term.category)), "未掌握"]) {
  const choice = button(group, () => selectVocabGroup(group));
  choice.dataset.choice = group;
  byId("vocab-groups").append(choice);
}
byId("flash-card").addEventListener("click", () => {
  flipped = !flipped;
  renderFlashSide();
});
byId("again").addEventListener("click", () => advanceFlash(false));
byId("remember").addEventListener("click", () => advanceFlash(true));

byId("update-label").textContent = update.updated_at_local ? `更新于 ${update.updated_at_local} | Mond 共 ${posts.length} 条` : `Mond 共 ${posts.length} 条`;
byId("new-count").textContent = `本次新增 ${update.new_count} 条`;
byId("batch-label").textContent = update.latest_batch_at_local ? `${update.latest_batch_at_local} · ${latestBatch.size} 条` : "暂无增量批次";
renderProfiles();
renderGossip();
filterPosts();
selectVocabGroup("全部");

if (location.protocol !== "file:" && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" })
    .catch(error => console.warn("Service worker registration failed", error));
}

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
