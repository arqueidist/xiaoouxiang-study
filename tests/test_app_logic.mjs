import test from "node:test";
import assert from "node:assert/strict";
import logic from "../site/learning.js";

const { normalizeUrl, learningUrl, formatAnalysis, schedule, reviewQueue, flashStats, encodeProgress, decodeProgress, encodeFullBackup, decodeAnyBackup, loadFlashProgress, countMemberTags, resolveMemberNames, matchesSearchQuery, isPostUnread, VOCAB_CATEGORIES, normalizeVocabExamples, validateVocabEntry, isVocabPatchPending, mergeVocabEntry, parseUsageNote, filterVocab, normalizeCaptureItem, formatVideoGeminiPrompt, recentVocabSet } = logic;
const now = new Date(2026, 11, 12, 12).getTime();
const day = 86400000;

test("analysis includes original text, normalized URL/ID deduplication and exact instructions", () => {
  const post = { id: "one", url: "https://mond.how/a", created_at: "2026-12-11T20:21:00",
    source_name: "test", tags: ["m"], question: "質問\n続き", answer: "全文".repeat(500) };
  const result = formatAnalysis([post, { ...post, url: post.url + "/?utm_source=x#frag", id: "alias" },
    { ...post, url: "https://mond.how/alias" },
    { ...post, id: "two", url: "https://mond.how/b", tags: [] }], new Map([["m", { name: "名前" }]]));
  for (const text of ["先讲瓜 → 再拆词 → 更新成员档案 → 最后给 patch.json", "已选 2 条", "ID：one",
    "来源：Mond · test", "2026-12-12 04:21（北京时间）", "成员标签：名前", "成员标签：无",
    "原提问：\n" + post.question, "回答全文：\n" + post.answer, "原帖 URL：" + post.url, "ID：two"]) {
    assert.ok(result.includes(text), text);
  }
  assert.equal(result.match(/^## /gm).length, 2);
  assert.doesNotMatch(result, /ID：alias|mond\.how\/alias/);
});

test("grade progression, cap, forgetting and fuzzy reset", () => {
  let card, time = now;
  for (const days of [3, 7, 14, 30, 30]) {
    card = schedule(card, 3, time);
    assert.equal(card.due - time, days * day);
    time = card.due;
  }
  for (const [grade, delay] of [[1, 600000], [2, day]]) {
    const reset = schedule(card, grade, time);
    assert.deepEqual(reset, { step: 0, due: time + delay, reviewed: time });
    assert.equal(schedule(reset, 3, reset.due).due - reset.due, 3 * day);
  }
});

test("oldest due first, then new terms, with legacy mastery and future cards excluded until free practice", () => {
  const terms = ["new", "old", "again", "later", "older"].map(word => ({ word }));
  const cards = new Map([["again", schedule(null, 1, now - 600000)],
    ["older", schedule(null, 2, now - day - 1)], ["later", schedule(null, 3, now)]]);
  const known = new Set(["old", "later"]);
  const queue = (stamp, all) => reviewQueue(terms, cards, known, stamp, all).map(t => t.word);
  assert.deepEqual(queue(now - 1), ["older", "new"]);
  assert.deepEqual(queue(now), ["older", "again", "new"]);
  assert.deepEqual(queue(now, true), ["older", "again", "new", "old", "later"]);
  assert.deepEqual(flashStats(terms, cards, known, now), { due: 2, reviewed: 2, known: 2 });
  assert.equal(flashStats(terms, cards, known, now + day).reviewed, 0);
});

test("legacy words survive unavailable or corrupt storage", () => {
  for (const getItem of [() => null, () => "{", () => "[]", () => { throw Error("blocked"); }]) {
    const result = loadFlashProgress(["既存"], getItem);
    assert.deepEqual([...result.remembered], ["既存"]);
    assert.equal(result.cards.size, 0);
  }
});

test("backup roundtrip restores only flash data and rejects malformed or contradictory records", () => {
  const cards = new Map([["復習", schedule(null, 3, now)], ["難しい", schedule(null, 1, now)]]);
  const remembered = new Set(["既存", "復習"]);
  const json = encodeProgress(cards, remembered);
  assert.deepEqual(decodeProgress(json), { cards, remembered });
  assert.deepEqual(loadFlashProgress([], () => json), { cards, remembered });
  const backup = JSON.parse(json), row = backup.cards[0];
  for (const fields of [{ version: 2 }, { token: "no" }, { remembered: [0] }, { remembered: [] },
    { cards: {} }, { cards: [row, row] }, ...[{ step: 5 }, { step: 1.5 }, { due: -1 }, { due: "1" },
      { reviewed: null }, { due: now - 1 }, { word: "" }, { extra: true }].map(changes => ({ cards: [{ ...row, ...changes }] }))]) {
    assert.throws(() => decodeProgress(JSON.stringify({ ...backup, ...fields })));
  }
  assert.throws(() => decodeProgress('{"version":1,"cards":[],"remembered":[],"__proto__":{}}'));
  assert.throws(() => decodeProgress("broken"));
});

import practice from "../site/practice.js";

test("dictation accepts word and kana, normalizes spaces, width, voiced kana and checks first difference", () => {
  const term = { word: "ゴリ押し", reading: "ごりおし" };
  for (const input of ["ゴリ押し", " ｺﾞﾘ　押し ", "ご りおし", "ゴリオシ"]) {
    assert.equal(practice.checkAnswer(term, input).correct, true);
  }
  assert.equal(practice.checkAnswer(term, "ごりお").difference, 4);
  assert.equal(practice.checkAnswer(term, "ごりえし").difference, 3);
  assert.equal(practice.checkAnswer(term, "ごりおしし").difference, 5);
  assert.deepEqual(practice.checkAnswer(term, "　"), { correct: false, difference: 0 });
  assert.equal(practice.checkAnswer({word: "DD"}, "ｄＤ").correct, true);
});

test("cloze masks repeated literal occurrences, skips unusable quotes, preserves spoken original", () => {
  const text = "Ａ＋とA+が好き";
  assert.deepEqual(practice.makeCloze({ word: "A+", examples: [
    null, {text: "A+！"}, {text: "AAが好き"}, {text}
  ] }), { text, masked: "____と____が好き" });
  assert.equal(practice.makeCloze({word: "走る", examples: [{text: "昨日走った"}]}), null);
  assert.equal(practice.makeCloze({word: "降りる"}), null);
});

test("cloze and checkAnswer support inflected variants and compound words split by slash", () => {
  const verb = { word: "降りる", reading: "おりる", examples: [{ text: "昨日降りたばかり" }] };
  assert.deepEqual(practice.makeCloze(verb), { text: "昨日降りたばかり", masked: "昨日____ばかり" });
  assert.equal(practice.checkAnswer(verb, "降りた").correct, true);
  assert.equal(practice.checkAnswer(verb, "降りる").correct, true);
  assert.equal(practice.checkAnswer(verb, "おりる").correct, true);

  const compound = { word: "全握 / 個握", reading: "ぜんあく / こあく", examples: [{ text: "明日の個握に行く" }] };
  assert.deepEqual(practice.makeCloze(compound), { text: "明日の個握に行く", masked: "明日の____に行く" });
  assert.equal(practice.checkAnswer(compound, "個握").correct, true);
  assert.equal(practice.checkAnswer(compound, "全握").correct, true);
  assert.equal(practice.checkAnswer(compound, "こあく").correct, true);
  assert.equal(practice.checkAnswer(compound, "全握 / 個握").correct, true);
  assert.equal(practice.checkAnswer(compound, "ぜんあく").correct, true);

  const latin = { word: "リンク", reading: "りんく", examples: [{ text: "LINKを貼った" }] };
  assert.deepEqual(practice.makeCloze(latin), { text: "LINKを貼った", masked: "____を貼った" });
  assert.equal(practice.checkAnswer(latin, "link").correct, true);
});

test("member tag helpers guard against unknown or missing member tags without NaN or crashes", () => {
  const members = new Map([["m1", { id: "m1", name: "冨田菜々風" }]]);
  const counts = countMemberTags([
    { tags: ["m1", "unknown-id", "unknown-id"] },
    { tags: null },
    {},
  ], members);
  assert.equal(counts.get("m1"), 1);
  assert.equal(counts.get("unknown-id"), 2);
  assert.deepEqual(resolveMemberNames(["m1", "unknown-id", "", null], members), ["冨田菜々風"]);
  assert.deepEqual(resolveMemberNames(undefined, members), []);
});

test("speech degrades on unsupported, missing, offline or broken voices", () => {
  const messages = [];
  for (const host of [{}, ...[() => [], () => [{lang: "en-US"}], () => [{lang: "ja-JP", localService: false}],
    () => { throw Error("blocked"); }].map(getVoices => ({
    speechSynthesis: { getVoices, speak: assert.fail }, navigator: {onLine: false},
    SpeechSynthesisUtterance: class {}
  }))]) {
    practice.createSpeaker(host).speak("声", false, m => messages.push(m));
  }
  assert.equal(messages.length, 5);
  assert.match(messages[0], /不支持/);
  assert.match(messages[3], /离线/);
  assert.match(messages[4], /无法/);
});

test("speech rechecks late voices, prefers local ja-JP, handles cancellation and playback errors", () => {
  const voices = [], spoken = [], messages = [];
  const speaker = practice.createSpeaker({
    speechSynthesis: { getVoices: () => voices, speak: u => spoken.push(u), cancel: () => spoken.at(-1).onerror() },
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } }
  });
  const notify = m => messages.push(m);
  speaker.speak("声", true, notify);
  assert.match(messages.pop(), /日语语音/);
  voices.push({lang: "ja"}, {lang: "ja-JP"}, {lang: "ja-JP", localService: true});
  speaker.speak("声", true, notify);
  speaker.speak("原句", false, notify);
  assert.equal(spoken[0].voice, voices[2]);
  assert.equal(spoken[0].lang, "ja-JP");
  assert.deepEqual(spoken.map(u => [u.text, u.rate]), [["声", .8], ["原句", 1]]);
  assert.equal(messages.length, 0);
  spoken[1].onerror();
  assert.match(messages.pop(), /失败/);
});

test("unified URL normalization strips tracking params, sorts query pairs, and rejects invalid URLs", () => {
  assert.equal(
    normalizeUrl("https://mond.how/q/123/?b=2&utm_source=x&a=1&fbclid=y&gclid=z#top"),
    "https://mond.how/q/123?a=1&b=2"
  );
  assert.equal(normalizeUrl("https://mond.how///"), "https://mond.how/");
  assert.equal(
    normalizeUrl("https://mond.how/q?k=2&k=1"),
    "https://mond.how/q?k=1&k=2"
  );
  for (const bad of ["javascript:alert(1)", "https://user:pass@mond.how/q", "https://mond.how/q 1", "not-a-url"]) {
    assert.throws(() => normalizeUrl(bad), /无效原帖 URL/);
  }
  assert.equal(learningUrl({ id: "fallback-id", url: "not-a-url" }), "fallback-id");
  assert.equal(learningUrl({ id: "p1", url: "https://mond.how/q/1/?utm_medium=s#h" }), "https://mond.how/q/1");
});

test("matchesSearchQuery matches Japanese original, Chinese summary/gossip and member names; isPostUnread filters read posts", () => {
  const members = new Map([["m1", { id: "m1", name: "冨田菜々風" }]]);
  const post = {
    id: "p1",
    url: "https://mond.how/q/1",
    question: "今日のライブ最高だった！",
    answer: "センターのパフォーマンスが圧巻",
    tags: ["m1"],
  };
  const notes = new Map([
    [learningUrl(post), { zh_summary: "称赞今天演唱会舞台表现力", gossip_point: "讨论站位变化" }],
  ]);
  assert.equal(matchesSearchQuery(post, "", notes, members), true);
  assert.equal(matchesSearchQuery(post, "ライブ", notes, members), true);
  assert.equal(matchesSearchQuery(post, "演唱会", notes, members), true);
  assert.equal(matchesSearchQuery(post, "站位变化", notes, members), true);
  assert.equal(matchesSearchQuery(post, "冨田菜々風", notes, members), true);
  assert.equal(matchesSearchQuery(post, "冨田 舞台", notes, members), true);
  assert.equal(matchesSearchQuery(post, "不存在的词", notes, members), false);

  const legacy = new Map([[learningUrl(post), "legacy-1"]]);
  assert.equal(isPostUnread(post, new Set(), legacy), true);
  assert.equal(isPostUnread(post, new Set(["p1"]), legacy), false);
  assert.equal(isPostUnread(post, new Set(["legacy-1"]), legacy), false);
});

test("vocab schema supports 4 categories, optional subtitle examples & note, merge overlay, and cloze", () => {
  assert.deepEqual(VOCAB_CATEGORIES, ["饭圈黑话", "SNS高频词", "口语表达", "敬语/タメ口切换"]);
  const clipEntry = {
    word: "ぶっちゃけ",
    reading: "ぶっちゃけ",
    meaning: "说白了",
    category: "口语表达",
    examples: [{ text: "ぶっちゃけ今日はめっちゃ楽しかった！", collection: "🎬 字幕摘录 · live_mc (04:12)", url: "" }],
    note: "敬语→タメ口切换 / 说话人：冨田菜々風",
  };
  assert.doesNotThrow(() => validateVocabEntry(clipEntry));
  assert.doesNotThrow(() => validateVocabEntry({ ...clipEntry, category: "敬语/タメ口切换", examples: undefined, note: undefined }));

  for (const bad of [
    { ...clipEntry, category: "其他" },
    { ...clipEntry, examples: "oops" },
    { ...clipEntry, examples: [{ text: " ", collection: "mc" }] },
    { ...clipEntry, examples: [{ text: "ok", collection: "mc", url: "javascript:alert(1)" }] },
    { ...clipEntry, examples: [{ text: "ok", collection: "mc", extra: 1 }] },
    { ...clipEntry, note: 42 },
  ]) {
    assert.throws(() => validateVocabEntry(bad));
  }

  const list = [];
  assert.equal(mergeVocabEntry(list, clipEntry, "2026-12-25"), "added");
  assert.equal(list.length, 1);
  assert.equal(list[0].note, clipEntry.note);
  assert.equal(list[0].examples.length, 1);
  assert.equal(list[0].examples[0].url, "");

  // Duplicate example is skipped, new example is appended, existing note is kept.
  assert.equal(mergeVocabEntry(list, clipEntry, "2026-12-25"), "skipped");
  assert.equal(mergeVocabEntry(list, {
    ...clipEntry,
    examples: [{ text: "ぶっちゃけそれは面白い", collection: "🎬 字幕摘录 · sr (01:00)", url: "" }],
    note: "不应覆盖",
  }, "2026-12-25"), "updated");
  assert.equal(list[0].examples.length, 2);
  assert.equal(list[0].note, clipEntry.note);

  // Cloze works naturally with subtitle clip examples that have empty url.
  assert.deepEqual(practice.makeCloze(list[0]), {
    text: "ぶっちゃけ今日はめっちゃ楽しかった！",
    masked: "____今日はめっちゃ楽しかった!",
  });

  // Generated Mond quote (without stored: true) must NOT prematurely expire a local subtitle clip patch!
  const baseWithGeneratedOnly = [{
    word: "積む",
    reading: "つむ",
    meaning: "多买",
    category: "饭圈黑话",
    examples: [{ text: "今回は積むしかない！", collection: "Mond", url: "https://mond.how/q/1" }],
  }];
  const subtitlePatchEntry = {
    word: "積む",
    reading: "つむ",
    meaning: "多买",
    category: "饭圈黑话",
    examples: [{ text: "今回は積むしかない！", collection: "🎬 字幕摘录 · sr (01:02)", url: "" }],
  };
  assert.equal(isVocabPatchPending(subtitlePatchEntry, baseWithGeneratedOnly), true);
  // Overlaying that local patch replaces the duplicate non-stored quote with the stored subtitle example.
  const overlayList = JSON.parse(JSON.stringify(baseWithGeneratedOnly));
  assert.equal(mergeVocabEntry(overlayList, subtitlePatchEntry, "2026-12-25"), "updated");
  assert.equal(overlayList[0].examples.length, 1);
  assert.equal(overlayList[0].examples[0].collection, "🎬 字幕摘录 · sr (01:02)");
  assert.equal(overlayList[0].examples[0].stored, true);

  // Once the static build explicitly marks the subtitle example with stored: true & matching collection, it is synced.
  const baseWithStored = [{
    ...baseWithGeneratedOnly[0],
    examples: [{ text: "今回は積むしかない！", collection: "🎬 字幕摘录 · sr (01:02)", url: "", stored: true }],
  }];
  assert.equal(isVocabPatchPending(subtitlePatchEntry, baseWithStored), false);
});

test("parseUsageNote parses structured labels and preserves plain subtitle notes", () => {
  assert.deepEqual(parseUsageNote(""), []);
  assert.deepEqual(parseUsageNote("口语缩约 / 说话人：冨田菜々風"), [
    { label: "", text: "口语缩约 / 说话人：冨田菜々風" },
  ]);
  assert.deepEqual(parseUsageNote("用法：常说「CDを積む」。\n语气：圈内行话。\n对比：比「買う」更有砸钱感。"), [
    { label: "用法", text: "常说「CDを積む」。" },
    { label: "语气", text: "圈内行话。" },
    { label: "对比", text: "比「買う」更有砸钱感。" },
  ]);
});

test("filterVocab supports category, kana-insensitive search, usage note search and sort modes", () => {
  const terms = [
    { word: "積む", reading: "つむ", meaning: "砸钱买碟", category: "饭圈黑话", freq: 5, added_at: "2026-12-01", note: "用法：CDを積む" },
    { word: "バズる", reading: "ばずる", meaning: "突然爆火", category: "SNS高频词", freq: 18, added_at: "2026-12-29", note: "语气：正面刷屏" },
    { word: "シンプルに", reading: "しんぷるに", meaning: "说白了", category: "口语表达", freq: 6, added_at: "2026-12-29", note: "用法：放句首" },
  ];
  const remembered = new Set(["バズる"]);
  assert.deepEqual(filterVocab(terms, { sort: "freq" }).map(t => t.word), ["バズる", "シンプルに", "積む"]);
  assert.deepEqual(filterVocab(terms, { sort: "unmastered", remembered }).map(t => t.word), ["シンプルに", "積む", "バズる"]);
  assert.deepEqual(filterVocab(terms, { category: "未掌握", remembered }).map(t => t.word), ["シンプルに", "積む"]);
  assert.deepEqual(filterVocab(terms, { query: "ばずる" }).map(t => t.word), ["バズる"]);
  assert.deepEqual(filterVocab(terms, { query: "句首" }).map(t => t.word), ["シンプルに"]);
  assert.deepEqual(filterVocab(terms, { query: "cd 买碟" }).map(t => t.word), ["積む"]);
  // Exact word match always ranks above higher-frequency terms that only mention the word in notes.
  const exactCheck = [
    { word: "スペイベ", reading: "すぺいべ", meaning: "特别活动", category: "饭圈黑话", freq: 20, note: "对比：お渡し会" },
    { word: "お渡し会", reading: "おわたしかい", meaning: "递交会", category: "饭圈黑话", freq: 1, note: "用法：参加" },
  ];
  assert.deepEqual(filterVocab(exactCheck, { query: "お渡し会", sort: "freq" }).map(t => t.word), ["お渡し会", "スペイベ"]);
});

test("highlightTermParts highlights inflected and compound term occurrences inside examples", () => {
  const verb = { word: "降りる", reading: "おりる" };
  assert.deepEqual(practice.highlightTermParts("昨日降りたばかり", verb), [
    { text: "昨日", hit: false },
    { text: "降りた", hit: true },
    { text: "ばかり", hit: false },
  ]);
  assert.deepEqual(practice.highlightTermParts("関係ない文", verb), [
    { text: "関係ない文", hit: false },
  ]);
});

test("video capture prompt, explicit example cloze/note, recent filter, and v2 full backup roundtrip", () => {
  const item = normalizeCaptureItem({
    term: "ツボっちゃって",
    context: "もうめっちゃツボっちゃってさ",
    source: "SR 直播",
    timecode: "04:12",
  }, now);
  const prompt = formatVideoGeminiPrompt([item]);
  assert.match(prompt, /视频遇词精讲包（共 1 条）/);
  assert.match(prompt, /ツボっちゃって/);
  assert.match(prompt, /SR 直播 04:12/);
  assert.match(prompt, /examples\[\]\.cloze/);
  assert.match(prompt, /examples\[\]\.note/);

  const tsuboru = {
    word: "ツボる",
    reading: "つぼる",
    meaning: "戳中笑点",
    category: "口语表达",
    note: "已有主讲解",
    examples: [
      {
        text: "もうめっちゃツボっちゃってさ。",
        collection: "🎬 视频摘录 · SR直播 04:12",
        url: "",
        cloze: "ツボっちゃって",
        note: "ツボってしまって的口语缩约",
      },
      {
        text: "今のツボるわ。",
        collection: "Mond",
        url: "",
      },
    ],
  };
  assert.doesNotThrow(() => validateVocabEntry(tsuboru));
  const candidates = practice.makeClozeCandidates(tsuboru);
  assert.equal(candidates.length, 2);
  assert.equal(candidates[0].masked, "もうめっちゃ____さ。");
  assert.equal(candidates[0].cloze, "ツボっちゃって");
  assert.equal(practice.checkAnswer(tsuboru, "ツボっちゃって", undefined, [candidates[0].cloze]).correct, true);
  assert.equal(practice.checkAnswer(tsuboru, "つぼっちゃって", undefined, [candidates[0].cloze]).correct, true);
  assert.equal(practice.checkAnswer(tsuboru, "ツボる", undefined, [candidates[0].cloze]).correct, true);
  assert.deepEqual(
    practice.highlightTermParts("もうめっちゃツボっちゃってさ。", tsuboru, undefined, ["ツボっちゃって"]),
    [{ text: "もうめっちゃ", hit: false }, { text: "ツボっちゃって", hit: true }, { text: "さ。", hit: false }]
  );

  // Backfilling note/cloze onto an already-stored example marks patch as updated and pending.
  const list = [{
    word: "ツボる",
    reading: "つぼる",
    meaning: "戳中笑点",
    category: "口语表达",
    note: "已有主讲解",
    examples: [{ text: "もうめっちゃツボっちゃってさ。", collection: "🎬 视频摘录 · SR直播 04:12", url: "", stored: true }],
  }];
  assert.equal(isVocabPatchPending(tsuboru, list), true);
  assert.equal(mergeVocabEntry(list, tsuboru, "2027-01-01"), "updated");
  assert.equal(list[0].examples[0].cloze, "ツボっちゃって");
  assert.equal(list[0].examples[0].note, "ツボってしまって的口语缩约");
  assert.equal(list[0].examples.length, 2);

  // Recent filter includes localPatches words and recent added_at.
  const recent = recentVocabSet(
    [{ word: "旧词", added_at: "2026-01-01" }, { word: "本周词", added_at: "2026-12-10" }],
    [{ vocab: [tsuboru], profiles: [], notes: {} }],
    new Set(["刚导入"]),
    now
  );
  assert.equal(recent.has("ツボる"), true);
  assert.equal(recent.has("刚导入"), true);
  assert.equal(recent.has("本周词"), true);
  assert.equal(recent.has("旧词"), false);
  const filteredRecent = filterVocab(
    [{ word: "旧词", category: "口语表达" }, { word: "ツボる", category: "口语表达" }],
    { category: "近期新收", recentWords: recent }
  );
  assert.deepEqual(filteredRecent.map(t => t.word), ["ツボる"]);

  // Full backup v2 roundtrip + v1 backwards compatibility.
  const cards = new Map([["ツボる", schedule(null, 3, now)]]);
  const remembered = new Set(["ツボる"]);
  const v2 = encodeFullBackup(cards, remembered, [{ vocab: [tsuboru], profiles: [], notes: {} }], [item]);
  const decodedV2 = decodeAnyBackup(v2);
  assert.equal(decodedV2.version, 2);
  assert.deepEqual(decodedV2.cards, cards);
  assert.deepEqual(decodedV2.remembered, remembered);
  assert.equal(decodedV2.localPatches.length, 1);
  assert.equal(decodedV2.inbox.length, 1);
  assert.equal(decodedV2.inbox[0].term, "ツボっちゃって");

  const v1 = encodeProgress(cards, remembered);
  const decodedV1 = decodeAnyBackup(v1);
  assert.equal(decodedV1.version, 1);
  assert.deepEqual(decodedV1.cards, cards);
  assert.equal(decodedV1.localPatches, null);
  assert.equal(decodedV1.inbox, null);
  assert.throws(() => decodeAnyBackup('{"version":2,"cards":[],"remembered":[],"localPatches":"bad","inbox":[]}'));
  // Reject malformed profiles or notes inside v2 localPatches so corrupted backups cannot brick startup.
  assert.throws(() => decodeAnyBackup(JSON.stringify({
    version: 2, cards: [], remembered: [], localPatches: [{ vocab: [], profiles: [{}], notes: {} }], inbox: [],
  })));
  assert.throws(() => decodeAnyBackup(JSON.stringify({
    version: 2, cards: [], remembered: [], localPatches: [{ vocab: [], profiles: [], notes: { "not-a-url": { zh_summary: "x", gossip_point: "", study_worthy: true } } }], inbox: [],
  })));
  assert.throws(() => decodeAnyBackup(JSON.stringify({
    version: 2, cards: [], remembered: [], localPatches: [{ vocab: [], profiles: [], notes: { "https://mond.how/q/1": { zh_summary: "", gossip_point: "", study_worthy: true } } }], inbox: [],
  })));
});
