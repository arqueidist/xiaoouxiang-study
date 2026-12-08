"""Build the Mond reading app and its PWA assets from the local archive."""

import hashlib
import json
import re
import struct
import zlib
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unicodedata import normalize

from feed_crawler import FEED, GROUPS, JAPAN, utc_date
from mond_crawler import DATA, SOURCES, account_paths, atomic_write, read_json, sort_date
from study_data import CHINA, NOTES, SASHIHARA_GROUP, UNKNOWN_DATE, notes_by_url, post_url, sashihara_posts


ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "site"
OUTPUT = ROOT / "docs"
SENTENCE = re.compile(r"[^。！？!?\n]+[。！？!?]*")
WORD_VARIANTS = {
    "リンク": ["LINK"],
    "当たり障りの無い": ["当たり障りのない"],
    "降りる": ["降りた", "降りて"],
    "積む": ["積んだ", "積んで", "積まない"],
    "調子に乗る": ["調子に乗って", "調子に乗った"],
    "蔑ろにする": ["蔑ろにされる", "蔑ろにしすぎ", "蔑ろにして", "蔑ろにした"],
    "イキる": ["イキって", "イキった"],
    "物申す": ["物申して", "物申した"],
    "全握 / 個握": ["全握", "個握"],
    "ひらがな": ["ひなた坂46"],
}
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
    variants = [(term, i) for i, entry in enumerate(vocab)
                for term in [entry["word"], *WORD_VARIANTS.get(entry["word"], [])]]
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
                        previous = candidates.get(key)
                        if quote.endswith("…"):
                            continue
                        if previous is None or len(quote) < len(previous["text"]):
                            candidates[key] = {"text": quote, "url": row["url"], "collection": "Mond" if rows is posts else "吃瓜"}
                if matches:
                    row["highlights"][field] = matches
    for entry, candidates in zip(vocab, examples):
        ordered = sorted(candidates.values(), key=lambda match: len(match["text"]))
        if ordered:
            # When both collections have examples, show one from each.
            other = next((quote for quote in ordered[1:] if quote["collection"] != ordered[0]["collection"]), None)
            entry["examples"] = [ordered[0], other] if other else ordered[:2]
        else:
            entry["examples"] = []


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


def pending_digest(mond, feed, notes, built, tag_names_by_url=None, limit=300):
    pending = [post for post in sashihara_posts(mond, feed)
               if notes.get(post_url(post["url"]), {}).get("source") != "curated"]
    recent = [post for post in pending if built - timedelta(days=7) <= post["date"] <= built]
    selected = pending[:50]
    items = []
    for post in pending[:limit]:
        key = post_url(post["url"])
        is_recent = built - timedelta(days=7) <= post["date"] <= built
        date_short = post["date"].astimezone(CHINA).strftime("%Y-%m-%d %H:%M") if post["date"] != UNKNOWN_DATE else "日期不详"
        date_full = f"{date_short}（北京时间）" if post["date"] != UNKNOWN_DATE else "日期不详"
        note = notes.get(key)
        item = {
            "url": post["url"],
            "source": post["source"],
            "source_name": post["source_name"],
            "date_label": date_short,
            "date_full": date_full,
            "date_day": post["date"].astimezone(CHINA).date().isoformat() if post["date"] != UNKNOWN_DATE else "",
            "date_ts": int(post["date"].timestamp() * 1000) if post["date"] != UNKNOWN_DATE else None,
            "is_recent": is_recent,
            "has_api_note": bool(note and note.get("source") == "api"),
            "tags": (tag_names_by_url or {}).get(key, []),
            "title": post["title"],
        }
        if post.get("matched_keywords"):
            item["matched_keywords"] = post["matched_keywords"]
        items.append(item)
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
    return "\n".join(lines).rstrip() + "\n", len(selected), items


def build():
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
    member_names = {member["id"]: member["name"] for group in groups for member in group["members"]}
    tag_names_by_url = {}
    for row in (*feed, *posts):
        if row.get("url"):
            tag_names_by_url[post_url(row["url"])] = [member_names[tag] for tag in row.get("tags", []) if tag in member_names]
    for post in feed:
        note = indexed_notes.get(post_url(post["url"])) if post["url"] else None
        if note is not None and note.get("source") == "curated":
            post["auto_study"] = post["group"] == SASHIHARA_GROUP and (note["study_worthy"] is True)
        else:
            post["auto_study"] = post["group"] == SASHIHARA_GROUP and (
                bool(post["highlights"]) or (note is not None and note["study_worthy"] is True)
            )
    digest, digest_count, pending_items = pending_digest(
        posts, feed if enable_non_mond else [], indexed_notes, built, tag_names_by_url
    )
    digest_path = DATA / "pending_digest.md"
    if not digest_path.exists() or digest_path.read_text(encoding="utf-8") != digest:
        atomic_write(digest_path, digest)
    build_time = {"iso": built.isoformat(), "label": built.astimezone(CHINA).strftime("%Y-%m-%d %H:%M:%S（北京时间）")}
    active_groups = GROUPS if enable_non_mond else tuple(dict.fromkeys(post["group"] for post in feed))
    payload = json.dumps({"posts": posts, "feed": feed, "feed_groups": active_groups, "groups": groups, "vocab": vocab,
                          "update": update, "build_time": build_time, "notes": notes,
                          "mond_accounts": mond_accounts,
                          "enable_non_mond_feeds": enable_non_mond,
                          "pending_items": pending_items, "pending_count": len(pending_items)},
                         ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    html = (SOURCE / "index.html").read_text(encoding="utf-8")
    css = (SOURCE / "styles.css").read_text(encoding="utf-8")
    script = "\n".join((SOURCE / name).read_text(encoding="utf-8") for name in ("app.js", "sync.js"))
    html = html.replace("<!-- SITE_STYLES -->", css).replace("<!-- SITE_SCRIPT -->", script).replace("<!-- SITE_DATA -->", payload)
    manifest = {
        "name": "推し手帖 · 吃瓜与日语学习", "short_name": "推し手帖", "lang": "zh-CN",
        "id": "./", "scope": "./", "start_url": "./", "display": "standalone",
        "theme_color": "#235143", "background_color": "#f5f5ef",
        "icons": [{"src": f"./icon-{size}.png", "sizes": f"{size}x{size}", "type": "image/png", "purpose": "any maskable"}
                  for size in (192, 512)],
    }
    files = {"index.html": html,
             "manifest.json": json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
             "styles.css": css, "app.js": script, ".nojekyll": ""}
    worker = (SOURCE / "sw.js").read_text(encoding="utf-8")
    icons = {f"icon-{size}.png": png_icon(size) for size in (192, 512)}
    revision = hashlib.sha256("\0".join([worker, *files.values()]).encode("utf-8"))
    for icon in icons.values():
        revision.update(icon)
    files["sw.js"] = worker.replace("__REVISION__", revision.hexdigest()[:12])

    OUTPUT.mkdir(exist_ok=True)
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
