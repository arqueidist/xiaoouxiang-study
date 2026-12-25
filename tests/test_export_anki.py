"""Run from the project root with python -B -m unittest discover -s tests."""

import csv
import hashlib
import io
import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
import zipfile
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

import export_anki as exporter


URL = "https://mond.how/topics/test/1"
NOTE = {"source": "curated", "study_worthy": True, "zh_summary": "译文", "gossip_point": "舞台反差"}
WORD = {"word": "積む", "reading": "つむ", "meaning": "多买", "category": "饭圈黑话"}


class AnkiExportTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.data = self.root / "data"
        self.data.mkdir()
        self.save("vocab", [WORD, {"word": "やばい", "meaning": "厉害", "category": "SNS高频词"}])
        self.save("ai_notes", {
            URL + "/?utm_source=x#reply": NOTE,
            URL: dict(NOTE, source="api", zh_summary="机器译文"),
            URL + "2": dict(NOTE, study_worthy=False),
            URL + "3": dict(NOTE, source="api"),
        })
        self.save("mond_test", [
            {"url": URL + "3", "question": "やばい！", "answer": "積む？"},
            {"url": URL + "2", "question": "積む。"},
            {"url": URL, "question": "昨日は積んだ！", "answer": "積む。"},
            {"url": URL + "#reply", "question": "積む。"},
        ])
        self.save("mond_test_update", {"ignored": True})
        self.save("gossip_feed", [
            {"url": URL, "source_type": "Mond", "group": "指原系", "title": "積む", "snippet": "略"},
            {"url": URL + "4", "source_type": "RSS", "group": "指原系", "title": "積む"},
        ])

    def save(self, name, value):
        (self.data / (name + ".json")).write_text(json.dumps(value, ensure_ascii=False), encoding="utf8")

    def cli(self, *args):
        with (patch.object(exporter, "ROOT", self.root), patch.object(exporter, "DATA", self.data),
              redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO())):
            exporter.main([str(arg) for arg in args])

    def test_tsv_headers_quoting_and_default_output(self):
        meaning = '译文\t"a"\n下一行'
        self.save("vocab", [dict(WORD, meaning=meaning)])
        self.cli("--format", "tsv")
        output = self.root / "output/mond-study.tsv"
        with output.open(encoding="utf8", newline="") as stream:
            self.assertEqual([next(stream).strip() for _ in range(3)],
                             ["#separator:Tab", "#html:false", "#tags column:7"])
            self.assertEqual(next(stream).strip(), "#columns:" + "\t".join((*exporter.FIELDS, "Anki 标签")))
            row, = csv.reader(stream, delimiter="\t")
        self.assertEqual(row[:4], ["積む", "つむ", "饭圈黑话", meaning])
        self.assertEqual(row[5:], ["译文\n舞台反差\n" + URL, "Mond 饭圈黑话 精修"])
        self.cli("--no-header", "--output", output)
        with output.open(encoding="utf8", newline="") as stream:
            self.assertEqual(list(csv.reader(stream, delimiter="\t")), [row])

    def test_selection_priority_and_post_identity(self):
        cards = exporter.collect_cards(self.data, curated_only=True, include_posts=True)
        word, post = cards
        self.assertEqual(word[3], 4)  # Two matches in the full Q&A, plus one in each other post.
        self.assertEqual(word[1][5], "译文\n舞台反差\n" + URL)
        self.assertEqual(post[0], "post/" + URL)
        self.assertEqual(post[1][:5], ("昨日は積んだ！", "", "原帖精读", "译文", "昨日は積んだ！\n積む。"))
        filtered = exporter.collect_cards(self.data, ["SNS高频词"], include_posts=True)
        self.assertEqual([x[0] for x in filtered], ["word/やばい"])
        self.assertNotIn("精修", filtered[0][2])
        self.cli("--category", "饭圈黑话", "--category", "原帖精读", "--curated-only",
                 "--include-posts", "--no-header")
        with (self.root / "output/mond-study.tsv").open(encoding="utf8", newline="") as stream:
            self.assertEqual([r[2] for r in csv.reader(stream, delimiter="\t")], ["饭圈黑话", "原帖精读"])

    def test_missing_fields_and_duplicate_terms(self):
        self.save("vocab", [None, {}, {"word": " "}, {"word": "空", "meaning": None},
                            dict(WORD, reading=None), dict(WORD, word=" 積む ", meaning="修订", source="curated"),
                            {"word": "未出", "meaning": "备用", "examples": None}])
        self.save("mond_test", [None, {}, {"url": URL, "question": None, "answer": "  "}])
        self.save("ai_notes", {URL: None, "": NOTE})
        self.save("gossip_feed", [])
        cards = exporter.collect_cards(self.data, include_posts=True)
        self.assertEqual(len(cards), 2)
        self.assertEqual(cards[0][1], ("未出", "", "未分类", "备用", "", ""))
        self.assertEqual(cards[1][1], ("積む", "つむ", "饭圈黑话", "修订", "", ""))
        self.assertEqual(exporter.collect_cards(self.data, curated_only=True), [cards[1]])

    def test_feed_fallback_and_strict_boolean(self):
        self.save("ai_notes", {URL: dict(NOTE, study_worthy="true"), URL+"4": NOTE})
        self.save("gossip_feed", [{"group": "指原系", "source_type": "Mond", "url": URL+"4",
                                   "title": "舞台は？", "snippet": "やばい！"}])
        post, = exporter.collect_cards(self.data, [exporter.READING], include_posts=True)
        self.assertEqual(post[1][4], "舞台は？\nやばい！")

    def test_markdown_frequency_and_escaping(self):
        self.save("vocab", [WORD, dict(WORD, word="DD", meaning="a|b<test>\nz"),
                            dict(WORD, word="個握 / 全握"), dict(WORD, word="番", category="SNS高频词")])
        self.save("mond_extra", [{"url": URL+"5", "question": "DD dd ADD 個握 全握 全握"}])
        path = self.root / "nested/dict.md"
        self.cli("--include-posts", "--dict-md", path)
        md = path.read_text(encoding="utf8")
        self.assertIn("# 高频饭圈黑话与 SNS 口语速查词典", md)
        self.assertIn("## SNS高频词", md)
        self.assertNotIn("原帖精读", md)
        self.assertLess(md.index("| 積む |"), md.index("| 個握 / 全握 |"))
        self.assertLess(md.index("| 個握 / 全握 |"), md.index("| DD |"))
        self.assertIn("a\\|b&lt;test&gt;<br>z | 2 |", md)

    def database(self, path):
        with zipfile.ZipFile(path) as package:
            self.assertIsNone(package.testzip())
            self.assertCountEqual(package.namelist(), ["collection.anki2", "media"])
            self.assertEqual(json.loads(package.read("media")), {})
            db = sqlite3.connect(":memory:")
            self.addCleanup(db.close)
            db.deserialize(package.read("collection.anki2"))
        self.assertEqual(db.execute("PRAGMA integrity_check").fetchone(), ("ok",))
        return db

    def test_apkg_schema_models_and_relations(self):
        self.cli("--format", "apkg", "--include-posts")
        db = self.database(self.root / "output/mond-study.apkg")
        tables = db.execute("SELECT name FROM sqlite_master WHERE type='table'")
        self.assertEqual({r[0] for r in tables}, {"col", "notes", "cards", "graves", "revlog"})
        self.assertEqual(len(db.execute("SELECT name FROM sqlite_master WHERE type='index'").fetchall()), 7)
        ver, models, decks, options = db.execute("SELECT ver,models,decks,dconf FROM col").fetchone()
        self.assertEqual(ver, 11)
        model = json.loads(models)[str(exporter.MODEL_ID)]
        self.assertEqual(tuple(f["name"] for f in model["flds"]), exporter.FIELDS)
        self.assertIn("{{日语表达}}", model["tmpls"][0]["qfmt"])
        self.assertIn("{{中文释义}}", model["tmpls"][0]["afmt"])
        self.assertIn(str(json.loads(decks)[str(exporter.DECK_ID)]["conf"]), json.loads(options))
        rows = db.execute("SELECT guid,mid,did,sfld,csum,flds FROM notes JOIN cards ON notes.id=cards.nid").fetchall()
        self.assertEqual(len(rows), 3)
        self.assertEqual(len({r[0] for r in rows}), 3)
        for guid, mid, did, front, checksum, fields in rows:
            self.assertEqual((mid, did), (exporter.MODEL_ID, exporter.DECK_ID))
            self.assertEqual(len(fields.split("\x1f")), 6)
            self.assertEqual(checksum, int(hashlib.sha1(front.encode()).hexdigest()[:8], 16))

    def test_guid_stability_across_edits_and_filtering(self):
        deck = self.root / "result.apkg"

        def export(*args):
            self.cli("--format", "apkg", "--output", deck, "--include-posts", *args)
            db = self.database(deck)
            return {fields.split("\x1f")[2]: (guid, fields)
                    for guid, fields in db.execute("SELECT guid,flds FROM notes")}

        old = export()
        self.save("vocab", [dict(WORD, meaning="<i> &\n改\x1f")])
        self.save("mond_test", [{"url": URL + "/", "question": "積む？"}])
        new = export("--curated-only")
        self.assertEqual(set(new), {"饭圈黑话", "原帖精读"})
        for key in new:
            self.assertEqual(new[key][0], old[key][0])
            self.assertNotEqual(new[key][1], old[key][1])
        self.assertEqual(new["饭圈黑话"][1].split("\x1f")[3], "&lt;i&gt; &amp;<br>改")
        self.assertEqual(len(new["饭圈黑话"][1].split("\x1f")), 6)

    def test_path_protection_and_failure_cleanup(self):
        deck = self.root / "original.tsv"
        deck.write_bytes(b"original")
        for args in [
            ["--output", self.data / "vocab.json"],
            ["--output", self.root / "a/../docs/index.html"],
            ["--output", deck, "--dict-md", self.data / "words.md"],
            ["--output", deck, "--dict-md", deck],
            ["--output", deck, "--dict-md", deck / "other.md"],
        ]:
            with self.subTest(args=args), self.assertRaises(SystemExit):
                self.cli(*args)
        with patch.object(exporter, "write_dictionary", side_effect=OSError("disk full")):
            with self.assertRaises(SystemExit):
                self.cli("--output", deck, "--dict-md", self.root / "words.md")
        self.assertEqual(deck.read_bytes(), b"original")
        self.assertFalse((self.root / "docs").exists())
        self.assertFalse((self.data / "words.md").exists())
        self.assertFalse(list(self.root.rglob("*.tmp")))

    def test_sha1_utf8_block_boundaries(self):
        for value in ("", "あ"*18 + "a", "x"*56, "a"*64, "日語"*130):
            self.assertEqual(exporter.sha1(value), hashlib.sha1(value.encode()).hexdigest())

    def test_real_data_read_only_cli(self):
        def snapshot():
            files = [*exporter.DATA.glob("*.json"), exporter.ROOT / "docs/index.html"]
            return {p: (p.stat().st_mtime_ns, hashlib.sha256(p.read_bytes()).digest()) for p in files}

        original = snapshot()
        dictionary = self.root / "words.md"
        results = {}
        for fmt in ("tsv", "apkg"):
            path = self.root / ("real." + fmt)
            subprocess.run([sys.executable, "-B", str(exporter.ROOT / "export_anki.py"),
                            "--format", fmt, "--include-posts", "--dict-md", str(dictionary),
                            "--no-header", "--output", str(path)],
                           cwd=self.root, stdout=subprocess.PIPE, check=True)
            results[fmt] = path
        self.assertEqual(snapshot(), original)
        with results["tsv"].open(encoding="utf8", newline="") as stream:
            rows = list(csv.reader(stream, delimiter="\t"))
        self.assertTrue(rows)
        self.assertTrue(all(len(r) == 7 and r[0] and r[3] for r in rows))
        self.assertTrue(any(r[2] == exporter.READING for r in rows))
        db = self.database(results["apkg"])
        self.assertEqual(db.execute("SELECT count(DISTINCT guid) FROM notes").fetchone()[0], len(rows))
        self.assertEqual(db.execute("SELECT count(*) FROM cards").fetchone()[0], len(rows))
        self.assertIn("## 饭圈黑话", dictionary.read_text(encoding="utf8"))

    def test_subtitle_clip_vocab_examples_note_and_tags(self):
        self.save("vocab", [
            WORD,
            {
                "word": "ぶっちゃけ",
                "reading": "ぶっちゃけ",
                "meaning": "说白了、老实说",
                "category": "口语表达",
                "examples": [
                    {"text": "ぶっちゃけめっちゃ緊張した！", "collection": "🎬 字幕摘录 · live_mc (04:12)", "url": ""}
                ],
                "note": "敬语→タメ口切换 / 说话人：冨田菜々風",
            },
        ])
        cards = {key: (fields, labels, freq) for key, fields, labels, freq in exporter.collect_cards(self.data)}
        # Existing Mond card remains 100% identical.
        self.assertEqual(cards["word/積む"][1], "Mond 饭圈黑话 精修")
        # Subtitle clip entry populates example, memo, and 字幕摘录 tag without Mond occurrences.
        sub_fields, sub_tags, sub_freq = cards["word/ぶっちゃけ"]
        self.assertEqual(sub_freq, 0)
        self.assertEqual(sub_fields[2], "口语表达")
        self.assertEqual(sub_fields[4], "ぶっちゃけめっちゃ緊張した！")
        self.assertEqual(sub_fields[5], "敬语→タメ口切换 / 说话人：冨田菜々風\n🎬 字幕摘录 · live_mc (04:12)")
        self.assertEqual(sub_tags, "字幕摘录 口语表达")

        # Also verify category filtering & APKG export work for the new categories.
        self.cli("--format", "apkg", "--category", "口语表达", "--output", self.root / "sub.apkg")
        db = self.database(self.root / "sub.apkg")
        row = db.execute("SELECT tags, flds FROM notes").fetchone()
        self.assertIn("字幕摘录", row[0])
        self.assertIn("口语表达", row[0])
        self.assertIn("ぶっちゃけめっちゃ緊張した！", row[1])

    def test_curated_mond_context_preserved_and_subtitle_url_retained(self):
        sub_url = "https://www.bilibili.com/video/BV1xx411c7mD?t=75"
        self.save("vocab", [
            dict(
                WORD,
                examples=[{
                    "text": "今回も積むしかない！",
                    "collection": "🎬 字幕摘录 · live_mc (01:15)",
                    "url": sub_url,
                }],
                note="字幕补充语气",
            ),
            {
                "word": "やばい",
                "reading": "やばい",
                "meaning": "厉害",
                "category": "SNS高频词",
                "examples": [{
                    "text": "これやばいくらい最高！",
                    "collection": "🎬 字幕摘录 · sr (02:10)",
                    "url": sub_url,
                }],
                "note": "口语强调",
            },
        ])
        # Under --curated-only, non-curated subtitle clip must NOT overwrite curated Mond quote/context.
        curated_cards = {k: (f, t) for k, f, t, _ in exporter.collect_cards(self.data, curated_only=True)}
        self.assertEqual(set(curated_cards), {"word/積む"})
        curated_fields, curated_tags = curated_cards["word/積む"]
        self.assertIn("積む", curated_fields[4])
        self.assertNotEqual(curated_fields[4], "今回も積むしかない！")
        self.assertEqual(curated_fields[5], "译文\n舞台反差\n" + URL)
        self.assertEqual(curated_tags, "Mond 饭圈黑话 精修")

        # Under default export, curated Mond quote/explanation/URL AND subtitle excerpt/note/URL are ALL preserved.
        all_cards = {k: (f, t) for k, f, t, _ in exporter.collect_cards(self.data, curated_only=False)}
        tsumu_fields, tsumu_tags = all_cards["word/積む"]
        self.assertNotEqual(tsumu_fields[4], "今回も積むしかない！")
        for expected in ("译文", "舞台反差", URL, "字幕补充语气", "🎬 字幕摘录 · live_mc (01:15)", "今回も積むしかない！", sub_url):
            self.assertIn(expected, tsumu_fields[5])
        self.assertEqual(tsumu_tags, "Mond 饭圈黑话 字幕摘录 精修")

        # Non-curated Mond match uses subtitle example while retaining subtitle URL AND Mond context/URL.
        yabai_fields, yabai_tags = all_cards["word/やばい"]
        self.assertEqual(yabai_fields[4], "これやばいくらい最高！")
        for expected in ("口语强调", "🎬 字幕摘录 · sr (02:10)", sub_url, URL + "3"):
            self.assertIn(expected, yabai_fields[5])
        self.assertEqual(yabai_tags, "Mond SNS高频词 字幕摘录")


if __name__ == "__main__":
    unittest.main()
