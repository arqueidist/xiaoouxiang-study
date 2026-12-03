"""Build the Mond reading app and its PWA assets from the local archive."""

import hashlib
import json
import re
import struct
import zlib
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unicodedata import normalize

from mond_crawler import ARCHIVE, DATA, UPDATE, atomic_write, read_json


ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "site"
OUTPUT = ROOT / "docs"
CHINA = timezone(timedelta(hours=8))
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
    ), re.IGNORECASE)
    return pattern, lookup


def collect_posts(posts, groups, vocab):
    patterns = list(member_patterns(groups))
    word_pattern, lookup = vocabulary_pattern(vocab)
    examples = [{} for _ in vocab]
    for post in posts:
        original = normalize("NFKC", f"{post['question']}\n{post['answer']}")
        post["tags"] = [member for member, pattern in patterns if pattern.search(original)]
        post["has_member"] = bool(post["tags"])
        post["highlights"] = {}
        for field in ("question", "answer"):
            matches = []
            for sentence in SENTENCE.finditer(post[field]):
                for match in word_pattern.finditer(sentence[0]):
                    index = lookup[match.lastgroup]
                    start = sentence.start() + match.start()
                    matches.append([start, start + len(match[0]), index])
                    # Consider at most one sentence per source post, preferring complete, compact lines.
                    quote = sentence[0].strip()
                    candidates = examples[index]
                    previous = candidates.get(post["id"])
                    if previous is None or len(quote) < len(previous["text"]):
                        candidates[post["id"]] = {"text": quote, "url": post["url"]}
            if matches:
                post["highlights"][field] = matches
    for entry, candidates in zip(vocab, examples):
        entry["examples"] = sorted(candidates.values(), key=lambda match: len(match["text"]))[:2]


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


def build():
    posts = read_json(ARCHIVE, None)
    groups = read_json(DATA / "profiles.json", None)
    vocab = read_json(DATA / "vocab.json", None)
    update = read_json(UPDATE, None)
    if any(source is None for source in (posts, groups, vocab, update)):
        raise SystemExit("缺少数据文件，请检查 data/ 目录。")
    collect_posts(posts, groups, vocab)

    for key in ("updated_at", "latest_batch_at"):
        stamp = update[key]
        update[key + "_local"] = datetime.fromisoformat(stamp).astimezone(CHINA).date().isoformat() if stamp else None
    payload = json.dumps({"posts": posts, "groups": groups, "vocab": vocab, "update": update},
                         ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    html = (SOURCE / "index.html").read_text(encoding="utf-8")
    manifest = {
        "name": "推し手帖 · Mond 问答", "short_name": "推し手帖", "lang": "zh-CN",
        "id": "./", "scope": "./", "start_url": "./", "display": "standalone",
        "theme_color": "#235143", "background_color": "#f5f5ef",
        "icons": [{"src": f"./icon-{size}.png", "sizes": f"{size}x{size}", "type": "image/png", "purpose": "any maskable"}
                  for size in (192, 512)],
    }
    files = {"index.html": html.replace("<!-- SITE_DATA -->", payload),
             "manifest.json": json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
             "styles.css": (SOURCE / "styles.css").read_text(encoding="utf-8"),
             "app.js": (SOURCE / "app.js").read_text(encoding="utf-8"), ".nojekyll": ""}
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
    for category in dict.fromkeys(entry["category"] for entry in vocab):
        entries = [entry for entry in vocab if entry["category"] == category]
        print(f"{category}命中 {sum(bool(entry['examples']) for entry in entries)}/{len(entries)} 个词。")


if __name__ == "__main__":
    build()
