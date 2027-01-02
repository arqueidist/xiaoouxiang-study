"""Build the Mond reading app and its PWA assets from the local archive."""

import hashlib
import json
import re
import struct
import zlib
from datetime import datetime, timezone
from pathlib import Path
from unicodedata import normalize

from feed_crawler import FEED, GROUPS, JAPAN, utc_date
from mond_crawler import DATA, SOURCES, account_paths, atomic_write, read_json, sort_date
from study_data import CHINA, NOTES, SASHIHARA_GROUP, UNKNOWN_DATE, notes_by_url, post_url, sashihara_posts


ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "site"
OUTPUT = ROOT / "docs"
SENTENCE = re.compile(r"[^。！？!?\n]+[。！？!?]*")
WORD_VARIANTS = json.loads((SOURCE / "word_variants.json").read_text(encoding="utf-8"))
MEMBER_PATTERNS = {
    # The shortest nicknames need context to avoid words such as ももか and もったいない.
    "もも": r"もも(?=[\s、。！？!?,・／/）)]|$|ちゃん|さん|推し|[がはをにのも](?![ぁ-ゖ]))",
    "さや": r"さや(?!か|しい|わか)",
    "なご": r"なご(?=[\s、。！？!?,・／/）)]|$|ちゃん|さん|推し|[がはをにの])",
    "瞳": r"(?<![\u3400-\u9fff])瞳(?![\u3400-\u9fff])(?=$|[\s、。！？!?,・／/）)]|ちゃん|さん|推し|が|は|も)",
    "林": r"(?<![\u3400-\u9fff])林(?![\u3400-\u9fff])|(?<=石田)林|(?<=成石)林(?=中村)",
    "森": r"(?<![\u3400-\u9fff])森(?![\u3400-\u9fff])|(?<=矢野)森(?=が)",
}


def literal_pattern(term):
    pattern = re.escape(term)
    if re.fullmatch(r"[A-Za-z0-9]+", term):
        return rf"(?<![A-Za-z0-9_]){pattern}(?![A-Za-z0-9_])"
    return pattern


def member_patterns(groups):
    for group in groups:
        for member in group["members"]:
            aliases = {normalize("NFKC", name) for name in [member["name"], *member["aliases"]]}
            yield member["id"], re.compile("|".join(
                MEMBER_PATTERNS.get(alias, literal_pattern(alias)) for alias in sorted(aliases)
            ), re.IGNORECASE)


def vocabulary_pattern(vocab):
    variants = []
    for i, entry in enumerate(vocab):
        word = entry["word"]
        forms = dict.fromkeys([
            word,
            *(part.strip() for part in word.split(" / ") if part.strip()),
            *WORD_VARIANTS.get(word, []),
        ])
        for term in forms:
            variants.append((term, i))
    variants.sort(key=lambda item: len(item[0]), reverse=True)
    lookup = {f"term{i}": index for i, (_, index) in enumerate(variants)}
    pattern = re.compile("|".join(
        f"(?P<term{i}>{literal_pattern(term)})" for i, (term, _) in enumerate(variants)
    ) or r"(?!)", re.IGNORECASE)
    return pattern, lookup


def collect_posts(posts, groups, fields=("question", "answer")):
    patterns = list(member_patterns(groups))
    for post in posts:
        original = normalize("NFKC", "\n".join(post[field] for field in fields))
        post["tags"] = [member for member, pattern in patterns if pattern.search(original)]
        post["has_member"] = bool(post["tags"])


def collect_vocabulary(posts, feed, vocab):
    word_pattern, lookup = vocabulary_pattern(vocab)
    examples = [{} for _ in vocab]
    hit_posts = [set() for _ in vocab]
    for rows, fields in ((posts, ("question", "answer")), (feed, ("title", "snippet"))):
        for row in rows:
            row["highlights"] = {}
            for field in fields:
                matches = []
                for sentence in SENTENCE.finditer(row[field]):
                    for match in word_pattern.finditer(sentence[0]):
                        index = lookup[match.lastgroup]
                        start = sentence.start() + match.start()
                        matches.append([start, start + len(match[0]), index])
                        quote = sentence[0].strip()
                        candidates = examples[index]
                        key = row["url"] or row["id"]
                        hit_posts[index].add(key)
                        previous = candidates.get(key)
                        if quote.endswith("…"):
                            continue
                        if previous is None or len(quote) < len(previous["text"]):
                            candidates[key] = {"text": quote, "url": row["url"], "collection": "Mond" if rows is posts else "吃瓜"}
                if matches:
                    row["highlights"][field] = matches
    for entry, candidates, matched_posts in zip(vocab, examples, hit_posts):
        static_examples = []
        seen_texts = set()
        if isinstance(entry.get("examples"), list):
            for item in entry["examples"]:
                if not isinstance(item, dict):
                    continue
                raw_text = item.get("text")
                if not isinstance(raw_text, str) or not raw_text.strip():
                    continue
                text = raw_text.strip()
                key = normalize("NFKC", text)
                if key in seen_texts:
                    continue
                seen_texts.add(key)
                collection = item.get("collection") if isinstance(item.get("collection"), str) else ""
                url = item.get("url") if isinstance(item.get("url"), str) else ""
                static_item = {"text": text, "url": url.strip(), "collection": collection.strip(), "stored": True}
                if isinstance(item.get("note"), str) and item["note"].strip():
                    static_item["note"] = item["note"].strip()
                if isinstance(item.get("cloze"), str) and item["cloze"].strip():
                    static_item["cloze"] = item["cloze"].strip()
                static_examples.append(static_item)
        entry["freq"] = len(matched_posts)
        ordered = sorted(
            candidates.values(),
            key=lambda match: (
                0 if 14 <= len(match["text"]) <= 85 else 1,
                abs(len(match["text"]) - 38),
                len(match["text"]),
            ),
        )
        if ordered:
            # Prefer readable full-context sentences and include both collections when present.
            other = next((quote for quote in ordered[1:] if quote["collection"] != ordered[0]["collection"]), None)
            if other:
                rest = [quote for quote in ordered[1:] if quote is not other]
                matched = [ordered[0], other, *rest[:1]]
            else:
                matched = ordered[:3]
        else:
            matched = []
        merged = list(static_examples)
        for quote in matched:
            key = normalize("NFKC", quote["text"])
            if key not in seen_texts:
                merged.append(quote)
                seen_texts.add(key)
        entry["examples"] = merged


def local_day(stamp):
    return datetime.fromisoformat(stamp).astimezone(CHINA).date().isoformat() if stamp else None


def load_mond(accounts):
    archive = {}
    individual = []
    loaded = set()
    for account in accounts:
        username = account["username"]
        if username.lower() in loaded:
            continue
        loaded.add(username.lower())
        paths = account_paths(username)
        for post in read_json(paths.archive, []):
            key = post["url"] or post["id"]
            archive.setdefault(key, {**post, "source_name": account.get("name", username)})
        update = read_json(paths.update, {})
        if update:
            individual.append(update)
    checked = max((local_day(row["updated_at"]) for row in individual), default=None)
    batches = [row for row in individual if row["latest_batch_at"]]
    batch_day = max((local_day(row["latest_batch_at"]) for row in batches), default=None)
    update = {"updated_at_local": checked, "latest_batch_at_local": batch_day,
              "new_count": sum(row["new_count"] for row in individual if local_day(row["updated_at"]) == checked),
              "latest_batch_ids": sorted({key for row in batches if local_day(row["latest_batch_at"]) == batch_day for key in row["latest_batch_ids"]})}
    return sorted(archive.values(), key=sort_date, reverse=True), update


def png_icon(size):
    def color(x, y):
        if 43 <= x <= 75 and 35 <= y <= 64:
            return bytes((184, 217, 200, 255))
        if 24 <= x <= 65 and 27 <= y <= 57 or 30 <= x <= 39 and 57 < y <= 64 and x + y <= 94:
            if 33 <= x <= 54 and 37 <= y <= 40 or 33 <= x <= 47 and 45 <= y <= 48:
                return bytes((35, 81, 67, 255))
            return bytes((250, 248, 240, 255))
        return bytes((35, 81, 67, 255))

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    pixels = b"".join(b"\0" + b"".join(color(x * 100 // size, y * 100 // size) for x in range(size))
                      for y in range(size))
    header = struct.pack(">2I5B", size, size, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(pixels)) + chunk(b"IEND", b"")


def write_text(name, content):
    path = OUTPUT / name
    if not path.exists() or path.read_bytes() != content.encode("utf-8"):
        atomic_write(path, content)


def prepare_feed(feed):
    for post in feed:
        try:
            stamp = utc_date(post["published_at"], JAPAN)
            post["published_at"] = stamp
            post["published_label"] = datetime.fromisoformat(stamp).astimezone(JAPAN).strftime("%Y/%m/%d %H:%M JST")
        except (KeyError, AttributeError, ValueError, TypeError, OverflowError):
            post["published_label"] = ""
    feed.sort(key=lambda post: post["published_at"] if post["published_label"] else "", reverse=True)


def pending_digest(mond, notes):
    pending = [post for post in sashihara_posts(mond, [])
               if notes.get(post_url(post["url"]), {}).get("source") != "curated"]
    selected = pending[:50]
    lines = ["# 近期指原系新帖 · 待精读", ""]
    if not selected:
        lines.append("暂无待精读新帖。")
    else:
        window = "最新待精读帖子"
        lines.extend([f"{len(selected)} 条 · {window}", "",
                      "请按固定四步顺序分析（先讲瓜 → 再拆词 → 更新成员档案 → 最后给标准格式 patch.json，包含 vocab、profiles 和 notes，按原帖 URL 索引）。", ""])
        for number, post in enumerate(selected, 1):
            stamp = post["date"].astimezone(CHINA).strftime("%Y-%m-%d %H:%M（北京时间）") if post["date"] != UNKNOWN_DATE else "日期不详"
            lines.extend([f"## {number}. {post['source']} · {stamp}", "", f"原帖 URL：{post['url']}", "",
                          post["title"], "", post["text"], ""])
    return "\n".join(lines).rstrip() + "\n"


def build(*, update_digest=True):
    sources = read_json(SOURCES, {})
    enable_non_mond = False
    accounts = sources.get("mond", [])
    posts, update = load_mond(accounts)
    mond_accounts = list(dict.fromkeys(account.get("name", account["username"]) for account in accounts))
    feed = read_json(FEED, [])
    feed = [post for post in feed if post.get("source_type") == "Mond"]
    groups = read_json(DATA / "profiles.json", None)
    vocab = read_json(DATA / "vocab.json", None)
    if groups is None or vocab is None:
        raise SystemExit("缺少数据文件，请检查 data/ 目录。")
    collect_posts(posts, groups)
    collect_posts(feed, groups, ("title", "snippet"))
    prepare_feed(feed)
    collect_vocabulary(posts, feed, vocab)
    built = datetime.now(timezone.utc).replace(microsecond=0)
    notes = read_json(NOTES, {})
    indexed_notes = notes_by_url(notes)
    posts_by_url = {post_url(post["url"]): post for post in posts if post.get("url")}
    compact_feed = []
    for post in feed:
        key = post_url(post["url"]) if post.get("url") else ""
        note = indexed_notes.get(key) if key else None
        original = posts_by_url.get(key) if key else None
        has_highlights = bool(original["highlights"]) if original is not None else bool(post["highlights"])
        if note is not None and note.get("source") == "curated":
            post["auto_study"] = post["group"] == SASHIHARA_GROUP and (note["study_worthy"] is True)
        else:
            post["auto_study"] = post["group"] == SASHIHARA_GROUP and (
                has_highlights or (note is not None and note["study_worthy"] is True)
            )
        if original is not None and post.get("source_type") == "Mond":
            slim = {k: v for k, v in post.items() if k not in ("title", "snippet", "highlights", "tags", "has_member")}
            slim["post_id"] = original["id"]
            compact_feed.append(slim)
        else:
            compact_feed.append(post)
    digest = pending_digest(posts, indexed_notes)
    digest_path = DATA / "pending_digest.md"
    if update_digest and (not digest_path.exists() or digest_path.read_text(encoding="utf-8") != digest):
        atomic_write(digest_path, digest)
    build_time = {"iso": built.isoformat(), "label": built.astimezone(CHINA).strftime("%Y-%m-%d %H:%M:%S（北京时间）")}
    active_groups = GROUPS if enable_non_mond else tuple(dict.fromkeys(post["group"] for post in feed))
    payload = json.dumps({"posts": posts, "feed": compact_feed, "feed_groups": active_groups, "groups": groups, "vocab": vocab,
                          "word_variants": WORD_VARIANTS,
                          "update": update, "build_time": build_time, "notes": notes,
                          "mond_accounts": mond_accounts,
                          "enable_non_mond_feeds": enable_non_mond},
                         ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    html = (SOURCE / "index.html").read_text(encoding="utf-8")
    css = (SOURCE / "styles.css").read_text(encoding="utf-8")
    script = "\n".join((SOURCE / name).read_text(encoding="utf-8") for name in ("learning.js", "practice.js", "app.js", "sync.js"))
    html = html.replace("<!-- SITE_STYLES -->", css).replace("<!-- SITE_SCRIPT -->", script).replace("<!-- SITE_DATA -->", payload)
    manifest = {
        "name": "推し語手帖 · 日语黑话与用法学习", "short_name": "推し語手帖", "lang": "zh-CN",
        "id": "./", "scope": "./", "start_url": "./", "display": "standalone",
        "theme_color": "#235143", "background_color": "#f5f5ef",
        "icons": [{"src": f"./icon-{size}.png", "sizes": f"{size}x{size}", "type": "image/png", "purpose": "any maskable"}
                  for size in (192, 512)],
    }
    files = {"index.html": html,
             "manifest.json": json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
             ".nojekyll": ""}
    worker = (SOURCE / "sw.js").read_text(encoding="utf-8")
    icons = {f"icon-{size}.png": png_icon(size) for size in (192, 512)}
    revision = hashlib.sha256("\0".join([worker, *files.values()]).encode("utf-8"))
    for icon in icons.values():
        revision.update(icon)
    files["sw.js"] = worker.replace("__REVISION__", revision.hexdigest()[:12])

    OUTPUT.mkdir(exist_ok=True)
    for stale in ("styles.css", "app.js"):
        (OUTPUT / stale).unlink(missing_ok=True)
    for name, content in files.items():
        write_text(name, content)
    for name, content in icons.items():
        path = OUTPUT / name
        if not path.exists() or path.read_bytes() != content:
            path.write_bytes(content)
    print(f"共 {len(posts)} 条问答，其中 {sum(post['has_member'] for post in posts)} 条有成员标签。")
    counts = " / ".join(f"{group} {sum(row['group'] == group for row in feed)}" for group in GROUPS)
    print(f"吃瓜流共 {len(feed)} 条（{counts}）。")
    for category in dict.fromkeys(entry["category"] for entry in vocab):
        entries = [entry for entry in vocab if entry["category"] == category]
        print(f"{category}命中 {sum(bool(entry['examples']) for entry in entries)}/{len(entries)} 个词。")


if __name__ == "__main__":
    build()
