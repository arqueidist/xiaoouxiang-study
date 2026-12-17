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
