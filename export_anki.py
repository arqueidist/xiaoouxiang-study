"""Offline Mond exporter for Python 3.11+ (SQLite serialization required for apkg).

TSV uses Anki's import directives by default. Map the first six columns to
a six-field note type and the seventh to tags. Use apkg for a ready-made
note type and stable identities across changes of translation or examples.
"""

import argparse
import csv
import json
import sqlite3
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
FIELDS = ("日语表达", "假名读音", "分类", "中文释义", "例句或原帖摘录", "语境与瓜点备注")
MODEL_ID = 1743065400121
DECK_ID = 1743065400122
READING = "原帖精读"


# Load the shared spelling/inflection list without importing the crawler stack.
_VARIANTS_PATH = ROOT / "site" / "word_variants.json"
VARIANTS = {
    word: tuple(forms)
    for word, forms in json.loads(_VARIANTS_PATH.read_text(encoding="utf-8")).items()
}


def clean(value):
    if not isinstance(value, str):
        return ""
    return value.replace("\x00", "").replace("\x1f", " ").strip()


def read_json(path, expected):
    value = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(value, expected):
        raise ValueError(f"{path.name} 的顶层应为 {expected.__name__}")
    return value


def mond_url(value):
    base, _, query = clean(value).split("#", 1)[0].partition("?")
    scheme, _, host_path = base.partition("://")
    host, _, path = host_path.partition("/")
    path = path.rstrip("/")
    if (scheme.lower() not in ("http", "https") or host.lower() != "mond.how"
            or not path or any(c.isspace() for c in base + query)):
        return ""
    params = sorted(p for p in query.split("&") if p and
                    not p.partition("=")[0].lower().startswith("utm_")
                    and p.partition("=")[0].lower() not in ("gclid", "fbclid"))
    return "https://mond.how/" + path + ("?" + "&".join(params) if params else "")


def rank(note):
    return note.get("source") == "curated", note.get("study_worthy") is True


def load_posts(directory):
    notes = {}
    for url, note in read_json(directory / "ai_notes.json", dict).items():
        url = mond_url(url)
        if url and isinstance(note, dict) and (url not in notes or rank(note) > rank(notes[url])):
            notes[url] = note
    posts = {}

    def add(row, title, body):
        url = mond_url(row.get("url"))
        parts = [clean(row.get(field)) for field in (title, body)]
        if url and any(parts):
            posts.setdefault(url, ("\n".join(filter(None, parts)), notes.get(url, {})))

    for path in sorted(directory.glob("mond_*.json")):
        if path.stem.endswith("_update"):
            continue
        for row in read_json(path, list):
            if isinstance(row, dict):
                add(row, "question", "answer")
    feed = directory / "gossip_feed.json"
    if feed.exists():
        for row in read_json(feed, list):
            if isinstance(row, dict) and row.get("source_type") == "Mond" and row.get("group") == "指原系":
                add(row, "title", "snippet")
    return posts


def excerpt(text, start, length):
    # Keep the actual match visible even in long posts without punctuation.
    left = max(0, start - 80)
    right = min(len(text), start + length + 100)
    for stop in "。！？!?\n":
        left = max(left, text.rfind(stop, left, start) + 1)
        end = text.find(stop, start + length, right)
        if end != -1:
            right = end + 1
    return text[left:right].strip()


def context(note, url):
    return "\n".join(filter(None, (clean(note.get("zh_summary")), clean(note.get("gossip_point")), url)))


def tags(category, curated, *, subtitle=False, has_mond=True):
    cat = "_".join(category.split())
    if subtitle and not has_mond:
        result = ["字幕摘录", cat]
    else:
        result = ["Mond", cat]
        if subtitle:
            result.append("字幕摘录")
    if curated:
        result.append("精修")
    return " ".join(result)


def vocabulary(directory):
    words = {}
    for row in read_json(directory / "vocab.json", list):
        if not isinstance(row, dict):
            continue
        word = clean(row.get("word"))
        if not word:
            continue
        entry = words.setdefault(word, {})
        # Older entries may be incomplete. Prefer curated values on conflict.
        for field in ("meaning", "category", "reading", "note"):
            value = clean(row.get(field))
            if value and (not entry.get(field) or row.get("source") == "curated"):
                entry[field] = value
        raw_examples = row.get("examples")
        if isinstance(raw_examples, list):
            stored = entry.setdefault("examples", [])
            seen = {item["text"] for item in stored}
            for item in raw_examples:
                if not isinstance(item, dict):
                    continue
                text = clean(item.get("text"))
                if not text or text in seen:
                    continue
                seen.add(text)
                stored.append({
                    "text": text,
                    "collection": clean(item.get("collection")),
                    "url": clean(item.get("url")),
                })
        if row.get("source") == "curated":
            entry["curated"] = True

    return words


LOWER_ASCII = str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz")


def ascii_word_char(c):
    return c.isascii() and (c.isalnum() or c == "_")


def occurrences(text, forms):
    """Yield offsets and lengths for each spelling and listed inflection."""
    for form in forms:
        latin = form.isascii() and form.isalnum()
        search = text
        if latin:
            # Translate only ASCII so offsets in the original never change.
            search = text.translate(LOWER_ASCII)
            form = form.lower()
        pos = 0
        while (start := search.find(form, pos)) >= 0:
            pos = start + len(form)
            if latin and ((start and ascii_word_char(text[start - 1]))
                          or (pos < len(text) and ascii_word_char(text[pos]))):
                continue
            yield start, len(form)


def collect_cards(directory, categories=(), curated_only=False, include_posts=False):
    posts = load_posts(directory)
    cards = []
    for word, entry in sorted(vocabulary(directory).items()):
        category = entry.get("category", "未分类")
        if not entry.get("meaning") or (categories and category not in categories):
            continue
        forms = {part.strip() for part in word.split(" / ") if part.strip()}
        forms.update(VARIANTS.get(word, ()))
        frequency = 0
        best = None
        example = memo = ""
        curated = bool(entry.get("curated"))
        for url, (text, note) in posts.items():
            for start, length in occurrences(text, forms):
                frequency += 1
                is_curated, worthy = rank(note)
                curated |= is_curated
                if curated_only and not is_curated:
                    continue
                quote = excerpt(text, start, length)
                priority = (is_curated, worthy, bool(note), -len(quote), url, -start)
                if best is None or priority > best:
                    best = priority
                    example, memo = quote, context(note, url)
        if curated_only and not curated:
            continue
        custom_examples = entry.get("examples") or []
        subtitle_example = next(
            (ex for ex in custom_examples if not ex.get("url") or "字幕" in ex.get("collection", "")),
            None,
        )
        best_is_curated = bool(best and best[0])
        entry_curated = bool(entry.get("curated"))
        from_subtitle = False

        def custom_meta(chosen, *, include_text=False):
            return "\n".join(filter(None, (
                entry.get("note", ""),
                chosen.get("collection", ""),
                chosen["text"] if include_text else "",
                chosen.get("url", ""),
            )))

        if best is None:
            if custom_examples:
                chosen = subtitle_example or custom_examples[0]
                example = chosen["text"]
                memo = custom_meta(chosen)
                from_subtitle = not chosen.get("url") or "字幕" in chosen.get("collection", "")
            elif entry.get("note"):
                memo = entry["note"]
        elif curated_only:
            # Retain the curated Mond example & context; only append subtitle context if the vocab entry itself is curated.
            if entry_curated:
                if subtitle_example is not None:
                    memo = "\n".join(filter(None, (memo, custom_meta(subtitle_example, include_text=True))))
                    from_subtitle = True
                elif entry.get("note"):
                    memo = "\n".join(filter(None, (memo, entry["note"])))
        elif best_is_curated:
            # Preserve curated Mond quotation, explanation, and URL while appending subtitle context & URL.
            if subtitle_example is not None:
                memo = "\n".join(filter(None, (memo, custom_meta(subtitle_example, include_text=True))))
                from_subtitle = True
            elif entry.get("note"):
                memo = "\n".join(filter(None, (memo, entry["note"])))
        else:
            # Non-curated Mond match: prefer subtitle clip text while retaining both subtitle URL and Mond context.
            if subtitle_example is not None:
                example = subtitle_example["text"]
                memo = "\n".join(filter(None, (custom_meta(subtitle_example), memo)))
                from_subtitle = True
            elif entry.get("note"):
                memo = "\n".join(filter(None, (entry["note"], memo)))
        fields = (word, entry.get("reading", ""), category, entry["meaning"], example, memo)
        cards.append((
            "word/" + word,
            fields,
            tags(category, curated, subtitle=from_subtitle, has_mond=frequency > 0),
            frequency,
        ))

    if include_posts and (not categories or READING in categories):
        for url, (text, note) in sorted(posts.items()):
            summary = clean(note.get("zh_summary"))
            if rank(note) != (True, True) or not summary:
                continue
            front = text.splitlines()[0]
            if len(front) > 180:
                front = front[:180] + "…"
            fields = (front, "", READING, summary, text, "\n".join(filter(None, (clean(note.get("gossip_point")), url))))
            cards.append(("post/" + url, fields, tags(READING, True), 0))
    return cards


def write_tsv(path, cards, header):
    with path.open("w", encoding="utf-8", newline="") as stream:
        if header:
            stream.write("#separator:Tab\n#html:false\n#tags column:7\n#columns:" +
                         "\t".join((*FIELDS, "Anki 标签")) + "\n")
        writer = csv.writer(stream, delimiter="\t", lineterminator="\n", quoting=csv.QUOTE_ALL)
        for _, fields, labels, _ in cards:
            writer.writerow((*fields, labels))


def md_cell(text):
    return (text.replace("\\", "\\\\").replace("|", "\\|").replace("&", "&amp;")
            .replace("<", "&lt;").replace(">", "&gt;").replace("\r", "").replace("\n", "<br>"))


def write_dictionary(path, cards):
    groups = {}
    for key, fields, _, frequency in cards:
        if key.startswith("word/"):
            groups.setdefault(fields[2], []).append((frequency, fields))
    lines = ["# 高频饭圈黑话与 SNS 口语速查词典", "",
             "按本地 Mond 问答中的出现次数排序，同一网址只统计一次。合并词条列出的别写和常用活用，英文按完整单词匹配。", ""]
    for category, rows in sorted(groups.items()):
        lines.extend([f"## {md_cell(category)}", "", "| 日语表达 | 假名 | 中文释义 | 出现次数 | 原句 |",
                      "| --- | --- | --- | ---: | --- |"])
        for count, (word, reading, _, meaning, example, _) in sorted(rows, key=lambda row: (-row[0], row[1][0])):
            lines.append("| " + " | ".join(map(md_cell, (word, reading, meaning, str(count), example))) + " |")
        lines.append("")
    path.write_text("\n".join(lines), encoding="utf-8")


# Anki schema 11 (legacy .apkg). sfld deliberately has integer affinity.
SCHEMA = """
CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null,
    ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null,
    models text not null, decks text not null, dconf text not null, tags text not null);
CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null,
    usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null,
    flags integer not null, data text not null);
CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null,
    mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null,
    ivl integer not null, factor integer not null, reps integer not null, lapses integer not null,
    left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null);
CREATE TABLE revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null,
    ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null);
CREATE TABLE graves (usn integer not null, oid integer not null, type integer not null);
CREATE INDEX ix_notes_usn ON notes(usn);
CREATE INDEX ix_cards_usn ON cards(usn);
CREATE INDEX ix_revlog_usn ON revlog(usn);
CREATE INDEX ix_cards_nid ON cards(nid);
CREATE INDEX ix_cards_sched ON cards(did,queue,due);
CREATE INDEX ix_revlog_cid ON revlog(cid);
CREATE INDEX ix_notes_csum ON notes(csum);
"""


def sha1(text):
    """Anki's first-field checksum requires SHA-1; keep the CLI's six-module footprint."""
    data = bytearray(text.encode("utf-8"))
    bit_length = len(data) * 8
    data.append(0x80)
    data.extend(bytes((56 - len(data)) % 64))
    data.extend(bit_length.to_bytes(8, "big"))
    state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]
    mask = 0xffffffff

    def rotate(value, shift):
        return ((value << shift) | (value >> (32 - shift))) & mask

    for start in range(0, len(data), 64):
        words = [int.from_bytes(data[i:i + 4], "big") for i in range(start, start + 64, 4)]
        for i in range(16, 80):
            words.append(rotate(words[i-3] ^ words[i-8] ^ words[i-14] ^ words[i-16], 1))
        a, b, c, d, e = state
        for i, word in enumerate(words):
            if i < 20:
                f, k = (b & c) | (~b & d), 0x5a827999
            elif i < 40:
                f, k = b ^ c ^ d, 0x6ed9eba1
            elif i < 60:
                f, k = (b & c) | (b & d) | (c & d), 0x8f1bbcdc
            else:
                f, k = b ^ c ^ d, 0xca62c1d6
            a, b, c, d, e = (rotate(a, 5) + f + e + k + word) & mask, a, rotate(b, 30), c, d
        state = [(old + new) & mask for old, new in zip(state, (a, b, c, d, e))]
    return "".join(f"{value:08x}" for value in state)


def collection_meta(now, count):
    front = '<div class="kind">{{分类}}</div><div class="jp" lang="ja">{{日语表达}}</div>'
    back = ('{{FrontSide}}<hr id="answer">{{#假名读音}}<div lang="ja">{{假名读音}}</div>{{/假名读音}}'
            '<p>{{中文释义}}</p>{{#例句或原帖摘录}}<blockquote lang="ja">{{例句或原帖摘录}}</blockquote>{{/例句或原帖摘录}}'
            '{{#语境与瓜点备注}}<aside>{{语境与瓜点备注}}</aside>{{/语境与瓜点备注}}')
    css = (".card{font:20px/1.6 sans-serif;text-align:left;max-width:36em;margin:1.5em auto;padding:0 1em;"
           "overflow-wrap:anywhere}.kind,aside{font-size:.8em;opacity:.8}.jp{font-size:1.35em}"
           "blockquote{margin:1em 0;padding-left:1em;border-left:3px solid #73958e}hr{opacity:.35}")
    model = dict(id=MODEL_ID, name="Mond 日语学习", type=0, mod=now, usn=-1, sortf=0, did=DECK_ID,
                 flds=[dict(name=name, ord=i, sticky=False, rtl=False, font="Arial", size=20, media=[])
                       for i, name in enumerate(FIELDS)],
                 tmpls=[dict(name="日语 → 中文", ord=0, qfmt=front, afmt=back, bqfmt="", bafmt="", did=None)],
                 css=css, latexPre="", latexPost="", latexsvg=False, tags=[], vers=[], req=[[0, "any", [0]]])
    deck = dict(id=DECK_ID, name="Mond 日语学习", mod=now, usn=-1, desc="", dyn=0, conf=1, collapsed=False,
                extendNew=10, extendRev=50, newToday=[0, 0], revToday=[0, 0], lrnToday=[0, 0], timeToday=[0, 0])
    options = dict(id=1, name="Default", mod=0, usn=0, autoplay=True, timer=0, maxTaken=60, replayq=True,
                   new=dict(bury=True, delays=[1, 10], initialFactor=2500, ints=[1, 4], order=1, perDay=20),
                   rev=dict(bury=True, ease4=1.3, fuzz=0.05, ivlFct=1, maxIvl=36500, perDay=200),
                   lapse=dict(delays=[10], leechAction=0, leechFails=8, minInt=1, mult=0))
    conf = dict(activeDecks=[DECK_ID], curDeck=DECK_ID, curModel=str(MODEL_ID), nextPos=count+1)
    decks = {1: dict(deck, id=1, name="Default"), DECK_ID: deck}
    return tuple(json.dumps(obj, ensure_ascii=False) for obj in (conf, {MODEL_ID: model}, decks, {1: options}))


def html(text):
    return (text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace("\r\n", "\n").replace("\r", "\n").replace("\n", "<br>"))


def write_apkg(path, cards):
    if not hasattr(sqlite3.Connection, "serialize"):
        raise ValueError("APKG 需要支持 SQLite serialize 的 Python 3.11+")
    db = sqlite3.connect(":memory:")
    try:
        db.executescript(SCHEMA)
        now, = db.execute("SELECT CAST(strftime('%s','now') AS integer)").fetchone()
        db.execute("INSERT INTO col VALUES(1,?,?,?,11,0,0,0,?,?,?,?,'{}')",
                   (now, now*1000, now*1000, *collection_meta(now, len(cards))))
        for position, (key, fields, labels, _) in enumerate(cards, 1):
            guid = sha1("xiaoouxiang-study/" + key)[:20]
            row_id = now * 1000 + position
            db.execute("INSERT INTO notes VALUES(?,?,?,?, -1,?,?,?,?,0,'')",
                       (row_id, guid, MODEL_ID, now, f" {labels} ", "\x1f".join(map(html, fields)),
                        fields[0], int(sha1(fields[0])[:8], 16)))
            db.execute("INSERT INTO cards VALUES(?,?,?,0,?,-1,0,0,?,0,0,0,0,0,0,0,0,'')",
                       (row_id, row_id, DECK_ID, now, position))
        db.commit()
        with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as package:
            package.writestr("collection.anki2", db.serialize())
            package.writestr("media", "{}")
    finally:
        db.close()


def destination(path):
    original = path.expanduser().absolute()
    if original.drive and any(part.endswith((" ", ".")) or ":" in part
                              for part in original.parts[1:] if part != ".."):
        raise ValueError(f"无效的 Windows 输出路径：{path}")
    path = original.resolve()
    for folder in (DATA, ROOT / "docs", ROOT / ".git"):
        if original.is_relative_to(folder) or path.is_relative_to(folder.resolve()):
            raise ValueError(f"输出路径位于受保护目录：{path}")
    if path.is_dir():
        raise ValueError(f"输出路径需要指定文件名：{path}")
    return path


def stage(path, reserved):
    path.parent.mkdir(parents=True, exist_ok=True)
    index = 0
    while True:
        pending = path.with_name(f".{path.name}.{index}.tmp")
        if pending in reserved:
            index += 1
            continue
        try:
            pending.touch(exist_ok=False)
            return pending
        except FileExistsError:
            index += 1


def main(argv=None):
    parser = argparse.ArgumentParser(description="离线导出 Mond 日语词卡、精读卡与 Markdown 高频词典")
    parser.add_argument("--format", choices=("tsv", "apkg"), default="tsv")
    parser.add_argument("--output", type=Path, help="牌组文件路径，默认 output/mond-study.<format>")
    parser.add_argument("--dict-md", type=Path, help="同时生成 Markdown 词典的路径")
    parser.add_argument("--category", action="append", default=[],
                        help="可重复，如 饭圈黑话、SNS高频词、口语表达、敬语/タメ口切换、原帖精读")
    parser.add_argument("--curated-only", action="store_true", help="仅收录标记精修或命中精修原帖的词")
    parser.add_argument("--include-posts", action="store_true", help="附加精修且值得学习的原帖阅读卡")
    parser.add_argument("--header", action=argparse.BooleanOptionalAction, default=True,
                        help="TSV 包含 Anki 列名与导入指令（默认开启）")
    args = parser.parse_args(argv)
    staged = []
    try:
        deck = destination(args.output or ROOT / "output" / f"mond-study.{args.format}")
        dictionary = destination(args.dict_md) if args.dict_md else None
        if dictionary == deck or (dictionary and (dictionary in deck.parents or deck in dictionary.parents)):
            raise ValueError("牌组和词典需要独立的文件路径")
        cards = collect_cards(DATA, args.category, args.curated_only, args.include_posts)
        reserved = {deck, dictionary}
        pending = stage(deck, reserved)
        staged.append((pending, deck))
        if args.format == "tsv":
            write_tsv(pending, cards, args.header)
        else:
            write_apkg(pending, cards)
        if dictionary:
            pending = stage(dictionary, reserved)
            staged.append((pending, dictionary))
            write_dictionary(pending, cards)
        for pending, path in staged:
            pending.replace(path)
    except (ValueError, OSError, sqlite3.Error) as error:
        parser.exit(1, f"{error}\n")
    finally:
        for pending, _ in staged:
            pending.unlink(missing_ok=True)
    words = sum(key.startswith("word/") for key, *_ in cards)
    print(f"已导出 {words} 张词卡、{len(cards) - words} 张阅读卡 → {deck}")
    if dictionary:
        print(f"速查词典 → {dictionary}")


if __name__ == "__main__":
    main()
