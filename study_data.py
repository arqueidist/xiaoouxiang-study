"""Shared source selection and note handling for the study site."""

from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qsl, urlencode, urlsplit

from feed_crawler import JAPAN, canonical_url, utc_date
from mond_crawler import DATA, sort_date


SASHIHARA_GROUP = "指原系"
NOTES = DATA / "ai_notes.json"
CHINA = timezone(timedelta(hours=8))
UNKNOWN_DATE = datetime.min.replace(tzinfo=timezone.utc)


def post_url(url):
    parts = urlsplit(canonical_url(url))
    query = urlencode(sorted(parse_qsl(parts.query, keep_blank_values=True)))
    return parts._replace(path=parts.path.rstrip("/") or "/", query=query).geturl()


def notes_by_url(notes):
    indexed = {}
    for url, note in notes.items():
        key = post_url(url)
        if key not in indexed or note.get("source") == "curated":
            indexed[key] = note
    return indexed


def note_fields(note):
    if (not isinstance(note, dict) or not isinstance(note.get("zh_summary"), str)
            or not note["zh_summary"].strip() or not isinstance(note.get("gossip_point"), str)
            or not isinstance(note.get("study_worthy"), bool)):
        raise ValueError("笔记须包含 zh_summary、gossip_point 和布尔值 study_worthy")
    return {field: note[field] for field in ("zh_summary", "gossip_point", "study_worthy")}


def feed_date(post):
    try:
        return datetime.fromisoformat(utc_date(post["published_at"], JAPAN))
    except (KeyError, AttributeError, ValueError, TypeError, OverflowError):
        return UNKNOWN_DATE


def sashihara_posts(mond, feed):
    """Merge the two sources by original URL, preferring the full Mond text."""
    rows = {}
    for post in mond:
        if post.get("url"):
            key = post_url(post["url"])
            source_name = post.get("source_name") or "tomoko_equall"
            rows[key] = {
                "url": post["url"], "source": f"Mond · {source_name}", "source_name": source_name, "date": sort_date(post),
                "title": post["question"], "text": post["answer"],
            }
            if post.get("matched_keywords"):
                rows[key]["matched_keywords"] = post["matched_keywords"]
    for post in feed:
        if post.get("source_type") == "Mond" and post.get("group") == SASHIHARA_GROUP and post.get("url"):
            key = post_url(post["url"])
            if key not in rows:
                rows[key] = {
                    "url": post["url"], "source": post["source_name"], "source_name": post["source_name"],
                    "date": feed_date(post), "title": post["title"], "text": post["snippet"],
                }
                if post.get("matched_keywords"):
                    rows[key]["matched_keywords"] = post["matched_keywords"]
    return sorted(rows.values(), key=lambda row: row["date"], reverse=True)
