"""Merge public RSS, Girls Channel topics, and archived Mond Q&A."""

import hashlib
import logging
import re
import time
from collections import Counter
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
from urllib.parse import parse_qsl, quote, urlencode, urljoin, urlsplit, urlunsplit
from urllib.request import Request, urlopen
from xml.etree import ElementTree as ET

from mond_crawler import DATA, SOURCES, account_paths, archive_lock, plain_text, read_json, save_json


FEED = DATA / "gossip_feed.json"
JAPAN = timezone(timedelta(hours=9))
GROUPS = ("指原系", "乃木坂46", "櫻坂46", "日向坂46", "AKB48")
GROUP_LIMIT = 40
GIRLS = "https://girlschannel.net"
USER_AGENT = "Mozilla/5.0 (compatible; MondNotebook/2.1; public feed reader)"
TOPIC = re.compile(r"/topics/(\d+)/?")
GIRLS_DATE = re.compile(r"(\d{4}/\d{1,2}/\d{1,2})(?:\([^)]*\))?\s+(\d{1,2}:\d{2})")
LOG = logging.getLogger(__name__)


class Fetcher:
    def __init__(self):
        self.last_request = None

    def get(self, url):
        if self.last_request is not None:
            time.sleep(max(0, 1.5 - (time.monotonic() - self.last_request)))
        self.last_request = time.monotonic()
        headers = {"User-Agent": USER_AGENT, "Accept-Language": "ja,en;q=0.7",
                   "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml, text/html, */*;q=0.5"}
        with urlopen(Request(url, headers=headers), timeout=12) as response:
            data = response.read(2_000_001)
            if len(data) > 2_000_000:
                raise ValueError("响应超过 2 MB")
            return data, response.geturl()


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
    if parts.hostname == "girlschannel.net" and (topic := TOPIC.fullmatch(parts.path)):
        return f"{GIRLS}/topics/{topic[1]}/"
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


def field(node, *names):
    for name in names:
        for child in node:
            if child.tag.rsplit("}", 1)[-1] == name:
                value = "".join(child.itertext()).strip()
                if name == "link" and child.get("href") and child.get("rel", "alternate") == "alternate":
                    return child.get("href")
                if value:
                    return value
    return ""


def rss_posts(raw, base, group, name):
    root = ET.fromstring(raw)
    if root.tag.rsplit("}", 1)[-1] not in {"rss", "RDF", "feed"}:
        raise ValueError("没有找到 RSS、RDF 或 Atom feed")
    output = []
    for node in root.iter():
        if node.tag.rsplit("}", 1)[-1] not in {"item", "entry"}:
            continue
        title = clean(field(node, "title"))
        link = field(node, "link")
        if not title or not link:
            continue
        try:
            snippet = clean(field(node, "description", "summary", "encoded", "content"))
            if snippet == title:
                snippet = ""
            output.append(record(group, "まとめ", name, title, snippet, urljoin(base, link),
                                 field(node, "pubDate", "date", "published", "issued", "updated", "modified")))
        except (ValueError, TypeError) as error:
            LOG.warning("%s：跳过无效条目（%s）", name, error)
    if not output:
        raise ValueError("RSS 没有可用的带日期条目")
    return output


def rss_source(group, source, fetcher):
    try:
        return rss_posts(*fetcher.get(source["url"]), group, source["name"])
    except (OSError, ValueError, ET.ParseError) as error:
        if not source.get("fallback_url"):
            raise
        LOG.warning("%s：主地址失败，尝试备用地址（%s）", source["name"], error)
        return rss_posts(*fetcher.get(source["fallback_url"]), group, source["name"])


class TopicList(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.rows = []
        self.row = None
        self.title = False
        self.list_depth = 0

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = attrs.get("class", "").split()
        if tag == "ul" and (self.list_depth or "topic-list" in classes):
            self.list_depth += 1
        if self.list_depth and tag == "a":
            link = attrs.get("href", "")
            if TOPIC.fullmatch(urlsplit(link).path):
                self.row = {"link": link, "title": [], "meta": []}
        if self.row is not None and tag == "p" and "title" in classes:
            self.title = True

    def handle_endtag(self, tag):
        if tag == "ul" and self.list_depth:
            self.list_depth -= 1
        if tag == "p":
            self.title = False
        if tag == "a" and self.row is not None:
            if self.row["title"]:
                self.rows.append(self.row)
            self.row = None
            self.title = False

    def handle_data(self, data):
        if self.row is not None:
            self.row["title" if self.title else "meta"].append(data)


def girls_posts(raw, _base, group, keyword):
    parser = TopicList()
    page = raw.decode("utf-8")
    parser.feed(page)
    parser.close()
    output = []
    for row in parser.rows:
        meta = " ".join(row["meta"])
        stamp = GIRLS_DATE.search(meta)
        comments = re.search(r"([\d,]+)\s*コメント", meta)
        if stamp and comments:
            try:
                local = datetime.strptime(f"{stamp[1]} {stamp[2]}", "%Y/%m/%d %H:%M").replace(tzinfo=JAPAN)
                topic_id = TOPIC.fullmatch(urlsplit(row["link"]).path)[1]
                output.append(record(group, "ガルちゃん", f"ガルちゃん · {keyword}", " ".join("".join(row["title"]).split()),
                                     "", f"{GIRLS}/topics/{topic_id}/", local.isoformat(),
                                     comment_count=int(comments[1].replace(",", ""))))
            except ValueError as error:
                LOG.warning("ガルちゃん · %s：跳过无效条目（%s）", keyword, error)
    if not output and not re.search(r"(?<!\d)0件|見つかりません|ありませんでした", page):
        raise ValueError("关键词页没有可读话题或搜索结果")
    return sorted(output, key=lambda post: post["published_at"], reverse=True)[:GROUP_LIMIT]


def girls_source(source, fetcher):
    keyword = source["keyword"]
    for term in [keyword, *source.get("aliases", [])]:
        url = f"{GIRLS}/topics/keyword/{quote(term, safe='')}/"
        try:
            posts = girls_posts(*fetcher.get(url), source["group"], keyword)
            if posts:
                if term != keyword:
                    LOG.info("ガルちゃん · %s：使用关键词别名 %s", keyword, term)
                return posts
        except (OSError, ValueError) as error:
            LOG.warning("ガルちゃん · %s：%s", term, error)
    return []


class TopicDescription(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.description = ""

    def handle_starttag(self, tag, attrs):
        if tag == "meta":
            attrs = dict(attrs)
            if attrs.get("property") == "og:description" or (not self.description and attrs.get("name") == "description"):
                self.description = attrs.get("content", "")


def enrich_girls(output, previous, fetcher):
    cached = {post["url"]: post["snippet"] for post in previous if post["source_type"] == "ガルちゃん" and post["snippet"]}
    failures = 0
    for post in output:
        if post["source_type"] != "ガルちゃん" or post["snippet"]:
            continue
        if post["url"] in cached:
            post["snippet"] = cached[post["url"]]
        elif failures < 2:
            try:
                raw, _ = fetcher.get(post["url"])
                parser = TopicDescription()
                parser.feed(raw.decode("utf-8"))
                parser.close()
                snippet = clean(parser.description)
                if snippet != post["title"]:
                    post["snippet"] = shorten(snippet, 180)
                failures = 0
            except (OSError, ValueError) as error:
                failures += 1
                LOG.warning("ガルちゃん：摘要不可用 %s（%s）", post["url"], error)


def mond_posts(account):
    archive = read_json(account_paths(account["username"]).archive, [])
    for post in archive:
        question, answer = (" ".join(post[key].split()) for key in ("question", "answer"))
        if not question and not answer:
            continue
        try:
            yield record(account["group"], "Mond", account.get("name", account["username"]),
                         shorten(question or answer, 120), answer if question else "", post["url"], post["created_at"], timezone.utc)
        except (ValueError, TypeError) as error:
            LOG.warning("Mond · %s：跳过无效条目（%s）", account["username"], error)


def source_key(post):
    return post["group"], post["source_type"], post["source_name"]


def collect(config, previous, fetcher):
    refreshed = {}
    fresh = []
    prior_counts = Counter(source_key(post) for post in previous)

    def attempt(group, kind, name, load):
        if group not in GROUPS:
            LOG.warning("%s：跳过未知阵营 %s", name, group)
            return
        key = (group, kind, name)
        refreshed.setdefault(key, False)
        try:
            posts = list(load())
        except Exception as error:
            LOG.warning("%s · %s：抓取失败（%s），保留 %s 条历史", group, name, error, prior_counts[key])
            return
        if not posts:
            LOG.warning("%s · %s：返回 0 条，保留 %s 条历史", group, name, prior_counts[key])
            return
        refreshed[key] = True
        fresh.extend(posts)
        latest = max(post["published_at"] for post in posts)
        LOG.info("%s · %s：%s 条，最新 %s", group, name, len(posts), latest)

    enable_non_mond = bool(config.get("enable_non_mond_feeds", False))
    if enable_non_mond:
        for group, feeds in config.get("rss", {}).items():
            for source in feeds:
                attempt(group, "まとめ", source["name"],
                        lambda group=group, source=source: rss_source(group, source, fetcher))
        for source in config.get("girls_channel", []):
            keyword = source["keyword"]
            attempt(source["group"], "ガルちゃん", f"ガルちゃん · {keyword}",
                    lambda source=source: girls_source(source, fetcher))
    else:
        LOG.info("已关闭非 Mond 源（enable_non_mond_feeds=false），仅合并 Mond 存档。")
    for account in config.get("mond", []):
        attempt(account["group"], "Mond", account.get("name", account["username"]),
                lambda account=account: mond_posts(account))

    if previous and not fresh:
        LOG.warning("本轮没有来源返回帖子，保留整个上次快照（%s 条）", len(previous))
        return previous

    unique = {post["url"]: dict(post) for post in previous if source_key(post) in refreshed}
    protected = {url: post for url, post in unique.items() if not refreshed[source_key(post)]}
    # A current copy refreshes the comment count. A topic found by multiple keywords uses the first configured match.
    unique.update((post["url"], post) for post in reversed(fresh))
    # Reserve the existing slots of unavailable sources before applying the group cap.
    output = list(protected.values())
    counts = Counter(post["group"] for post in output)
    order = lambda row: (row["published_at"], row["id"])
    for post in sorted(unique.values(), key=order, reverse=True):
        group = post["group"]
        if post["url"] not in protected and counts[group] < GROUP_LIMIT:
            output.append(post)
            counts[group] += 1
    output.sort(key=order, reverse=True)
    if enable_non_mond:
        enrich_girls((post for post in output if post["url"] not in protected), previous, fetcher)
    return output


def main():
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    with archive_lock(FEED):
        previous = read_json(FEED, [])
        output = collect(read_json(SOURCES, {}), previous, Fetcher())
        if (output and output != previous) or not FEED.exists():
            save_json(FEED, output)
    counts = Counter(post["group"] for post in output)
    LOG.info("合并后 %s 条（%s）", len(output), " / ".join(f"{group} {counts[group]}" for group in GROUPS))


if __name__ == "__main__":
    main()
