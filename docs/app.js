"use strict";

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
    return post.id || post.url;
  }
}

function postTime(post) {
  const stamp = post.created_at?.trim() || "";
  const date = Date.parse(/[zZ]$|[+-]\d{2}:?\d{2}$/.test(stamp) || !stamp.includes("T") ? stamp : stamp + "Z");
  const local = Number.isFinite(date) ? new Date(date + 8 * 3600000).toISOString() : "";
  return { date, day: local.slice(0, 10), label: local ? local.slice(0, 16).replace("T", " ") : "日期不详" };
}

function formatAnalysis(posts, members) {
  const seen = new Set(), ids = new Set(), sections = [];
  for (const post of posts) {
    const key = learningUrl(post);
    if (seen.has(key) || (post.id && ids.has(post.id))) continue;
    seen.add(key);
    ids.add(post.id);
    const { day, label } = postTime(post);
    const names = (post.tags || []).map(id => members.get(id)?.name || id);
    sections.push([
      `## ${sections.length + 1}. ID：${post.id || key}`,
      `来源：Mond · ${post.source_name || "tomoko_equall"}`,
      `时间：${label}${day ? "（北京时间）" : ""}`,
      `成员标签：${names.join("、") || "无"}`,
      `原帖 URL：${post.url}`, "", "原提问：", post.question, "", "回答全文：", post.answer
    ].join("\n"));
  }
  return [
    `# Mond 精读分析包（已选 ${sections.length} 条）`,
    "请按四步分析：先讲瓜 → 再拆词 → 更新成员档案 → 最后给 patch.json。",
    "用中文说明背景与语气，按饭圈黑话、SNS高频词列出假名、释义和原句。只记录偶像本人，不做粉丝画像。",
    "沿用团名 ≠ME 现役、选秀候选生（名無しのシンデレラ）、姐妹团小瓜。仅输出有内容的项目，notes 用原帖完整 URL 作键。",
    '末尾用 JSON 代码块，格式如 {"vocab":[{"word":"词","reading":"读音","meaning":"中文含义","category":"饭圈黑话"}],"profiles":[{"group":"≠ME 现役","name":"成员姓名","aliases":["别名"],"bio":"简介","update":{"date":"2026-01-01","text":"更新内容"}}],"notes":{"https://example.com/post":{"zh_summary":"中文摘要","gossip_point":"瓜点","study_worthy":true}}}。aliases 和 bio 可省略。',
    "", sections.join("\n\n"), ""
  ].join("\n");
}

const SRS_KEY = "mond-notebook-flash-srs-v1";
const MASTER_DAYS = [3, 7, 14, 30];
const DAY = 86400000;
const MAX_PROGRESS_BYTES = 2 * 1024 * 1024;

function masteryDays(card) {
  return MASTER_DAYS[Math.min(card?.step || 0, MASTER_DAYS.length - 1)];
}

function schedule(card, grade, now) {
  const step = grade === 3 ? Math.min((card?.step || 0) + 1, MASTER_DAYS.length) : 0;
  const delay = grade === 1 ? 600000 : grade === 2 ? DAY : masteryDays(card) * DAY;
  return { step, due: now + delay, reviewed: now };
}

function reviewQueue(terms, cards, remembered, now, all) {
  const overdue = [], fresh = [], later = [];
  for (const term of terms) {
    const card = cards.get(term.word);
    if (card && card.due <= now) overdue.push(term);
    else if (!card && !remembered.has(term.word)) fresh.push(term);
    else if (all) later.push(term);
  }
  overdue.sort((a, b) => cards.get(a.word).due - cards.get(b.word).due);
  return [...overdue, ...fresh, ...later];
}

function flashStats(terms, cards, remembered, now) {
  const today = new Date(now).toDateString();
  let due = 0, reviewed = 0, known = 0;
  for (const { word } of terms) {
    const card = cards.get(word);
    if (card?.due <= now) due++;
    if (card?.reviewed && new Date(card.reviewed).toDateString() === today) reviewed++;
    if (remembered.has(word)) known++;
  }
  return { due, reviewed, known };
}

function encodeProgress(cards, remembered) {
  return JSON.stringify({ version: 1, cards: [...cards].map(([word, card]) => ({ word, ...card })),
    remembered: [...remembered] });
}

function decodeProgress(text) {
  const invalid = () => { throw Error("闪卡进度格式错误或版本不支持"); };
  if (typeof text !== "string" || text.length > MAX_PROGRESS_BYTES) invalid();
  const value = JSON.parse(text);
  const validWord = word => typeof word === "string" && word.trim() && word.length <= 512;
  const validTime = time => Number.isSafeInteger(time) && time >= 0 && time < 253402300800000;
  if (value?.version !== 1 || Object.keys(value).length !== 3 ||
      !Array.isArray(value.cards) || !Array.isArray(value.remembered) ||
      !value.remembered.every(validWord)) invalid();
  const remembered = new Set(value.remembered), cards = new Map();
  if (remembered.size !== value.remembered.length) invalid();
  for (const row of value.cards) {
    if (!row || Object.keys(row).length !== 4) invalid();
    const { word, step, due, reviewed } = row;
    if (!validWord(word) || cards.has(word) || !Number.isInteger(step) || step < 0 || step > MASTER_DAYS.length ||
        !validTime(due) || !validTime(reviewed) || due < reviewed || remembered.has(word) !== (step > 0)) invalid();
    cards.set(word, { step, due, reviewed });
  }
  return { cards, remembered };
}

function loadFlashProgress(legacy, getItem) {
  const fallback = { cards: new Map(), remembered: new Set(legacy.filter(word => typeof word === "string" && word.trim())) };
  try {
    const text = getItem(SRS_KEY);
    return text === null ? fallback : decodeProgress(text);
  } catch {
    return { ...fallback, warning: "无法读取闪卡进度，已回退到原有已掌握记录。可从备份恢复。" };
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { formatAnalysis, schedule, reviewQueue, flashStats, encodeProgress, decodeProgress, loadFlashProgress };
}

"use strict";

function normalizeAnswer(value) {
  return (value || "").normalize("NFKC").replace(/\s+/gu, "").toLowerCase()
    .replace(/[ァ-ヶ]/gu, c => String.fromCodePoint(c.codePointAt(0) - 96));
}

function checkAnswer(term, input) {
  const answer = normalizeAnswer(input);
  const choices = [term.word, term.reading].filter(Boolean).map(normalizeAnswer);
  if (!answer) return { correct: false, difference: 0 };
  if (choices.includes(answer)) return { correct: true, difference: 0 };
  let prefix = 0;
  for (const expected of choices) {
    const chars = [...expected];
    let i = 0;
    for (const c of answer) {
      if (c !== chars[i]) break;
      i++;
    }
    prefix = Math.max(prefix, i);
  }
  return { correct: false, difference: prefix + 1 };
}

function makeCloze(term) {
  // Only use quotes where the dictionary form fits the blank (no guessed inflections).
  const word = term.word?.normalize("NFKC").trim();
  if (!word || !Array.isArray(term.examples)) return null;
  const pattern = new RegExp(word.replace(/[.*+?^$()|[\]\\]/g, "\\$&"), "giu");
  for (const example of term.examples) {
    const text = example?.text;
    if (typeof text !== "string") continue;
    const sentence = text.normalize("NFKC");
    const masked = sentence.replace(pattern, "____");
    if (masked !== sentence && /[\p{L}\p{N}]/u.test(sentence.replace(pattern, ""))) {
      return { text, masked };
    }
  }
  return null;
}

function japaneseVoice(voices, offline) {
  const japanese = voices.filter(v => /^ja(?:[-_]|$)/i.test(v.lang) && (!offline || v.localService));
  const exact = japanese.filter(v => /^ja[-_]jp$/i.test(v.lang));
  const pool = exact.length ? exact : japanese;
  return pool.find(v => v.localService) || pool[0];
}

function createSpeaker(host) {
  let current;
  function stop() {
    if (!current) return;
    current = null;
    try { host.speechSynthesis.cancel(); } catch {}
  }
  function speak(text, slow, notify) {
    stop();
    try {
      const synth = host.speechSynthesis;
      if (!synth?.getVoices || !synth.speak || !host.SpeechSynthesisUtterance) {
        return notify("此浏览器不支持朗读，仍可看例句练习。");
      }
      const offline = host.navigator?.onLine === false;
      const voice = japaneseVoice(synth.getVoices(), offline);
      if (!voice) return notify(offline ? "离线朗读需要安装本机日语语音。" :
        "暂未找到日语语音，请稍后重试或在系统中安装日语语音。");
      const utterance = new host.SpeechSynthesisUtterance(text);
      utterance.lang = "ja-JP";
      utterance.voice = voice;
      utterance.rate = slow ? 0.8 : 1;
      utterance.onend = () => { if (current === utterance) current = null; };
      utterance.onerror = () => {
        if (current !== utterance) return;
        current = null;
        notify("朗读失败，请检查日语语音包或网络后重试。");
      };
      current = utterance;
      synth.speak(utterance);
    } catch {
      current = null;
      notify("暂时无法朗读，请检查浏览器和系统语音设置。");
    }
  }
  // Some engines populate voices asynchronously. Refresh the list on each tap.
  try { host.speechSynthesis?.getVoices(); } catch {}
  return { speak, stop };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { normalizeAnswer, checkAnswer, makeCloze, japaneseVoice, createSpeaker };
}

"use strict";

const byId = id => document.getElementById(id);
const payload = JSON.parse(byId("site-data").textContent);
const { posts, update } = payload;
const baseData = { groups: payload.groups, vocab: payload.vocab, notes: payload.notes || {} };
const groups = [], vocab = [], localKey = "mond-notebook-local-patches";
let localPatches = [];
try { const saved = JSON.parse(localStorage.getItem(localKey) || "[]"); if (Array.isArray(saved)) localPatches = saved; } catch {}
const memberKey = value => value.normalize("NFKC").toLowerCase().replace(/ß/g,"ss").replace(/ς/g,"σ");
function patchUrl(value) {
  const url = new URL(value);
  if (!["http:","https:"].includes(url.protocol) || url.username || url.password || /\s/.test(value)) throw Error("无效原帖 URL：" + value);
  url.hash=""; url.pathname=url.pathname.replace(/\/+$/,"") || "/";
  for (const key of [...url.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$)/i.test(key)) url.searchParams.delete(key);
  const pairs=[...url.searchParams.entries()].sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:a[1]<b[1]?-1:a[1]>b[1]?1:0);
  url.search=new URLSearchParams(pairs).toString(); return url.href;
}
function findMember(group,name) {
  const key=memberKey(name), members=group?.members || [];
  let found=members.filter(m=>memberKey(m.name)===key);
  if (!found.length) found=members.filter(m=>(m.aliases || []).some(a=>memberKey(a)===key));
  if (found.length>1) throw Error(`成员名称有歧义，请改用全名：${group.name} / ${name}`);
  return found[0];
}
function mergeOverlay(target,patch) {
  for (const item of patch.vocab || []) {
    const word = item.word.trim();
    if (target.vocab.some(term => term.word === word)) continue;
    target.vocab.push({
      word, reading: item.reading.trim(), meaning: item.meaning.trim(),
      category: item.category.trim(), added_at: new Date().toISOString().slice(0, 10), examples: []
    });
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
    const key=patchUrl(url); for (const old of Object.keys(target.notes)) if (patchUrl(old)===key) delete target.notes[old];
    target.notes[url]={zh_summary:note.zh_summary,gossip_point:note.gossip_point,study_worthy:note.study_worthy,source:"curated"};
  }
}
function remainingPatch(patch) {
  const remain={vocab:[],profiles:[],notes:{}};
  remain.vocab=(patch.vocab || []).filter(v=>!baseData.vocab.some(x=>x.word===v.word.trim()));
  remain.profiles=(patch.profiles || []).filter(p=>{const g=baseData.groups.find(x=>x.name===p.group.trim()),m=findMember(g,p.name.trim()); return !m || !(m.recent_updates || []).some(u=>u.date===p.update.date.trim() && u.text===p.update.text.trim()) || (p.aliases || []).some(a=>!(m.aliases || []).includes(a.trim()));});
  for (const [url,n] of Object.entries(patch.notes || {})) {const existing=Object.entries(baseData.notes).find(([u,v])=>patchUrl(u)===patchUrl(url) && v.source==="curated"); if (!existing || ["zh_summary","gossip_point","study_worthy"].some(k=>existing[1][k]!==n[k])) remain.notes[url]=n;}
  return remain;
}
function saveLocal() { if(localPatches.length) localStorage.setItem(localKey,JSON.stringify(localPatches)); else localStorage.removeItem(localKey); }
try {
  // A later local note supersedes an earlier one, even after the later note reaches the static build.
  const laterNotes=new Set();
  for(let i=localPatches.length-1;i>=0;i--){const p=localPatches[i]; if(!p.notes) continue; for(const url of Object.keys(p.notes)){const key=patchUrl(url); if(laterNotes.has(key)) delete p.notes[url]; else laterNotes.add(key);}}
  localPatches=localPatches.map(remainingPatch).filter(p=>p.vocab.length || p.profiles.length || Object.keys(p.notes).length); saveLocal();
} catch {}
const initialData=JSON.parse(JSON.stringify(baseData)); for(const patch of localPatches) mergeOverlay(initialData,patch);
groups.push(...initialData.groups); vocab.push(...initialData.vocab);

const isFeedPost = post => post && typeof post.id === "string" && typeof post.title === "string" && typeof post.url === "string";
const feed = Array.isArray(payload.feed) ? payload.feed.filter(post => isFeedPost(post) && post.source_type === "Mond") : [];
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
let definitionTerm = null;
let activeTab = "gossip";
const tabScroll = new Map();
let vocabGroup = "全部";
let deck = [];
let flipped = false;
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
  return feed.filter(post => (feedGroup === "全部" || post.group === feedGroup) &&
    (feedSource === "全部" || post.source_name === feedSource));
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
  const message = feed.length ? "当前阵营和来源组合没有话题。" : "吃瓜流暂时没有可用话题，请稍后刷新。";
  const allSources = feedGroup === "全部" && feedSource === "全部";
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
  shownFeed = PAGE_SIZE;
  renderGossip();
  if (!byId("feed-groups").hidden && byId("feed-groups").firstElementChild) {
    byId("feed-groups").firstElementChild.focus();
  } else if (!byId("feed-sources").hidden) {
    byId("feed-sources").firstElementChild?.focus();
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
  const matching = sources[studySource].filter(post =>
    (!memberFilter.value || (post.tags || []).includes(memberFilter.value)) &&
    (!unknownOnly?.checked || hasUnknownVocab(post)));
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
  byId("definition-meaning").textContent = term.meaning;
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
  updatePostProgress();
});
for (const input of [membersOnly, memberFilter, newOnly]) input.addEventListener("change", filterPosts);
unknownOnly?.addEventListener("change", filterPosts);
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
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !definition.hidden) closeDefinition(true);
});
document.addEventListener("pointerdown", event => {
  if (!definition.hidden && !definition.contains(event.target) && !event.target.closest(".word-hit")) closeDefinition();
});

let dictating = false;
const answerInput = byId("dictation-input");
const result = byId("dictation-result");

function renderDictation(term) {
  const quote = makeCloze(term);
  byId("dictation-quote").textContent = quote.masked;
  byId("dictation-meaning").textContent = term.meaning;
  byId("dictation-audio").replaceChildren(audioControls(quote.text, "朗读原句"));
  answerInput.value = "";
  result.textContent = "";
}

function showAnswer(reveal) {
  if (!dictating || !deck.length) return;
  const term = deck[0];
  const { correct, difference } = checkAnswer(term, answerInput.value);
  if (!reveal && !correct && !difference) {
    result.textContent = "请先输入原词或假名。";
    return;
  }
  const hint = reveal ? "答案" : correct ? "答对了" : `从第 ${difference} 个字符起不同`;
  result.textContent = `${hint} · ${term.word}（${term.reading}）`;
  result.classList.toggle("miss", !reveal && !correct);
  flipped = true;
  byId("flash-grades").hidden = false;
  answerInput.blur();
}

byId("dictation").addEventListener("submit", event => {
  event.preventDefault();
  showAnswer(false);
});
byId("reveal-answer").addEventListener("click", () => showAnswer(true));
answerInput.addEventListener("input", () => {
  result.textContent = "";
  flipped = false;
  byId("flash-grades").hidden = true;
});

function renderFlashSide() {
  const term = deck[0];
  byId("flash-card").setAttribute("aria-expanded", flipped);
  byId("flash-word").textContent = term.word;
  byId("flash-hint").hidden = flipped;
  byId("flash-back").hidden = !flipped;
  byId("flash-examples").hidden = !flipped;
  byId("flash-grades").hidden = !flipped;
  if (!flipped) return;
  byId("flash-reading").textContent = term.reading;
  byId("flash-meaning").textContent = term.meaning;
  const entries = Array.isArray(term.examples) ? term.examples : [];
  const examples = entries.filter(example => typeof example?.text === "string" && example.text.trim()).map(example => {
    const figure = element("figure");
    const quote = element("blockquote", "", example.text);
    quote.lang = "ja";
    figure.append(quote, audioControls(example.text, "朗读原句"));
    const link = element("a", "", "查看原帖");
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    if (setSource(link, example.url)) {
      const caption = element("figcaption", "", `${example.collection} · `);
      const original = originalsByUrl.get(learningUrl(example));
      if (original) caption.append(button("站内精读", () => openOriginal(original), "secondary"), " ");
      caption.append(link);
      figure.append(caption);
    }
    return figure;
  });
  if (!examples.length) examples.push(element("p", "", "本存档暂无包含这个词的原句。"));
  byId("flash-examples").replaceChildren(element("h2", "", "原帖例句"), ...examples);
}

let flashMode = "due";
let refreshTimer;

function updateFlashStats() {
  const now = Date.now();
  const { due, reviewed, known } = flashStats(vocab, cards, remembered, now);
  const rate = Math.round(known * 100 / (vocab.length || 1));
  byId("flash-due").textContent = due;
  byId("flash-reviewed").textContent = reviewed;
  byId("flash-rate").textContent = `${rate}%`;
  byId("flash-progress").value = rate;
  byId("flash-status").textContent = `当前 ${deck.length} 张 · 已掌握 ${known}/${vocab.length} 个词`;

  // Wake up at the next deadline or at local midnight, even with an empty deck.
  clearTimeout(refreshTimer);
  const midnight = new Date(now);
  let wake = midnight.setHours(24, 0, 0, 0);
  for (const { due } of cards.values()) if (due > now) wake = Math.min(wake, due);
  refreshTimer = setTimeout(() => {
    if (activeTab !== "flashcards") return;
    if (flipped || (dictating && (answerInput.value || document.activeElement === answerInput))) updateFlashStats();
    else selectVocabGroup(vocabGroup);
  }, wake - now + 1);
}

function renderDeck() {
  flipped = false;
  byId("flash-body").hidden = !deck.length;
  byId("no-flash").hidden = Boolean(deck.length);
  byId("flash-grades").hidden = true;
  updateFlashStats();
  speaker.stop();
  byId("no-flash").textContent = dictating
    ? "当前范围没有可挖空的原句。试试「全部词卡」或切回翻卡模式。"
    : "当前没有待刷词卡。可以切换分类或选择「全部词卡」。";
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
  return vocabGroup === "全部" || term.category === vocabGroup ||
    (vocabGroup === "未掌握" && !remembered.has(term.word));
}

function selectVocabGroup(group) {
  vocabGroup = group;
  const terms = vocab.filter(term => matchesGroup(term) && (!dictating || makeCloze(term)));
  deck = reviewQueue(terms, cards, remembered, Date.now(), flashMode === "all");
  setChoices(byId("practice-modes"), dictating ? "dictate" : "flip");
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
    if (file.size > MAX_PROGRESS_BYTES) throw Error();
    next = decodeProgress(await file.text());
  } catch {
    status.textContent = "无法导入，请选择有效的 v1 闪卡备份（最大 2 MB）。原进度已保留。";
    return;
  }
  if (!confirm(`备份含 ${next.cards.size} 条调度记录、${next.remembered.size} 个已掌握词。替换本机闪卡进度？`)) return;
  try {
    persistProgress(next.cards, next.remembered);
  } catch {
    status.textContent = "无法写入浏览器存储，原进度已保留。";
    return;
  }
  ({ cards, remembered } = next);
  studyDirty = true;
  selectVocabGroup(vocabGroup);
  status.textContent = "已恢复闪卡进度。";
});

function rebuildVocabControls() {
  byId("vocab-groups").replaceChildren();
  for(const group of ["全部",...new Set(vocab.map(term=>term.category)),"未掌握"]) {const choice=button(group,()=>selectVocabGroup(group)); choice.dataset.choice=group; byId("vocab-groups").append(choice);}
}
rebuildVocabControls();
for (const control of byId("practice-modes").children) {
  control.addEventListener("click", () => {
    dictating = control.dataset.choice === "dictate";
    selectVocabGroup(vocabGroup);
  });
}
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
  if (activeTab !== "flashcards" || !deck.length || event.defaultPrevented || event.isComposing ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.target.isContentEditable ||
      event.target.closest("input, textarea, select, dialog, [role=textbox]") || byId("sync-sheet").open) return;
  if (!dictating && !event.target.closest(".audio-controls") && (event.code === "Space" || event.key === " ")) {
    event.preventDefault();
    if (!event.repeat) byId("flash-card").click();
  } else if (flipped && ["1", "2", "3"].includes(event.key)) {
    event.preventDefault();
    if (!event.repeat) advanceFlash(Number(event.key));
  }
});

byId("update-label").textContent = update.updated_at_local ? `更新 ${update.updated_at_local} · Mond ${posts.length} 条` : `Mond 共 ${posts.length} 条`;
byId("new-count").textContent = `本次新增 ${update.new_count} 条`;
byId("batch-label").textContent = update.latest_batch_at_local ? `${update.latest_batch_at_local} · ${latestBatch.size} 条` : "暂无增量批次";
renderProfiles();
renderGossip();
filterPosts();
selectVocabGroup("全部");

const patchBridge={
  get patches(){return localPatches;}, groups,vocab,notes,feed,posts,url:patchUrl,findMember,
  add(patch){localPatches.push(patch); try{saveLocal();}catch(e){localPatches.pop(); throw Error("无法保存本机补丁，请检查浏览器存储权限或空间");} this.refresh();},
  clear(){localPatches=[]; saveLocal(); this.refresh();},
  refresh(){
    const next=JSON.parse(JSON.stringify(baseData)); for(const patch of localPatches) mergeOverlay(next,patch);
    groups.splice(0,groups.length,...next.groups); vocab.splice(0,vocab.length,...next.vocab); vocabByWord.clear(); vocab.forEach(v=>vocabByWord.set(v.word,v));
    members.clear(); memberCounts.clear(); for(const g of groups) for(const m of g.members){members.set(m.id,m); memberCounts.set(m.id,0);} for(const p of posts) for(const tag of p.tags) if(memberCounts.has(tag)) memberCounts.set(tag,memberCounts.get(tag)+1);
    notes.clear(); for(const [url,n] of Object.entries(next.notes)){const key=learningUrl({url}); if(!notes.has(key) || n.source==="curated") notes.set(key,n);}
    refreshStudyFlags();
    profileGroup=Math.min(profileGroup,groups.length-1); rebuildProfileControls(); rebuildVocabControls(); renderProfiles(); renderGossip(); filterPosts(); selectVocabGroup(vocabGroup); document.dispatchEvent(new Event("mond-patches-changed"));
  }
};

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
    const range = byId("export-range"), from = byId("export-date-from"), to = byId("export-date-to");
    const source = byId("export-source");
    const list = byId("export-list"), fallback = byId("copy-fallback"), status = byId("copy-status");
    const selected = new Set();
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
    const render = () => {
      byId("export-custom-dates").hidden = range.value !== "custom";
      pending = candidates.filter(item => notes.get(item.key)?.source !== "curated");
      visible = pending.filter(item => inRange(item) && (!source?.value || item.account === source.value));
      byId("export-summary").textContent = `📋 选帖导出（待精读 ${pending.length} 条）`;
      for (const key of selected) if (notes.get(key)?.source === "curated") selected.delete(key);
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
        for (const id of item.post.tags.slice(0, 3)) {
          const member = members.get(id);
          if (member) meta.append(element("span", "export-badge export-badge-member", member.name));
        }
        const preview = element("span", "export-preview", item.post.question || item.post.answer); preview.lang = "ja";
        body.append(meta, preview); row.append(input, body); rows.append(row);
        input.dataset.key = item.key;
      }
      if (!visible.length) rows.append(element("p", "empty", "这个范围内没有待精读帖子。"));
      list.replaceChildren(rows);
      fallback.hidden = true; status.textContent = ""; refreshStatus();
    };
    const choose = (items, clearAll = false) => {
      if (clearAll) selected.clear();
      else for (const item of visible) selected.delete(item.key);
      for (const item of items) selected.add(item.key);
      list.querySelectorAll("input[type=checkbox]").forEach(input => { input.checked = selected.has(input.dataset.key); });
      fallback.hidden = true; status.textContent = ""; refreshStatus();
    };
    if (!candidates.some(item => inRange(item) && notes.get(item.key)?.source !== "curated")) range.value = "all";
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
    for(const v of vs){for(const f of ["word","reading","meaning","category"]) textField(v,f); if(!["饭圈黑话","SNS高频词"].includes(v.category.trim())) throw Error("无效 category："+v.category+"；仅允许饭圈黑话或 SNS高频词");}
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
  function preview(p,multiple){
    const lines=[], words=new Set(patchBridge.vocab.map(v=>v.word)), added=[]; let skipped=0;
    for(const v of p.vocab || []) {const w=v.word.trim(); if(words.has(w)) skipped++; else {added.push(w); words.add(w);}}
    lines.push(`词库：新增 ${added.length} 条、跳过已存在 ${skipped} 条${added.length ? "；新增："+added.join("、") : ""}`);
    const gs=JSON.parse(JSON.stringify(patchBridge.groups)), updated=new Set(); let warning=false;
    for(const x of p.profiles || []) {let g=gs.find(g=>g.name===x.group.trim()); if(!g){g={name:x.group.trim(),members:[]};gs.push(g); warning=true;} let m=patchBridge.findMember(g,x.name.trim()); if(!m){m={name:x.name.trim(),aliases:[]};g.members.push(m);warning=true;} updated.add(g.name+"/"+m.name); m.aliases=[...new Set([...m.aliases,...(x.aliases||[]).map(a=>a.trim())])];}
    lines.push(`档案：更新 ${updated.size} 位成员${warning ? "；⚠️ 将新建成员/分组，请核对拼写" : ""}`);
    const urls=Object.keys(p.notes || {}), siteUrls=new Set([...patchBridge.feed,...patchBridge.posts].filter(x=>x.url).map(x=>patchBridge.url(x.url)));
    lines.push(`精读笔记：写入 ${urls.length} 条；覆盖已有精修 ${urls.filter(u=>patchBridge.notes.get(patchBridge.url(u))?.source==="curated").length} 条；未匹配站内原帖 ${urls.filter(u=>!siteUrls.has(patchBridge.url(u))).length} 条`);
    if(multiple) lines.push("已选用多个代码块中的最后一个合法补丁。"); importPreview.replaceChildren(...lines.map(line=>element("p","",line))); importPreview.hidden=false;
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
  byId("import-apply-cloud").addEventListener("click",async()=>{
    if(cloudBusy || !parsedPatch) return; const token=readToken(); if(!token){importStatus.textContent="请到下方设置 Actions 读写 Token；也可先点「仅在本机立即生效」。";return;}
    const compact=JSON.stringify(parsedPatch); if(compact.length>55000){importStatus.textContent="超出 GitHub Actions 单次输入上限，请点「下载 patch.json」或分批导入。";return;}
    const requestId=Date.now().toString(36)+Math.random().toString(36).slice(2,10), patch=parsedPatch;
    const cloudBtn=byId("import-apply-cloud");
    try { patchBridge.add(patch); } catch(e){importStatus.textContent=e.message;return;}
    cloudBusy=true; cloudBtn.disabled=true; importStatus.textContent="已暂存本机，正在提交云端导入…";
    importRunLink.href=`https://github.com/${repository}/actions/workflows/import_patch.yml`; importRunLink.hidden=false;
    const start=Date.now(); let runId=null;
    try {
      try {
        const res=await github("/workflows/import_patch.yml/dispatches",token,{method:"POST",body:JSON.stringify({ref:"main",inputs:{patch_json:compact,sync_id:requestId}})});
        if(res && Number.isSafeInteger(res.workflow_run_id) && res.workflow_run_id>0){runId=res.workflow_run_id; importRunLink.href=`https://github.com/${repository}/actions/runs/${runId}`;}
        importStatus.textContent="已提交云端，排队中…";
      } catch(e){
        if(rejected(e)){importStatus.textContent=tokenError+" 补丁仍保存在本机。"; return;}
        if(e.status && e.status<500){importStatus.textContent=`GitHub 未接受补丁请求（HTTP ${e.status}${e.detail ? "："+e.detail : ""}）。补丁仍保存在本机。`; return;}
        importStatus.textContent="暂未收到提交确认，正在查询云端是否已开始运行…";
      }
      while(Date.now()-start<20*60_000){
        await new Promise(resolve=>setTimeout(resolve,interval));
        const currentToken=readToken(); if(!currentToken){importStatus.textContent="Token 已清除，可到 GitHub 查看运行。补丁仍保存在本机。"; return;}
        let run=null;
        try {
          if(runId) run=await github(`/runs/${runId}`,currentToken);
          else {const listing=await github("/workflows/import_patch.yml/runs?branch=main&event=workflow_dispatch&per_page=20",currentToken); run=(listing.workflow_runs || []).find(r=>r.display_title===`补丁导入 ${requestId}`);}
        } catch(e){
          if(rejected(e) && !(e.status===404 && runId && Date.now()-start<60_000)){importStatus.textContent=tokenError+" 补丁仍保存在本机。"; return;}
          importStatus.textContent="网络波动，暂时无法读取进度，10 秒后自动重试…（云端可能仍在运行）";
          continue;
        }
        if(!run){importStatus.textContent="云端排队中，10 秒后继续查询…"; continue;}
        runId=run.id; importRunLink.href=`https://github.com/${repository}/actions/runs/${run.id}`; importRunLink.hidden=false;
        if(run.status==="completed"){
          if(run.conclusion==="success"){importStatus.textContent="云端导入和部署成功，正在清缓存并重载…"; await clearSiteCaches(); reloadLatest(); return;}
          importStatus.textContent=`云端运行结束（${run.conclusion || "未知"}），请点击下方链接查看；补丁仍保存在本机。`; return;
        }
        importStatus.textContent=run.status==="in_progress" ? "云端合并与部署中…" : `云端排队中（${run.status}）…`;
      }
      importStatus.textContent="等待云端超时，请点击下方链接查看运行状态；补丁仍保存在本机。";
    } finally {cloudBusy=false; cloudBtn.disabled=!parsedPatch;}
  });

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
