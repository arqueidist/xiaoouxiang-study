import test from "node:test";
import assert from "node:assert/strict";
import logic from "../site/learning.js";

const { formatAnalysis, schedule, reviewQueue, flashStats, encodeProgress, decodeProgress, loadFlashProgress } = logic;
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
  assert.equal(practice.makeCloze({word: "降りる", examples: [{text: "昨日降りた"}]}), null);
  assert.equal(practice.makeCloze({word: "降りる"}), null);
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
