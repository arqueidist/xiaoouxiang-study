"""Archive the public Q&A feeds configured in data/sources.json."""

from __future__ import annotations

import argparse
import json
import os
import random
import re
import sys
import tempfile
import time
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from sashihara_filter import match_sashihara


ORIGIN = "https://mond.how"
GRAPHQL = "https://mond-hasura-7b6dhlwlea-an.a.run.app/v1/graphql"
COMMENT_DETAIL = "https://api.mond.how/v1/comment-detail"
DATA = Path(__file__).resolve().parent / "data"
SOURCES = DATA / "sources.json"
PAGE_SIZE = 25
EXISTING_LIMIT = 5
SEEN_LIMIT = 200
POST_FILTERS = {"sashihara": match_sashihara}
TOPIC_PATH = re.compile(r"/(?:(?:[a-z]{2})/)?topics/([a-z0-9]+)/([a-z0-9]+)(?:/.*)?", re.I)
DETAIL_LINK = 'a[href*="/topics/"]:not([href$="/follow-up"])'
MORE_TEXT = re.compile(r"^(もっと見る|続きを読む|すべて表示|Read more|Show more|See more)$", re.I)
MORE_POSTS = re.compile(r"^(さらに読み込む|次へ|Load more|Next)$", re.I)
SIGN_IN_GATE = re.compile(r"ログインして問答の続きを見に行こう|(?:sign|log) in to (?:see|read|view)", re.I)
AUTHOR_QUERY = """
query GetUsersByUsername($username: String!) {
  user(where: {profile: {username_normalized: {_eq: $username}}}) { id }
}
"""
FEED_QUERY = """
query GetUserItemFeedByAuthor($authorId: String!, $limit: Int!, $after: user_item_feed_bool_exp!) {
  user_item_feed(
    where: {_and: [{author_id: {_eq: $authorId}, comment_id: {_is_null: false}}, $after]}
    order_by: [{published_at: desc}, {id: desc}]
    limit: $limit
  ) {
    id
    published_at
    comment_id
    comment {
      id
      status
      published_at
      content_html
      content_length
      has_payment_content
      topic { id content content_html }
    }
  }
}
"""


class SourceError(RuntimeError):
    pass


@dataclass(frozen=True)
class AccountPaths:
    archive: Path
    checkpoint: Path
    update: Path
    all_posts: Path
    new_posts: Path


def account_paths(username):
    if not re.fullmatch(r"[A-Za-z0-9_]+", username):
        raise ValueError(f"无效 Mond 用户名：{username}")
    username = username.lower()
    stem = f"mond_{username}"
    prefix = "" if username == "tomoko_equall" else f"{stem}_"
    return AccountPaths(DATA / f"{stem}.json", DATA / f".{stem}.checkpoint.json", DATA / f"{prefix}update.json",
                        DATA / f"{prefix}all_posts.md", DATA / f"{prefix}new_posts.md")


class BodyText(HTMLParser):
    blocks = {"p", "div", "li", "blockquote", "pre", "h1", "h2", "h3", "h4", "h5", "h6"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag == "br":
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in self.blocks:
            self.parts.append(None)

    def handle_data(self, data):
        self.parts.append(data)


def plain_text(html):
    reader = BodyText()
    reader.feed(html or "")
    reader.close()
    paragraphs = "".join("\0" if part is None else part for part in reader.parts)
    return re.sub(r"\0+", "\n\n", paragraphs.strip("\0"))


def topic_parts(url):
    parts = urlsplit(url or "")
    if parts.netloc and parts.hostname != "mond.how":
        return None
    return TOPIC_PATH.fullmatch(parts.path)


def normalize(post):
    result = {key: str(post.get(key) or "") for key in ("id", "url", "question", "answer", "created_at")}
    matched = post.get("matched_keywords")
    if isinstance(matched, list) and matched and all(isinstance(term, str) for term in matched):
        result["matched_keywords"] = matched
    parts = topic_parts(result["url"])
    if parts:
        topic_id, comment_id = parts.groups()
        result.update(id=comment_id, url=f"{ORIGIN}/topics/{topic_id}/{comment_id}")
    if not result["id"] and not result["url"]:
        raise ValueError("存档中存在缺少 ID 和 URL 的帖子。")
    return result


def sort_date(post):
    try:
        date = datetime.fromisoformat(post["created_at"])
    except ValueError:
        return datetime.min.replace(tzinfo=timezone.utc)
    return date if date.tzinfo else date.replace(tzinfo=timezone.utc)


class Archive:
    def __init__(self, posts):
        self.posts = {}
        self.by_url = {}
        for post in posts:
            self.add(post)

    def add(self, post):
        post = normalize(post)
        key = post["id"] or post["url"]
        previous_key = self.by_url.get(post["url"], key)
        previous = self.posts.pop(previous_key, {}) if previous_key != key else self.posts.get(key, {})
        if previous.get("url"):
            self.by_url.pop(previous["url"], None)
        merged = {field: value or previous.get(field, "") for field, value in post.items()}
        if previous.get("matched_keywords") and "matched_keywords" not in merged:
            merged["matched_keywords"] = previous["matched_keywords"]
        self.posts[key] = merged
        if merged["url"]:
            self.by_url[merged["url"]] = key
        return key

    def ordered(self):
        return sorted(self.posts.values(), key=sort_date, reverse=True)


def read_json(path, default):
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return default


def atomic_write(path, content):
    file = tempfile.NamedTemporaryFile("w", encoding="utf-8", newline="\n", dir=path.parent, delete=False)
    temp = Path(file.name)
    try:
        with file:
            file.write(content)
            file.flush()
            os.fsync(file.fileno())
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def save_json(path, value):
    atomic_write(path, json.dumps(value, ensure_ascii=False, indent=2) + "\n")


@contextmanager
def archive_lock(archive):
    # The OS releases this lock even when the crawler is interrupted.
    import hashlib

    key = hashlib.sha256(os.path.normcase(str(archive)).encode()).hexdigest()
    lock = Path(tempfile.gettempdir()) / f"mond-{key}.lock"
    with lock.open("a+b") as file:
        file.seek(0)
        try:
            if os.name == "nt":
                import msvcrt

                msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise RuntimeError("另一个爬虫进程正在使用此存档。") from error
        yield


class Run:
    def __init__(self, full, paths, recent=None, post_filter=None):
        self.paths = paths
        self.recent = recent
        self.post_filter = post_filter
        self.archive = Archive(read_json(paths.archive, []))
        self.seen_ids = read_json(paths.update, {}).get("seen_ids", [])[:SEEN_LIMIT] if post_filter else []
        self.state = read_json(paths.checkpoint, None)
        if self.state:
            self.replay()
            if recent != self.state.get("recent"):
                self.state.update(full=full, recent=recent, scanned=0, cursor=None, streak=0)
            if full and not self.state["full"]:
                self.state.update(full=True, cursor=None, streak=0, scanned=0)
        else:
            self.state = {"full": full, "cursor": None, "streak": 0, "new": [], "pending": [], "recent": recent, "scanned": 0}
        self.new = set(self.state["new"])
        self.existing = (self.archive.posts.keys() - self.new) | set(self.seen_ids)

    def replay(self):
        for post in self.state["pending"]:
            self.archive.add(post)
        if self.state["pending"]:
            save_json(self.paths.archive, self.archive.ordered())

    def save_batch(self, posts, cursor):
        if self.stopped():
            return 0
        accepted = []
        new_keys = set()
        streak = self.state["streak"]
        scanned = self.state.get("scanned", 0)
        scanned_ids = []
        for post in posts:
            key = post["id"] or post["url"]
            is_existing = key in self.existing
            streak = streak + 1 if is_existing else 0
            scanned_ids.append(key)
            matched = self.post_filter(post) if self.post_filter else None
            if self.post_filter is None or matched:
                accepted.append({**post, "matched_keywords": matched} if matched else post)
                if key not in self.archive.posts:
                    new_keys.add(key)
            if self.recent is not None:
                if scanned + len(scanned_ids) >= self.recent:
                    break
            elif not self.state["full"] and streak >= EXISTING_LIMIT:
                break
        if self.post_filter:
            seen = self.state.get("seen_ids", [])
            # A restarted scan runs from the top again, ahead of the earlier scan's tail.
            self.state["seen_ids"] = list(dict.fromkeys(seen[:scanned] + scanned_ids + seen[scanned:]))[:SEEN_LIMIT]
        # Record the batch before publishing the archive so either file can be recovered.
        self.state.update(cursor=cursor, streak=streak, new=sorted(self.new | new_keys), pending=accepted,
                          scanned=scanned + len(scanned_ids))
        save_json(self.paths.checkpoint, self.state)
        self.new.update(new_keys)
        self.replay()
        return len(scanned_ids)

    def stopped(self):
        return (self.state.get("scanned", 0) >= self.recent if self.recent is not None
                else not self.state["full"] and self.state["streak"] >= EXISTING_LIMIT)

    def export(self, complete):
        posts = self.archive.ordered()
        if not self.paths.archive.exists():
            save_json(self.paths.archive, posts)
        new = [post for post in posts if (post["id"] or post["url"]) in self.new]
        write_markdown(self.paths.all_posts, "全部问答", posts, "暂无问答。")
        write_markdown(self.paths.new_posts, "本次新增问答", new, "无更新。" if complete else "本次尚未抓到新增问答。")
        if complete:
            update = read_json(self.paths.update, {"latest_batch_at": None, "latest_batch_ids": []})
            now = datetime.now(timezone.utc).isoformat(timespec="seconds")
            update.update(updated_at=now, new_count=len(new))
            if new:
                update.update(latest_batch_at=now, latest_batch_ids=[post["id"] or post["url"] for post in new])
            if self.post_filter:
                update["seen_ids"] = list(dict.fromkeys(self.state.get("seen_ids", []) + self.seen_ids))[:SEEN_LIMIT]
            save_json(self.paths.update, update)
        return len(posts), len(new)


def write_markdown(path, title, posts, empty):
    sections = [f"# {title}"]
    for index, post in enumerate(posts, 1):
        date = post["created_at"][:10] or "日期不详"
        sections.append(
            f"---\n\n### #{index} | {date} | <{post['url']}>\n\n"
            f"**Q:** {post['question']}\n\n**A:** {post['answer']}"
        )
    if not posts:
        sections.append(empty)
    atomic_write(path, "\n\n".join(sections) + "\n")


class Requests:
    def __init__(self, username):
        self.username = username
        self.profile = f"{ORIGIN}/{username}"
        self.last = None

    def pause(self):
        if self.last is not None:
            time.sleep(max(0, random.uniform(1.5, 2.5) - (time.monotonic() - self.last)))
        self.last = time.monotonic()

    def retry(self, name, action, errors):
        for attempt in range(4):
            self.pause()
            try:
                return action()
            except errors as error:
                if attempt == 3 or isinstance(error, HTTPError) and error.code in {401, 403, 404}:
                    raise SourceError(f"{name}失败：{error}") from error
                print(f"{name}失败，重试 {attempt + 1}/3：{error}", file=sys.stderr, flush=True)
                if isinstance(error, HTTPError) and error.headers.get("Retry-After", "").isdigit():
                    time.sleep(int(error.headers["Retry-After"]))

    def get(self, url, payload=None, parse=lambda text: text):
        def fetch():
            headers = {"Accept": "application/json, text/html", "Referer": self.profile}
            body = None
            if payload is not None:
                headers.update({"Content-Type": "application/json", "Origin": ORIGIN})
                body = json.dumps(payload).encode()
            with urlopen(Request(url, data=body, headers=headers), timeout=20) as response:
                return parse(response.read().decode("utf-8"))

        return self.retry(url, fetch, (OSError, ValueError, SourceError))

    def graphql(self, name, query, variables):
        def parse(text):
            response = json.loads(text)
            if not isinstance(response, dict):
                raise SourceError("GraphQL 响应缺少 JSON 对象。")
            if response.get("errors") or not isinstance(response.get("data"), dict):
                raise SourceError(f"GraphQL 响应异常：{response.get('errors') or '缺少 data'}")
            return response["data"]

        return self.get(GRAPHQL, {"operationName": name, "query": query, "variables": variables}, parse)


class NextData(HTMLParser):
    def __init__(self):
        super().__init__()
        self.inside = False
        self.script = None

    def handle_starttag(self, tag, attrs):
        if tag == "script" and dict(attrs).get("id") == "__NEXT_DATA__":
            self.inside = True

    def handle_data(self, data):
        if self.inside:
            self.script = data

    def handle_endtag(self, tag):
        if tag == "script":
            self.inside = False


def page_props(html):
    parser = NextData()
    parser.feed(html)
    try:
        return json.loads(parser.script or "{}")["props"]["pageProps"]
    except (KeyError, TypeError, ValueError) as error:
        raise SourceError("页面缺少可读的 __NEXT_DATA__。") from error


def make_post(comment, published_at=""):
    topic = comment.get("topic") or {}
    if not comment.get("id") or not topic.get("id"):
        raise SourceError("问答缺少详情页 ID。")
    return {
        "id": comment["id"],
        "url": f"{ORIGIN}/topics/{topic['id']}/{comment['id']}",
        "question": plain_text(topic.get("content_html")) or topic.get("content") or "",
        "answer": plain_text(comment.get("content_html")),
        "created_at": published_at or comment.get("published_at") or comment.get("created_at") or "",
    }


def detail_comment(props):
    public = (props.get("publicData") or {}).get("data") or {}
    result = props.get("queryResult") or {}
    return public.get("comment") or public.get("comment_by_pk") or result.get("comment_by_pk")


def needs_detail(post, comment):
    expected = comment.get("content_length") or 0
    return (
        not post["question"] or
        (not comment.get("has_payment_content") and len(post["answer"]) < expected
         and (not post["answer"] or post["answer"].rstrip().endswith(("…", "...", "⋯"))))
    )


def api_posts(rows, requests, run, graphql_only=False):
    for row in rows:
        comment = row["comment"]
        if not comment or comment["status"] != "active":
            continue
        post = make_post(comment, row["published_at"])
        if graphql_only:
            if needs_detail(post, comment):
                previous = run.archive.posts.get(post["id"], {})
                for field in ("question", "answer"):
                    if len(previous.get(field, "")) > len(post[field]):
                        post[field] = previous[field]
                if needs_detail(post, comment):
                    print(f"GraphQL 仅提供部分正文：{post['url']}", file=sys.stderr, flush=True)
        elif needs_detail(post, comment):
            try:
                url = f"{COMMENT_DETAIL}/{post['id']}?translation_language_code=ja"
                detail = requests.get(url, parse=json.loads).get("comment")
            except SourceError:
                detail = None
            if detail:
                post = make_post(detail, row["published_at"])
            if not detail or needs_detail(post, detail):
                try:
                    detail = detail_comment(requests.get(post["url"], parse=page_props))
                except SourceError:
                    detail = None
                if detail:
                    post = make_post(detail, row["published_at"])
                if not detail or needs_detail(post, detail):
                    with browser_context() as (context, browser_error):
                        page = context.new_page()
                        post = browser_detail(page, post["url"], requests, browser_error)
                    post["created_at"] = row["published_at"]
        yield post


def from_api(run, requests, graphql_only=False):
    if run.stopped():
        return "已达到扫描上限" if run.recent is not None else "连续 5 条已存在，增量抓取结束"
    users = requests.graphql("GetUsersByUsername", AUTHOR_QUERY, {"username": requests.username.lower()}).get("user")
    if not users or len(users) != 1 or not users[0].get("id"):
        raise SourceError("GraphQL 未返回唯一的作者 ID。")
    author = users[0]["id"]
    while not run.stopped():
        cursor = run.state["cursor"]
        after = {}
        if cursor:
            stamp, feed_id = cursor
            after = {"_or": [
                {"published_at": {"_lt": stamp}},
                {"published_at": {"_eq": stamp}, "id": {"_lt": feed_id}},
            ]}
        variables = {"authorId": author, "limit": PAGE_SIZE, "after": after}
        rows = requests.graphql("GetUserItemFeedByAuthor", FEED_QUERY, variables).get("user_item_feed")
        if not isinstance(rows, list):
            raise SourceError("GraphQL 响应缺少帖子列表。")
        if not rows:
            return "GraphQL 已读到最后一页"
        if run.recent is not None:
            rows = rows[:run.recent - run.state.get("scanned", 0)]
        last = rows[-1]
        next_cursor = [last["published_at"], last["id"]]
        if cursor == next_cursor or not all(next_cursor):
            raise SourceError("GraphQL 未提供有效的下一页游标。")
        saved = run.save_batch(api_posts(rows, requests, run, graphql_only), next_cursor)
        print(f"GraphQL 批次已扫描 {saved} 条，存档共 {len(run.archive.posts)} 条", flush=True)
    return "已达到扫描上限" if run.recent is not None else "连续 5 条已存在，增量抓取结束"


@contextmanager
def browser_context():
    try:
        from playwright.sync_api import Error as PlaywrightError, sync_playwright
    except ImportError as error:
        raise SourceError("浏览器兜底需要安装 Playwright（python -m pip install playwright）。") from error

    with sync_playwright() as browser_api:
        try:
            browser = browser_api.chromium.launch(channel="chrome")
        except PlaywrightError:
            browser = browser_api.chromium.launch()
        with browser:
            yield browser.new_context(locale="ja-JP"), PlaywrightError


def browser_navigate(page, url, selector, requests, browser_error):
    def visit():
        response = page.goto(url, wait_until="domcontentloaded", timeout=25000)
        if response and not response.ok:
            raise SourceError(f"HTTP {response.status}")
        page.locator(selector).first.wait_for(state="attached", timeout=18000)

    requests.retry(url, visit, (browser_error, SourceError))


def browser_expand(page, requests, browser_error):
    buttons = page.get_by_role("button", name=MORE_TEXT)
    for index in reversed(range(buttons.count())):
        button = buttons.nth(index)
        if button.is_visible():
            requests.retry("展开正文", lambda: button.click(timeout=3000), (browser_error,))


def browser_detail(page, url, requests, browser_error):
    browser_navigate(page, url, "#__NEXT_DATA__", requests, browser_error)
    comment = detail_comment(page_props(page.content()))
    post = make_post(comment) if comment else normalize({"url": page.url})
    if comment and not needs_detail(post, comment):
        return post
    browser_expand(page, requests, browser_error)
    for field, selector in (("question", ".tg-list-title.prose"), ("answer", ".w-full.prose")):
        locator = page.locator(selector).first
        if locator.count():
            post[field] = locator.inner_text()
    if not comment and not post["question"] and not post["answer"]:
        raise SourceError(f"详情页缺少可读正文：{page.url}")
    return post


def from_browser(run, requests):
    with browser_context() as (context, browser_error):
        listing = context.new_page()
        detail = context.new_page()
        browser_navigate(listing, requests.profile, DETAIL_LINK, requests, browser_error)
        seen = set()
        stalls = 0
        run.state.update(cursor=None, streak=0, scanned=0)
        while True:
            browser_expand(listing, requests, browser_error)
            urls = listing.locator(DETAIL_LINK).evaluate_all("links => links.map(link => link.href)")
            batch = {}
            for url in urls:
                parts = topic_parts(url)
                if parts and parts[2] not in seen:
                    batch.setdefault(parts[2], url)
            if batch:
                scanned = run.save_batch((browser_detail(detail, url, requests, browser_error) for url in batch.values()), None)
                seen.update(batch)
                stalls = 0
                print(f"Playwright 批次已扫描 {scanned} 条，存档共 {len(run.archive.posts)} 条", flush=True)
            else:
                stalls += 1
            if run.stopped():
                return "已达到扫描上限" if run.recent is not None else "连续 5 条已存在，增量抓取结束"
            if listing.get_by_text(SIGN_IN_GATE).first.is_visible():
                raise SourceError("浏览器列表提示登录后继续，当前只保存了可见问答。")
            if stalls == 3:
                return "Playwright 列表滚动后未再出现新帖子"

            def load_more():
                more = listing.get_by_role("button", name=MORE_POSTS).first
                if more.is_visible() and more.is_enabled():
                    more.click(timeout=5000)
                else:
                    listing.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)")

            requests.retry("加载下一批问答", load_more, (browser_error,))
            listing.wait_for_timeout(2000)


def crawl_account(account, args):
    username = account["username"]
    paths = account_paths(username)
    filter_name = account.get("filter")
    post_filter = POST_FILTERS[filter_name] if filter_name else None
    with archive_lock(paths.archive):
        run = Run(args.full, paths, args.recent, post_filter)
        requests = Requests(username)
        complete = False
        try:
            try:
                result = from_api(run, requests, args.graphql_only)
            except (SourceError, ValueError) as error:
                if args.graphql_only:
                    raise
                print(f"API 路径暂不可用，改用 Playwright：{error}", file=sys.stderr, flush=True)
                result = from_browser(run, requests)
            complete = True
        finally:
            total, new = run.export(complete)
            print(f"{username}：存档 {total} 条，本次新增 {new} 条。", flush=True)
        paths.checkpoint.unlink(missing_ok=True)
        print(result, flush=True)


def positive_integer(value):
    try:
        number = int(value)
        if number > 0:
            return number
    except ValueError:
        pass
    raise argparse.ArgumentTypeError("必须是正整数")


def main():
    parser = argparse.ArgumentParser(description="抓取 data/sources.json 中的 Mond 公开问答。")
    scope = parser.add_mutually_exclusive_group()
    scope.add_argument("--full", action="store_true", help="抓到列表末尾，忽略连续 5 条已存在的停止条件")
    scope.add_argument("--recent", type=positive_integer, help="扫描最近 N 条问答")
    parser.add_argument("--account", help="仅抓取指定的 Mond 账号，用户名不区分大小写")
    parser.add_argument("--graphql-only", action="store_true", help="只请求 GraphQL，保存公开可见的正文，不使用浏览器或详情页")
    args = parser.parse_args()
    accounts = {}
    for account in read_json(SOURCES, {})["mond"]:
        accounts.setdefault(account["username"].lower(), account)
    if args.account is not None:
        selected = accounts.get(args.account.lower())
        if selected is None:
            parser.error(f"未配置 Mond 账号：{args.account}")
        accounts = {args.account.lower(): selected}
    failed = 0
    for account in accounts.values():
        try:
            crawl_account(account, args)
        except KeyboardInterrupt:
            print("抓取已中断，保留进度供下次续传。", file=sys.stderr)
            return 130
        except Exception as error:
            failed += 1
            print(f"{account['username']}：抓取未完成，跳过（{error}）", file=sys.stderr, flush=True)
    return int(bool(accounts) and failed == len(accounts))


if __name__ == "__main__":
    raise SystemExit(main())
