"use strict";

let defaultWordVariants = {};

function setWordVariants(variants) {
  defaultWordVariants = variants && typeof variants === "object" ? variants : {};
}

function normalizeAnswer(value) {
  return (value || "").normalize("NFKC").replace(/\s+/gu, "").toLowerCase()
    .replace(/[ァ-ヶ]/gu, c => String.fromCodePoint(c.codePointAt(0) - 96));
}

function splitParts(value) {
  if (typeof value !== "string") return [];
  const normalized = value.normalize("NFKC").trim();
  if (!normalized) return [];
  const parts = normalized.split(/\s*(?:\/|・)\s*/).map(s => s.trim()).filter(Boolean);
  return [...new Set([normalized, ...parts])];
}

function termForms(term, variantsMap = defaultWordVariants, extraForms = []) {
  if (!term || typeof term !== "object") return [];
  const rawWord = typeof term.word === "string" ? term.word : "";
  const normalized = rawWord.normalize("NFKC").trim();
  const forms = new Set(splitParts(rawWord));
  const sources = [
    variantsMap?.[rawWord],
    variantsMap?.[normalized],
    term.variants,
    extraForms,
  ];
  for (const list of sources) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === "string" && item.trim()) {
        for (const part of splitParts(item)) forms.add(part);
      }
    }
  }
  return [...forms].sort((a, b) => b.length - a.length);
}

function escapeFormPattern(form) {
  const escaped = form.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
  if (/^[A-Za-z0-9]+$/.test(form)) return `(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`;
  return escaped;
}

function inflectedReadings(term, forms) {
  const baseWords = splitParts(term?.word).map(normalizeAnswer);
  const baseReadings = splitParts(term?.reading).map(normalizeAnswer);
  const results = [];
  if (!baseWords.length || !baseReadings.length) return results;
  for (const w of baseWords) {
    for (const r of baseReadings) {
      let suffixLen = 0;
      while (suffixLen < w.length && suffixLen < r.length && w[w.length - 1 - suffixLen] === r[r.length - 1 - suffixLen]) {
        suffixLen++;
      }
      const wordStem = w.slice(0, w.length - suffixLen);
      const readingStem = r.slice(0, r.length - suffixLen);
      if (!wordStem || !readingStem || wordStem === readingStem) continue;
      for (const form of forms) {
        const nf = normalizeAnswer(form);
        if (nf.startsWith(wordStem)) {
          results.push(readingStem + nf.slice(wordStem.length));
        }
      }
    }
  }
  return results;
}

function checkAnswer(term, input, variantsMap = defaultWordVariants, extraForms = []) {
  const answer = normalizeAnswer(input);
  const forms = termForms(term, variantsMap, extraForms);
  const rawChoices = [
    ...forms,
    ...splitParts(term?.reading),
    ...inflectedReadings(term, forms),
  ];
  const choices = [...new Set(rawChoices.filter(Boolean).map(normalizeAnswer))];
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

function makeClozeCandidates(term, variantsMap = defaultWordVariants) {
  if (!term || typeof term !== "object" || !Array.isArray(term.examples)) return [];
  const baseForms = termForms(term, variantsMap);
  const basePattern = baseForms.length ? new RegExp(baseForms.map(escapeFormPattern).join("|"), "giu") : null;
  const results = [];
  for (const example of term.examples) {
    const text = example?.text;
    if (typeof text !== "string") continue;
    const sentence = text.normalize("NFKC");
    const explicitCloze = typeof example?.cloze === "string" ? example.cloze.trim() : "";
    let masked = sentence;
    let usedCloze = "";
    if (explicitCloze) {
      const clozeParts = splitParts(explicitCloze).sort((a, b) => b.length - a.length);
      const clozePattern = new RegExp(clozeParts.map(escapeFormPattern).join("|"), "giu");
      const next = sentence.replace(clozePattern, "____");
      if (next !== sentence && /[\p{L}\p{N}]/u.test(sentence.replace(clozePattern, ""))) {
        masked = next;
        usedCloze = explicitCloze;
      }
    }
    if (masked === sentence && basePattern) {
      const next = sentence.replace(basePattern, "____");
      if (next !== sentence && /[\p{L}\p{N}]/u.test(sentence.replace(basePattern, ""))) {
        masked = next;
      }
    }
    if (masked !== sentence) {
      results.push({ text, masked, example, cloze: usedCloze });
    }
  }
  return results;
}

function makeCloze(term, variantsMap = defaultWordVariants) {
  const candidates = makeClozeCandidates(term, variantsMap);
  return candidates.length ? { text: candidates[0].text, masked: candidates[0].masked } : null;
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

function highlightTermParts(text, term, variantsMap = defaultWordVariants, extraForms = []) {
  if (typeof text !== "string" || !text) return [];
  const forms = termForms(term, variantsMap, extraForms);
  if (!forms.length) return [{ text, hit: false }];
  const pattern = new RegExp(forms.map(escapeFormPattern).join("|"), "giu");
  const parts = [];
  let offset = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index;
    const matched = match[0];
    if (!matched) continue;
    if (start > offset) parts.push({ text: text.slice(offset, start), hit: false });
    parts.push({ text: matched, hit: true });
    offset = start + matched.length;
  }
  if (offset < text.length) parts.push({ text: text.slice(offset), hit: false });
  return parts.length ? parts : [{ text, hit: false }];
}

if (typeof module !== "undefined" && module.exports) {
  try { setWordVariants(require("./word_variants.json")); } catch {}
  module.exports = { normalizeAnswer, checkAnswer, makeCloze, makeClozeCandidates, highlightTermParts, japaneseVoice, createSpeaker, setWordVariants, termForms };
}
