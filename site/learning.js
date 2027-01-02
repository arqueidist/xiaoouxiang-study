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
const CAPTURE_INBOX_KEY = "mond-notebook-capture-inbox-v1";
const CAPTURE_SOURCE_KEY = "mond-notebook-capture-last-source";
const MASTER_DAYS = [3, 7, 14, 30];
const DAY = 86400000;
const MAX_PROGRESS_BYTES = 2 * 1024 * 1024;
const MAX_FULL_BACKUP_BYTES = 8 * 1024 * 1024;
const MAX_INBOX_ITEMS = 200;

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

const VOCAB_CATEGORIES = ["饭圈黑话", "SNS高频词", "口语表达", "敬语/タメ口切换"];

function normalizeVocabExamples(raw) {
  if (!Array.isArray(raw)) return [];
  const result = [];
  const byText = new Map();
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const text = typeof item.text === "string" ? item.text.trim() : "";
    if (!text) continue;
    const key = text.normalize("NFKC");
    const collection = typeof item.collection === "string" ? item.collection.trim() : "";
    const url = typeof item.url === "string" ? item.url.trim() : "";
    const note = typeof item.note === "string" ? item.note.trim() : "";
    const cloze = typeof item.cloze === "string" ? item.cloze.trim() : "";
    const existing = byText.get(key);
    if (existing) {
      if (collection && !existing.collection) existing.collection = collection;
      if (url && !existing.url) existing.url = url;
      if (note && !existing.note) existing.note = note;
      if (cloze && !existing.cloze) existing.cloze = cloze;
      continue;
    }
    const record = { text, collection, url };
    if (note) record.note = note;
    if (cloze) record.cloze = cloze;
    byText.set(key, record);
    result.push(record);
  }
  return result;
}

function validateVocabEntry(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    throw Error("vocab 的每一项必须是对象");
  }
  for (const f of ["word", "reading", "meaning", "category"]) {
    const v = entry[f];
    if (typeof v !== "string" || !v.trim()) throw Error(`${f} 必须是非空字符串`);
  }
  if (!VOCAB_CATEGORIES.includes(entry.category.trim())) {
    throw Error(`无效 category：${entry.category}；仅允许 ${VOCAB_CATEGORIES.join("、")}`);
  }
  if (entry.examples !== undefined && entry.examples !== null) {
    if (!Array.isArray(entry.examples)) throw Error("examples 必须是数组");
    for (const ex of entry.examples) {
      if (!ex || typeof ex !== "object" || Array.isArray(ex)) throw Error("examples 的每一项必须是对象");
      const extra = Object.keys(ex).filter(k => !["text", "collection", "url", "note", "cloze"].includes(k));
      if (extra.length) throw Error("examples 包含未知字段：" + extra.join("、"));
      if (typeof ex.text !== "string" || !ex.text.trim()) throw Error("examples[].text 必须是非空字符串");
      if (ex.collection !== undefined && ex.collection !== null && typeof ex.collection !== "string") throw Error("examples[].collection 必须是字符串");
      if (ex.url !== undefined && ex.url !== null) {
        if (typeof ex.url !== "string") throw Error("examples[].url 必须是字符串");
        if (ex.url.trim()) normalizeUrl(ex.url.trim());
      }
      if (ex.note !== undefined && ex.note !== null && typeof ex.note !== "string") throw Error("examples[].note 必须是字符串");
      if (ex.cloze !== undefined && ex.cloze !== null && typeof ex.cloze !== "string") throw Error("examples[].cloze 必须是字符串");
    }
  }
  if (entry.note !== undefined && entry.note !== null && typeof entry.note !== "string") {
    throw Error("note 必须是字符串");
  }
}

function vocabExampleKey(example) {
  const text = typeof example?.text === "string" ? example.text.trim().normalize("NFKC") : "";
  const collection = typeof example?.collection === "string" ? example.collection.trim().normalize("NFKC") : "";
  return `${text}\u0000${collection}`;
}

function isVocabPatchPending(patchEntry, baseVocab) {
  const word = typeof patchEntry?.word === "string" ? patchEntry.word.trim() : "";
  if (!word) return false;
  const base = (baseVocab || []).find(item => item.word === word);
  if (!base) return true;
  const storedByText = new Map();
  for (const ex of Array.isArray(base.examples) ? base.examples : []) {
    if (ex && ex.stored === true && typeof ex.text === "string" && ex.text.trim()) {
      storedByText.set(ex.text.trim().normalize("NFKC"), ex);
    }
  }
  const hasNewExample = normalizeVocabExamples(patchEntry.examples).some(ex => {
    const prev = storedByText.get(ex.text.normalize("NFKC"));
    if (!prev) return true;
    if (ex.collection && !String(prev.collection || "").trim()) return true;
    if (ex.url && !String(prev.url || "").trim()) return true;
    if (ex.note && !String(prev.note || "").trim()) return true;
    if (ex.cloze && !String(prev.cloze || "").trim()) return true;
    return false;
  });
  const note = typeof patchEntry.note === "string" ? patchEntry.note.trim() : "";
  const hasNewNote = Boolean(note) && !(typeof base.note === "string" && base.note.trim());
  return hasNewExample || hasNewNote;
}

function mergeVocabEntry(targetList, item, today = new Date().toISOString().slice(0, 10)) {
  const word = item.word.trim();
  const examples = normalizeVocabExamples(item.examples).map(ex => ({ ...ex, stored: true }));
  const note = typeof item.note === "string" ? item.note.trim() : "";
  const existing = targetList.find(term => term.word === word);
  if (existing) {
    let changed = false;
    if (examples.length) {
      const current = Array.isArray(existing.examples)
        ? existing.examples
          .filter(ex => ex && typeof ex === "object" && typeof ex.text === "string" && ex.text.trim())
          .map(ex => ({
            text: ex.text.trim(),
            collection: typeof ex.collection === "string" ? ex.collection.trim() : "",
            url: typeof ex.url === "string" ? ex.url.trim() : "",
            ...(typeof ex.note === "string" && ex.note.trim() ? { note: ex.note.trim() } : {}),
            ...(typeof ex.cloze === "string" && ex.cloze.trim() ? { cloze: ex.cloze.trim() } : {}),
            ...(ex.stored === true ? { stored: true } : {}),
          }))
        : [];
      const storedByText = new Map();
      for (const ex of current) {
        if (ex.stored === true) storedByText.set(ex.text.normalize("NFKC"), ex);
      }
      const added = [];
      for (const ex of examples) {
        const key = ex.text.normalize("NFKC");
        const prev = storedByText.get(key);
        if (!prev) {
          added.push(ex);
          storedByText.set(key, ex);
          changed = true;
        } else {
          for (const field of ["collection", "url", "note", "cloze"]) {
            if (ex[field] && !prev[field]) {
              prev[field] = ex[field];
              changed = true;
            }
          }
        }
      }
      if (changed) {
        const storedTexts = new Set(storedByText.keys());
        const keptStored = current.filter(ex => ex.stored === true);
        const keptGenerated = current.filter(ex => ex.stored !== true && !storedTexts.has(ex.text.normalize("NFKC")));
        existing.examples = [...keptStored, ...added, ...keptGenerated];
      }
    }
    if (note && !(typeof existing.note === "string" && existing.note.trim())) {
      existing.note = note;
      changed = true;
    }
    return changed ? "updated" : "skipped";
  }
  const entry = {
    word,
    reading: item.reading.trim(),
    meaning: item.meaning.trim(),
    category: item.category.trim(),
    added_at: today,
    examples,
  };
  if (note) entry.note = note;
  targetList.push(entry);
  return "added";
}

function isPostUnread(post, readSet, legacyReadIds) {
  const key = learningUrl(post);
  const keys = [post?.id || post?.url, legacyReadIds?.get(key)].filter(Boolean);
  return !keys.some(k => readSet.has(k));
}

const USAGE_LABEL_RE = /^(用法补充|近义\/对比|用法|语气|对比|注意|搭配|场景|说话人)[:：]\s*(.+)$/;

function parseUsageNote(note) {
  if (typeof note !== "string" || !note.trim()) return [];
  const rows = [];
  for (const raw of note.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const match = USAGE_LABEL_RE.exec(line);
    if (match) rows.push({ label: match[1], text: match[2].trim() });
    else rows.push({ label: "", text: line });
  }
  return rows;
}

function normalizeSearchText(value) {
  return String(value || "").normalize("NFKC").toLowerCase()
    .replace(/[ァ-ヶ]/gu, c => String.fromCodePoint(c.codePointAt(0) - 96));
}

function normalizeCaptureItem(raw, now = Date.now()) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw Error("随手记条目必须是对象");
  }
  const term = typeof raw.term === "string" ? raw.term.trim() : "";
  if (!term || term.length > 300) throw Error("请填写听到的词或短句（1～300 字）");
  const context = typeof raw.context === "string" ? raw.context.trim().slice(0, 1000) : "";
  const source = typeof raw.source === "string" ? raw.source.trim().slice(0, 120) : "";
  const timecode = typeof raw.timecode === "string" ? raw.timecode.trim().slice(0, 32) : "";
  const id = typeof raw.id === "string" && raw.id.trim()
    ? raw.id.trim().slice(0, 80)
    : `cap-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const createdAt = Number.isSafeInteger(raw.createdAt) && raw.createdAt >= 0 && raw.createdAt < 253402300800000
    ? raw.createdAt
    : now;
  return { id, term, context, source, timecode, createdAt };
}

function formatVideoGeminiPrompt(items) {
  const valid = [];
  for (const item of items || []) {
    try { valid.push(normalizeCaptureItem(item)); } catch {}
  }
  const lines = valid.map((item, idx) => {
    const loc = [item.source, item.timecode].filter(Boolean).join(" ");
    const rows = [`${idx + 1}. 词/表达：${item.term}`];
    if (item.context) rows.push(`   原句上下文：${item.context}`);
    if (loc) rows.push(`   视频来源：${loc}`);
    return rows.join("\n");
  });
  return [
    `# 视频遇词精讲包（共 ${valid.length} 条）`,
    "你是我的日语口语与偶像直播/视频日语老师。下面是我看日语视频/直播时随手记下的词或句子（可能含听写偏差或口语缩约）。",
    "",
    "请按以下要求逐条精讲：",
    "1. **先纠偏定原形**：若原记录有听错、误听或口语缩约（如 ツボっちゃって ← ツボる），先给出正确原形与假名读音；无法确认时明确标注存疑，不要硬编。",
    "2. **讲透语境与语气**：给出自然中文含义，并尽量按 `用法：...`、`语气：...`、`对比：...`、`注意：...` 分行讲清在视频里的真实语感、使用场景以及日常自己能不能用。",
    "3. **分类**：仅从 `饭圈黑话`、`SNS高频词`、`口语表达`、`敬语/タメ口切换` 中选最贴切的一项。",
    "4. **末尾附标准 `patch.json` 代码块**（可直接贴回小站入库），格式如下：",
    '```json',
    '{"vocab":[{"word":"ツボる","reading":"つぼる","meaning":"戳中笑点","category":"口语表达","note":"用法：表示某件事正中自己笑点。\\n语气：轻松口语。\\n注意：直播里常缩约成ツボっちゃって。","examples":[{"text":"もうめっちゃツボっちゃってさ。","collection":"🎬 视频摘录 · SR直播 04:12","url":"","cloze":"ツボっちゃって","note":"ツボってしまって的口语缩约，表达忍不住笑出来"}]}],"profiles":[],"notes":{}}',
    '```',
    "规则提醒：",
    "- `examples[].url` 留空字符串 `\"\"`，把视频来源和时间点放进 `collection`；",
    "- 若原句中出现的是活用/缩约形（与 `word` 原形不同），务必在 `examples[].cloze` 填原句实际出现的片段，方便小站精准高亮与挖空听写；",
    "- 若某词条在词库里可能已存在、但这次视频里是新语气/新场景，请把这条视频专属讲解写入 `examples[].note`（不会被旧讲解吞掉）。",
    "",
    "---",
    "",
    lines.join("\n\n"),
    "",
  ].join("\n");
}

function validateProfilePatchEntry(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw Error("profiles 的每一项必须是对象");
  for (const field of ["group", "name"]) {
    if (typeof entry[field] !== "string" || !entry[field].trim()) throw Error(`profiles[].${field} 必须是非空字符串`);
  }
  if (!entry.update || typeof entry.update !== "object" || Array.isArray(entry.update)) throw Error("profiles[].update 必须是对象");
  const stamp = typeof entry.update.date === "string" ? entry.update.date.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(stamp) || stamp.startsWith("0000-") || !Number.isFinite(Date.parse(stamp)) || new Date(stamp).toISOString().slice(0, 10) !== stamp) {
    throw Error("profiles[].update.date 必须是有效的 YYYY-MM-DD 日期");
  }
  if (typeof entry.update.text !== "string" || !entry.update.text.trim()) throw Error("profiles[].update.text 必须是非空字符串");
  if (entry.aliases !== undefined && entry.aliases !== null && (!Array.isArray(entry.aliases) || entry.aliases.some(a => typeof a !== "string" || !a.trim()))) {
    throw Error("profiles[].aliases 必须是非空字符串数组");
  }
  if (entry.bio !== undefined && entry.bio !== null && typeof entry.bio !== "string") {
    throw Error("profiles[].bio 必须是字符串");
  }
}

function validateNotePatchMap(notes) {
  if (!notes || typeof notes !== "object" || Array.isArray(notes) || Object.hasOwn(notes, "__proto__")) {
    throw Error("notes 必须是对象");
  }
  const urls = new Set();
  for (const [url, note] of Object.entries(notes)) {
    const key = normalizeUrl(url);
    if (urls.has(key)) throw Error("补丁内 URL 归一化后重复：" + url);
    urls.add(key);
    if (!note || typeof note !== "object" || Array.isArray(note)) throw Error("notes 值必须是对象");
    if (typeof note.zh_summary !== "string" || !note.zh_summary.trim()) throw Error("notes[].zh_summary 必须是非空字符串");
    if (typeof note.gossip_point !== "string" || typeof note.study_worthy !== "boolean") {
      throw Error("笔记须包含字符串 gossip_point 和布尔值 study_worthy");
    }
  }
}

function encodeFullBackup(cards, remembered, localPatches = [], inbox = []) {
  return JSON.stringify({
    version: 2,
    cards: [...cards].map(([word, card]) => ({ word, ...card })),
    remembered: [...remembered],
    localPatches: Array.isArray(localPatches) ? localPatches : [],
    inbox: Array.isArray(inbox) ? inbox : [],
  });
}

function decodeAnyBackup(text) {
  const invalid = () => { throw Error("备份格式错误或版本不支持"); };
  if (typeof text !== "string" || text.length > MAX_FULL_BACKUP_BYTES) invalid();
  const value = JSON.parse(text);
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.hasOwn(value, "__proto__")) invalid();
  if (value.version === 1) {
    const base = decodeProgress(text);
    return { version: 1, ...base, localPatches: null, inbox: null };
  }
  if (value.version !== 2) invalid();
  const keys = Object.keys(value);
  if (keys.length !== 5 || !["version", "cards", "remembered", "localPatches", "inbox"].every(k => keys.includes(k))) invalid();
  const base = decodeProgress(JSON.stringify({ version: 1, cards: value.cards, remembered: value.remembered }));
  if (!Array.isArray(value.localPatches) || !Array.isArray(value.inbox) || value.inbox.length > MAX_INBOX_ITEMS) invalid();
  const localPatches = value.localPatches.map(patch => {
    if (!patch || typeof patch !== "object" || Array.isArray(patch) || Object.hasOwn(patch, "__proto__")) invalid();
    const extra = Object.keys(patch).filter(k => !["vocab", "profiles", "notes"].includes(k));
    if (extra.length) invalid();
    const vocabList = patch.vocab === undefined ? [] : patch.vocab;
    const profilesList = patch.profiles === undefined ? [] : patch.profiles;
    const notesObj = patch.notes === undefined ? {} : patch.notes;
    if (!Array.isArray(vocabList) || !Array.isArray(profilesList)) invalid();
    for (const v of vocabList) validateVocabEntry(v);
    for (const p of profilesList) validateProfilePatchEntry(p);
    validateNotePatchMap(notesObj);
    return { vocab: vocabList, profiles: profilesList, notes: notesObj };
  });
  const inbox = value.inbox.map(item => normalizeCaptureItem(item));
  return { version: 2, ...base, localPatches, inbox };
}

function recentVocabSet(vocab, localPatches = [], sessionWords = new Set(), now = Date.now(), days = 7) {
  const result = new Set(sessionWords || []);
  for (const patch of localPatches || []) {
    for (const v of patch?.vocab || []) {
      if (typeof v?.word === "string" && v.word.trim()) result.add(v.word.trim());
    }
  }
  const cutoff = now - days * DAY;
  for (const term of vocab || []) {
    if (!term?.word) continue;
    if (Array.isArray(term.examples) && term.examples.some(ex => ex?.stored === true)) {
      const added = term.added_at ? Date.parse(term.added_at) : NaN;
      if (!Number.isFinite(added) || added >= cutoff) result.add(term.word);
      continue;
    }
    if (typeof term.added_at === "string" && /^\d{4}-\d{2}-\d{2}$/.test(term.added_at)) {
      const ts = Date.parse(term.added_at + "T00:00:00Z");
      if (Number.isFinite(ts) && ts >= cutoff) result.add(term.word);
    }
  }
  return result;
}

function filterVocab(terms, { category = "全部", query = "", remembered = new Set(), sort = "freq", recentWords = new Set(), batchWords = new Set() } = {}) {
  const normalized = normalizeSearchText(query).trim();
  const parts = normalized ? normalized.split(/\s+/).filter(Boolean) : [];
  const indexed = (terms || []).map((term, index) => ({ term, index }));
  const matched = indexed.filter(({ term }) => {
    if (category === "未掌握") {
      if (remembered.has(term.word)) return false;
    } else if (category === "本次导入") {
      if (!batchWords.has(term.word)) return false;
    } else if (category === "近期新收") {
      if (!recentWords.has(term.word)) return false;
    } else if (category && category !== "全部" && term.category !== category) {
      return false;
    }
    if (!parts.length) return true;
    const haystack = normalizeSearchText([
      term.word,
      term.reading,
      term.meaning,
      term.category,
      term.note,
      ...(Array.isArray(term.examples) ? term.examples.flatMap(ex => [ex?.text, ex?.collection, ex?.note]) : []),
    ].filter(Boolean).join("\n"));
    return parts.every(part => haystack.includes(part));
  });
  const queryRank = term => {
    if (!normalized) return 0;
    const wordKey = normalizeSearchText(term.word).trim();
    const readKey = normalizeSearchText(term.reading).trim();
    if (wordKey === normalized || readKey === normalized) return 0;
    const wordParts = wordKey.split(/\s*(?:\/|・)\s*/).filter(Boolean);
    const readParts = readKey.split(/\s*(?:\/|・)\s*/).filter(Boolean);
    if (wordParts.includes(normalized) || readParts.includes(normalized)) return 0;
    if (wordKey.includes(normalized) || readKey.includes(normalized)) return 1;
    return 2;
  };
  const freqOf = term => Number.isFinite(term.freq) ? term.freq : (Array.isArray(term.examples) ? term.examples.length : 0);
  if (sort === "freq") {
    matched.sort((a, b) => (queryRank(a.term) - queryRank(b.term)) || (freqOf(b.term) - freqOf(a.term)) || (a.index - b.index));
  } else if (sort === "unmastered") {
    matched.sort((a, b) => {
      const ka = remembered.has(a.term.word) ? 1 : 0;
      const kb = remembered.has(b.term.word) ? 1 : 0;
      return (queryRank(a.term) - queryRank(b.term)) || (ka - kb) || (freqOf(b.term) - freqOf(a.term)) || (a.index - b.index);
    });
  } else if (sort === "recent") {
    matched.sort((a, b) => {
      const da = String(a.term.added_at || "");
      const db = String(b.term.added_at || "");
      return (queryRank(a.term) - queryRank(b.term)) || db.localeCompare(da) || (freqOf(b.term) - freqOf(a.term)) || (a.index - b.index);
    });
  } else if (normalized) {
    matched.sort((a, b) => (queryRank(a.term) - queryRank(b.term)) || (a.index - b.index));
  }
  return matched.map(item => item.term);
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { normalizeUrl, learningUrl, formatAnalysis, schedule, reviewQueue, flashStats, encodeProgress, decodeProgress, encodeFullBackup, decodeAnyBackup, loadFlashProgress, countMemberTags, resolveMemberNames, matchesSearchQuery, isPostUnread, VOCAB_CATEGORIES, normalizeVocabExamples, validateVocabEntry, validateProfilePatchEntry, validateNotePatchMap, vocabExampleKey, isVocabPatchPending, mergeVocabEntry, parseUsageNote, filterVocab, normalizeCaptureItem, formatVideoGeminiPrompt, recentVocabSet, CAPTURE_INBOX_KEY, CAPTURE_SOURCE_KEY, MAX_FULL_BACKUP_BYTES, MAX_INBOX_ITEMS };
}
