"use strict";

function normalizeUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw Error("无效原帖 URL：" + value);
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || /\s/.test(value)) {
    throw Error("无效原帖 URL：" + value);
  }
  url.hash = "";
  url.pathname = url.pathname.replace(/\/+$/, "") || "/";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_|fbclid$|gclid$)/i.test(key)) url.searchParams.delete(key);
  }
  const pairs = [...url.searchParams.entries()].sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0
  );
  url.search = new URLSearchParams(pairs).toString();
  return url.href;
}

function learningUrl(post) {
  try {
    return normalizeUrl(post.url);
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

function countMemberTags(posts, members) {
  const counts = new Map([...members.keys()].map(id => [id, 0]));
  for (const post of posts || []) {
    for (const tag of post?.tags || []) {
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }
  return counts;
}

function resolveMemberNames(tags, members) {
  const names = [];
  for (const tag of tags || []) {
    const name = members.get(tag)?.name;
    if (name) names.push(name);
  }
  return names;
}

function matchesSearchQuery(post, query, notes, members) {
  const normalized = String(query || "").trim().normalize("NFKC").toLowerCase();
  if (!normalized) return true;
  const terms = normalized.split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const note = notes?.get(learningUrl(post));
  const parts = [
    post?.question,
    post?.answer,
    post?.title,
    post?.snippet,
    note?.zh_summary,
    note?.gossip_point,
    ...resolveMemberNames(post?.tags, members || new Map()),
  ];
  const haystack = parts.filter(Boolean).join("\n").normalize("NFKC").toLowerCase();
  return terms.every(term => haystack.includes(term));
}

function isPostUnread(post, readSet, legacyReadIds) {
  const key = learningUrl(post);
  const keys = [post?.id || post?.url, legacyReadIds?.get(key)].filter(Boolean);
  return !keys.some(k => readSet.has(k));
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { normalizeUrl, learningUrl, formatAnalysis, schedule, reviewQueue, flashStats, encodeProgress, decodeProgress, loadFlashProgress, countMemberTags, resolveMemberNames, matchesSearchQuery, isPostUnread };
}
