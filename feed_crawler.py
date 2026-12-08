"""Build the gossip feed exclusively from local Mond archives."""
import hashlib
import logging
import re
from collections import Counter
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from mond_crawler import DATA, SOURCES, account_paths, archive_lock, plain_text, read_json, save_json

FEED = DATA / "gossip_feed.json"
JAPAN = timezone(timedelta(hours=9))
GROUPS = ("指原系", "乃木坂46", "櫻坂46", "日向坂46", "AKB48")
GROUP_LIMIT = 200
LOG = logging.getLogger(__name__)

def utc_date(text, default_zone):
    value = text.strip()
    try:
        stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        stamp = parsedate_to_datetime(value)
    return stamp.replace(tzinfo=stamp.tzinfo or default_zone).astimezone(timezone.utc).isoformat(timespec="seconds")


def canonical_url(url):
    parts = urlsplit(url)
    if parts.scheme not in {"http", "https"} or not parts.hostname or parts.username or parts.password:
        raise ValueError("无效原帖链接")
    query = [(key, value) for key, value in parse_qsl(parts.query, keep_blank_values=True)
             if not key.lower().startswith("utm_") and key.lower() not in {"fbclid", "gclid"}]
    return urlunsplit((parts.scheme, parts.netloc.lower(), parts.path or "/", urlencode(query), ""))


def clean(value):
    value = re.sub(r"<(script|style)\b[^>]*>.*?</\1\s*>", "", value, flags=re.I | re.S)
    return " ".join(plain_text(value).split())


def shorten(value, limit):
    return value if len(value) <= limit else value[:limit].rstrip() + "…"


def record(group, kind, name, title, snippet, url, stamp, default_zone=JAPAN, **extra):
    url = canonical_url(url)
    return {"id": hashlib.sha256(url.encode()).hexdigest()[:20], "group": group, "source_type": kind,
            "source_name": name, "title": shorten(title, 220), "snippet": shorten(snippet, 180),
            "url": url, "published_at": utc_date(stamp, default_zone), **extra}


def mond_posts(account):
    archive = read_json(account_paths(account["username"]).archive, [])
    for post in archive:
        question, answer = (" ".join(post[key].split()) for key in ("question", "answer"))
        if not question and not answer:
            continue
        metadata = {"matched_keywords": post["matched_keywords"]} if post.get("matched_keywords") else {}
        try:
            yield record(account["group"], "Mond", account.get("name", account["username"]),
                         shorten(question or answer, 120), answer if question else "", post["url"], post["created_at"],
                         timezone.utc, **metadata)
        except (ValueError, TypeError) as error:
            LOG.warning("Mond · %s：跳过无效条目（%s）", account["username"], error)


def main():
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    with archive_lock(FEED):
        config = read_json(SOURCES, {})
        unique = {}
        for account in config.get("mond", []):
            for post in mond_posts(account):
                unique[post["url"]] = post
        counts = Counter()
        output = []
        for post in sorted(unique.values(), key=lambda row: (row["published_at"], row["id"]), reverse=True):
            slot = (post["group"], post["source_name"])
            if counts[slot] < GROUP_LIMIT:
                output.append(post)
                counts[slot] += 1
        if not FEED.exists() or output != read_json(FEED, []):
            save_json(FEED, output)
    LOG.info("合并后 %s 条 Mond 问答", len(output))


if __name__ == "__main__":
    main()
