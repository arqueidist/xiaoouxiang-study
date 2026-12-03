"use strict";

const byId = id => document.getElementById(id);
const { posts, groups, vocab, update } = JSON.parse(byId("site-data").textContent);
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
const definition = byId("definition");

let profileGroup = 0;
let filtered = [];
let history = [];
let activePost = null;
let definitionTrigger = null;
let vocabGroup = "全部";
let deck = [];
let flipped = false;

function loadProgress(key) {
  try {
    const saved = JSON.parse(localStorage.getItem(`mond-notebook-${key}`));
    return new Set(Array.isArray(saved) ? saved : []);
  } catch {
    return new Set();
  }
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
    if (url.origin !== "https://mond.how" || !url.pathname.startsWith("/topics/")) return false;
    link.href = url.href;
    return true;
  } catch {
    return false;
  }
}

function showTab(id) {
  closeDefinition();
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
  membersOnly.checked = true;
  memberFilter.value = id;
  newOnly.checked = false;
  filterPosts();
  showTab("reader");
  memberFilter.focus({ preventScroll: true });
}

function renderProfiles() {
  setChoices(byId("profile-groups"), profileGroup);
  const cards = groups[profileGroup].members.map(member => {
    const card = element("article", "card profile-card");
    const heading = element("div", "profile-heading");
    const name = element("h2", "", member.name);
    name.lang = "ja";
    heading.append(name);
    if (member.display) heading.append(element("span", "", member.display));
    const related = button(`查看她的相关生肉原帖（${memberCounts.get(member.id)} 条）`, () => openMember(member.id), "secondary");
    card.append(heading, element("p", "", member.bio), related);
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

function filterPosts() {
  filtered = posts.filter(post => (!membersOnly.checked || post.has_member) &&
    (!memberFilter.value || post.tags.includes(memberFilter.value)) &&
    (!newOnly.checked || latestBatch.has(postKey(post))));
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
  const characters = Array.from(text);
  let offset = 0;
  for (const [start, end, term] of highlights) {
    const matched = characters.slice(start, end).join("");
    fragment.append(characters.slice(offset, start).join(""));
    const control = button(matched, () => showDefinition(vocab[term], control), "word-hit");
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
    byId("no-post").textContent = newOnly.checked && !latestBatch.size ?
      "暂无增量批次。关闭「仅看最近新增」即可浏览存档。" : "没有符合筛选条件的原帖。";
    return;
  }
  const meta = [element("span", "", activePost.created_at.slice(0, 10) || "日期不详")];
  for (const tag of activePost.tags) meta.push(element("span", "name-tag", members.get(tag).name));
  if (latestBatch.has(postKey(activePost))) meta.push(element("span", "name-tag", "最近新增"));
  byId("post-meta").replaceChildren(...meta);
  for (const field of ["question", "answer"]) renderOriginal(byId(field), activePost[field], activePost.highlights[field]);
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
      const caption = element("figcaption");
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

byId("update-label").textContent = `更新于 ${update.updated_at_local} | 共 ${posts.length} 条`;
byId("new-count").textContent = `本次新增 ${update.new_count} 条`;
byId("batch-label").textContent = update.latest_batch_at_local ? `${update.latest_batch_at_local} · ${latestBatch.size} 条` : "暂无增量批次";
renderProfiles();
filterPosts();
selectVocabGroup("全部");

if (location.protocol !== "file:" && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(error => console.warn("Service worker registration failed", error));
}
