"""Verify the shipped single-file site and a clean rebuild, without writing the archive."""

import hashlib
import json
import re
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import build_site as site


def snapshot():
    return {path.relative_to(site.DATA): hashlib.sha256(path.read_bytes()).digest()
            for path in site.DATA.rglob("*") if path.is_file()}


class SiteBuildTests(unittest.TestCase):
    def test_build_keeps_archive_and_inlines_all_assets(self):
        before = snapshot()
        real_write = site.atomic_write
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp)

            def write_docs_only(path, content):
                self.assertTrue(path.is_relative_to(output), f"unexpected write to {path}")
                real_write(path, content)

            with patch.object(site, "OUTPUT", output), patch.object(site, "atomic_write", write_docs_only):
                site.build(update_digest=False)
            self.assertEqual(before, snapshot())
            sources = site.read_json(site.SOURCES, {})
            archive, _ = site.load_mond(sources["mond"])
            expected = [(p["id"], p["question"], p["answer"]) for p in archive]
            # Allow the scheduled crawler to append posts after the v3.1 baseline.
            self.assertGreaterEqual(len(expected), 659)
            script = "\n".join((site.SOURCE / name).read_text(encoding="utf8")
                               for name in ("learning.js", "practice.js", "app.js", "sync.js"))
            css = (site.SOURCE / "styles.css").read_text(encoding="utf8")
            for directory in (output, site.OUTPUT):
                with self.subTest(directory=directory):
                    html = (directory / "index.html").read_text(encoding="utf8")
                    self.assertNotRegex(html, r'<!-- SITE_|<script[^>]+src=|<link[^>]+stylesheet')
                    self.assertIn(f"<style>{css}</style>", html)
                    inline, = re.findall(r"<script>(.*?)</script>", html, re.S)
                    self.assertEqual(inline, script)
                    subprocess.run(["node", "--check"], input=inline.encode("utf8"), check=True)
                    payload = json.loads(re.search(
                        r'<script id="site-data" type="application/json">(.*?)</script>', html, re.S)[1])
                    self.assertEqual([(p["id"], p["question"], p["answer"]) for p in payload["posts"]], expected)
                    self.assertFalse(payload["enable_non_mond_feeds"])
                    self.assertEqual({p["source_type"] for p in payload["feed"]}, {"Mond"})
                    self.assertLessEqual({p["url"] for p in payload["feed"]}, {p["url"] for p in archive})
                    self.assertEqual(payload["word_variants"], site.WORD_VARIANTS)
                    post_ids = {p["id"] for p in payload["posts"]}
                    linked_feed = [p for p in payload["feed"] if "post_id" in p]
                    self.assertTrue(linked_feed)
                    for item in linked_feed:
                        self.assertIn(item["post_id"], post_ids)
                        for redundant in ("title", "snippet", "highlights", "tags", "has_member"):
                            self.assertNotIn(redundant, item)
                    self.assertFalse((directory / "app.js").exists())
                    self.assertFalse((directory / "styles.css").exists())

    def test_collect_vocabulary_preserves_static_subtitle_examples_and_deduplicates(self):
        vocab = [
            {
                "word": "ぶっちゃけ",
                "reading": "ぶっちゃけ",
                "meaning": "说白了",
                "category": "口语表达",
                "examples": [
                    {
                        "text": "ぶっちゃけ今日は楽しかった！",
                        "collection": "🎬 字幕摘录 · live_mc (04:12)",
                        "url": "",
                        "note": "句首引出真心话",
                        "cloze": "ぶっちゃけ",
                    },
                ],
                "note": "口语缩约 / 说话人：冨田菜々風",
            },
            {
                "word": "積む",
                "reading": "つむ",
                "meaning": "多买",
                "category": "饭圈黑话",
                "examples": [
                    {"text": "今回は積むしかない！", "collection": "🎬 字幕摘录 · sr (01:02)", "url": ""},
                ],
            },
        ]
        posts = [
            {"id": "p1", "url": "https://mond.how/q/1", "question": "今回は積むしかない！", "answer": "さらに積む予定。"},
        ]
        site.collect_vocabulary(posts, [], vocab)
        self.assertEqual(vocab[0]["examples"], [
            {
                "text": "ぶっちゃけ今日は楽しかった！",
                "url": "",
                "collection": "🎬 字幕摘录 · live_mc (04:12)",
                "stored": True,
                "note": "句首引出真心话",
                "cloze": "ぶっちゃけ",
            }
        ])
        self.assertEqual(vocab[0]["note"], "口语缩约 / 说话人：冨田菜々風")
        # Duplicate text from Mond is skipped, distinct shorter/other Mond sentence is appended after subtitle clip.
        self.assertEqual([e["text"] for e in vocab[1]["examples"]], ["今回は積むしかない！", "さらに積む予定。"])
        self.assertEqual(vocab[1]["examples"][0]["collection"], "🎬 字幕摘录 · sr (01:02)")
        self.assertTrue(vocab[1]["examples"][0].get("stored"))
        self.assertEqual(vocab[1]["examples"][1]["collection"], "Mond")
        self.assertNotIn("stored", vocab[1]["examples"][1])
        self.assertEqual(vocab[0]["freq"], 0)
        self.assertEqual(vocab[1]["freq"], 1)

    def test_collect_vocabulary_counts_ellipsis_posts_in_freq(self):
        vocab = [{"word": "前世", "reading": "ぜんせ", "meaning": "前履历", "category": "饭圈黑话"}]
        posts = [
            {"id": "p1", "url": "https://mond.how/q/1", "question": "前世が気になる…", "answer": ""},
            {"id": "p2", "url": "https://mond.how/q/2", "question": "前世の話はよく出る。", "answer": ""},
        ]
        site.collect_vocabulary(posts, [], vocab)
        self.assertEqual(vocab[0]["freq"], 2)
        self.assertEqual([ex["text"] for ex in vocab[0]["examples"]], ["前世の話はよく出る。"])
