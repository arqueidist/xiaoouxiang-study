"""Unit tests for merge_patch.py on disposable temporary copies only."""

import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

import merge_patch as mp


class MergePatchVocabTests(unittest.TestCase):
    def test_accepts_all_four_categories_and_optional_examples_note(self):
        vocab = []
        entries = [
            {
                "word": "ガチ恋",
                "reading": "がちこい",
                "meaning": "真爱粉",
                "category": "饭圈黑话",
            },
            {
                "word": "バズる",
                "reading": "ばずる",
                "meaning": "爆火",
                "category": "SNS高频词",
            },
            {
                "word": "ぶっちゃけ",
                "reading": "ぶっちゃけ",
                "meaning": "说白了、老实说",
                "category": "口语表达",
                "examples": [
                    {"text": "ぶっちゃけ今日はめっちゃ緊張した！", "collection": "🎬 字幕摘录 · live_mc (04:12)", "url": ""}
                ],
                "note": "口语缩约 / 说话人：冨田菜々風",
            },
            {
                "word": "ちゃうやん",
                "reading": "ちゃうやん",
                "meaning": "不是吧（关西腔反问）",
                "category": "敬语/タメ口切换",
                "examples": [
                    {"text": "それ全然ちゃうやん！", "collection": "🎬 字幕摘录 · sr_2026 (12:05)"}
                ],
                "note": "敬语→タメ口切换",
            },
        ]
        mp.merge_vocab(vocab, entries, "2026-12-25")
        self.assertEqual(len(vocab), 4)
        self.assertNotIn("examples", vocab[0])
        self.assertNotIn("note", vocab[0])
        self.assertEqual(vocab[2]["examples"], [
            {"text": "ぶっちゃけ今日はめっちゃ緊張した！", "collection": "🎬 字幕摘录 · live_mc (04:12)", "url": ""}
        ])
        self.assertEqual(vocab[2]["note"], "口语缩约 / 说话人：冨田菜々風")
        self.assertEqual(vocab[3]["examples"][0]["url"], "")

    def test_existing_word_appends_unique_examples_and_fills_missing_note_only(self):
        vocab = [
            {
                "word": "やばい",
                "reading": "やばい",
                "meaning": "厉害、糟糕",
                "category": "SNS高频词",
                "added_at": "2026-01-01",
            }
        ]
        mp.merge_vocab(vocab, [
            {
                "word": "やばい",
                "reading": "新读音忽略",
                "meaning": "新释义忽略",
                "category": "口语表达",
                "examples": [
                    {"text": "これマジでやばいって！", "collection": "🎬 字幕摘录 · mc (01:20)", "url": ""},
                    {"text": "これマジでやばいって！", "collection": "重复例句", "url": ""},
                ],
                "note": "语气强调",
            }
        ], "2026-12-25")
        self.assertEqual(vocab[0]["meaning"], "厉害、糟糕")
        self.assertEqual(vocab[0]["category"], "SNS高频词")
        self.assertEqual(len(vocab[0]["examples"]), 1)
        self.assertEqual(vocab[0]["note"], "语气强调")

        # Existing note is preserved, while new non-duplicate example is appended.
        mp.merge_vocab(vocab, [
            {
                "word": "やばい",
                "reading": "やばい",
                "meaning": "厉害",
                "category": "口语表达",
                "examples": [
                    {"text": "今日やばいくらい楽しかった！", "collection": "🎬 字幕摘录 · mc (05:00)", "url": ""},
                ],
                "note": "不应覆盖已有备注",
            }
        ], "2026-12-25")
        self.assertEqual(len(vocab[0]["examples"]), 2)
        self.assertEqual(vocab[0]["note"], "语气强调")

    def test_example_level_note_and_cloze_merge_and_backfill(self):
        vocab = [
            {
                "word": "ツボる",
                "reading": "つぼる",
                "meaning": "戳中笑点",
                "category": "口语表达",
                "note": "已有主讲解",
                "examples": [
                    {"text": "もうめっちゃツボっちゃってさ。", "collection": "SR 直播 04:12", "url": ""},
                ],
            }
        ]
        mp.merge_vocab(vocab, [
            {
                "word": "ツボる",
                "reading": "つぼる",
                "meaning": "戳中笑点",
                "category": "口语表达",
                "examples": [
                    {
                        "text": "もうめっちゃツボっちゃってさ。",
                        "collection": "SR 直播 04:12",
                        "url": "",
                        "note": "ツボってしまって 的口语缩约",
                        "cloze": "ツボっちゃって",
                    },
                    {
                        "text": "今の発言ツボった！",
                        "collection": "油管直播 11:20",
                        "url": "",
                        "note": "过去式，瞬间戳中笑点",
                        "cloze": "ツボった",
                    },
                ],
            }
        ], "2027-01-01")
        self.assertEqual(vocab[0]["note"], "已有主讲解")
        self.assertEqual(len(vocab[0]["examples"]), 2)
        self.assertEqual(vocab[0]["examples"][0]["note"], "ツボってしまって 的口语缩约")
        self.assertEqual(vocab[0]["examples"][0]["cloze"], "ツボっちゃって")
        self.assertEqual(vocab[0]["examples"][1]["cloze"], "ツボった")

    def test_rejects_invalid_category_examples_and_note_shapes(self):
        base = {"word": "テスト", "reading": "てすと", "meaning": "测试", "category": "口语表达"}
        invalid_cases = [
            dict(base, category="未知分类"),
            dict(base, examples="not a list"),
            dict(base, examples=["plain string"]),
            dict(base, examples=[{"text": "  ", "collection": "mc"}]),
            dict(base, examples=[{"text": "例文", "collection": 123}]),
            dict(base, examples=[{"text": "例文", "collection": "mc", "url": "javascript:alert(1)"}]),
            dict(base, examples=[{"text": "例文", "collection": "mc", "note": 99}]),
            dict(base, examples=[{"text": "例文", "collection": "mc", "cloze": ["x"]}]),
            dict(base, examples=[{"text": "例文", "collection": "mc", "extra": True}]),
            dict(base, note=123),
            dict(base, note=["list"]),
        ]
        for entry in invalid_cases:
            with self.subTest(entry=entry):
                with self.assertRaises(ValueError):
                    mp.merge_vocab([], [entry], "2026-12-25")

    def test_merge_validate_only_and_apply_on_temp_data(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data_dir = root / "data"
            data_dir.mkdir()
            (data_dir / "vocab.json").write_text("[]", encoding="utf-8")
            (data_dir / "profiles.json").write_text("[]", encoding="utf-8")
            notes_path = data_dir / "ai_notes.json"
            notes_path.write_text("{}", encoding="utf-8")
            patch_path = root / "patch.json"
            patch_path.write_text(json.dumps({
                "vocab": [{
                    "word": "めっちゃ",
                    "reading": "めっちゃ",
                    "meaning": "非常、超级",
                    "category": "口语表达",
                    "examples": [{"text": "めっちゃ嬉しい！", "collection": "🎬 字幕摘录 · demo (00:15)", "url": ""}],
                    "note": "关西起源常用口语",
                }]
            }, ensure_ascii=False), encoding="utf-8")

            with (patch.object(mp, "DATA", data_dir), patch.object(mp, "NOTES", notes_path),
                  patch.object(mp, "build") as mock_build):
                buf = io.StringIO()
                with redirect_stdout(buf):
                    mp.merge(patch_path, validate_only=True)
                self.assertEqual(json.loads(buf.getvalue()), {"vocab": 1, "profiles": 0, "notes": 0})
                self.assertEqual(json.loads((data_dir / "vocab.json").read_text(encoding="utf-8")), [])
                mock_build.assert_not_called()

                mp.merge(patch_path, validate_only=False)
                saved = json.loads((data_dir / "vocab.json").read_text(encoding="utf-8"))
                self.assertEqual(len(saved), 1)
                self.assertEqual(saved[0]["word"], "めっちゃ")
                self.assertEqual(saved[0]["examples"][0]["url"], "")
                self.assertEqual(saved[0]["note"], "关西起源常用口语")
                mock_build.assert_called_once()


if __name__ == "__main__":
    unittest.main()
