"""Exercise every merge and failure on disposable copies only."""

import io
import json
import os
import shutil
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

import merge_study as study


class MergeStudyTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        baseline = self.root / "ai_notes.json"
        shutil.copyfile(study.NOTES, baseline)
        self.enterContext(patch.object(study, "NOTES", baseline))
        self.enterContext(patch.object(tempfile, "tempdir", str(self.root)))
        self.target = self.root / "copy.json"
        self.incoming = self.root / "patch.json"
        self.url = "https://mond.how/topics/example/1"
        self.new = "https://mond.how/topics/example/2"
        self.old = dict(zh_summary="人工摘要", gossip_point="", study_worthy=False, source="curated")
        self.note = dict(zh_summary="新摘要", gossip_point="新侧面", study_worthy=True)
        self.original = json.dumps({self.url: self.old}).encode()
        self.target.write_bytes(self.original)
        self.prepare({self.new: self.note})

    def prepare(self, value):
        self.incoming.write_text(json.dumps(value), encoding="utf-8")

    def run_cli(self, *extra, fails=False, default=False):
        args = ["--incoming", str(self.incoming), *extra]
        if not default:
            args += ["--target", str(self.target)]
        output = io.StringIO()
        with redirect_stdout(output), redirect_stderr(output):
            if fails:
                with self.assertRaises(SystemExit) as error:
                    study.main(args)
                self.assertNotEqual(error.exception.code, 0)
            else:
                study.main(args)
        return output.getvalue()

    def assert_unchanged(self):
        self.assertEqual(self.target.read_bytes(), self.original)
        self.assertFalse(list(self.root.glob("*.bak")))
        self.assertFalse(list(self.root.glob("*.tmp")))

    def test_default_and_explicit_dry_run(self):
        for args in ([], ["--dry-run"]):
            report = self.run_cli(*args)
            self.assertIn("预演", report)
            self.assertIn("新增 1", report)
            self.assert_unchanged()
        self.run_cli("--apply", "--dry-run", fails=True)
        self.assert_unchanged()

    def test_actual_schema_and_default_path_on_copy(self):
        data = json.loads(study.NOTES.read_bytes())
        self.prepare({"notes": {self.new: self.note}, "vocab": [], "profiles": []})
        report = self.run_cli("--apply", default=True)
        self.assertIn("仅处理 notes", report)
        data[self.new] = self.note | {"source": "curated"}
        self.assertEqual(json.loads(study.NOTES.read_bytes()), data)

    def test_detects_new_required_field_from_baseline(self):
        study.NOTES.write_text(json.dumps({self.url: self.old | {"extra": True}}), encoding="utf8")
        self.assertIn("extra", self.run_cli("--apply", default=True, fails=True))
        self.prepare({self.new: self.note | {"extra": True}})
        self.assertIn("新增 1", self.run_cli(default=True))

    def test_validate_entire_patch_including_skipped_entries(self):
        for invalid in [None, [], {}, {"zh_summary": "不完整"}, self.note | {"study_worthy": 1},
                        self.note | {"study_worthy": "true"}, self.note | {"source": "other"},
                        self.note | {"zh_summary": "　"}, self.note | {"gossip_point": None},
                        self.note | {"gossip_point": " "}, self.note | {"wrong": True}]:
            with self.subTest(invalid=invalid):
                self.prepare({self.new: self.note, self.url: invalid})
                self.run_cli("--apply", fails=True)
                self.assert_unchanged()

    def test_rejects_empty_bad_shape_url_and_corrupt_target(self):
        for invalid in [[], {}, {"notes": []}, {"notes": {self.new: self.note}, "unknown": []},
                        {"foo": self.note}, {"https://a b": self.note}, {"file:///a": self.note}]:
            self.prepare(invalid)
            self.run_cli("--apply", fails=True)
            self.assert_unchanged()
        self.prepare({self.new: self.note})
        for self.original in (b"{", b"[]", b'{"https://example.com/":{}}'):
            self.target.write_bytes(self.original)
            self.run_cli("--apply", fails=True)
            self.assert_unchanged()

    def test_duplicate_keys_and_normalized_ids(self):
        for raw in ['{"notes":{}, "notes":{}}', '{"x":{"field":1,"field":2}}',
                    json.dumps({self.url: self.note, self.url + "/?utm_source=abc#tag": self.note})]:
            self.incoming.write_text(raw, encoding="utf8")
            self.assertIn("重复", self.run_cli("--apply", fails=True))
            self.assert_unchanged()

    def test_protect_curated_and_noop_has_no_backup(self):
        self.prepare({self.url + "/#top": self.note | {"source": "api"}})
        self.assertIn("跳过 1", self.run_cli("--apply"))
        self.assert_unchanged()

    def test_update_empty_preserves_false_and_source(self):
        self.prepare({self.url: self.note | {"source": "api"}})
        report = self.run_cli("--apply", "--mode", "update-empty")
        self.assertIn("gossip_point", report)
        self.assertEqual(json.loads(self.target.read_bytes()), {self.url: self.old | {"gossip_point": "新侧面"}})

    def test_overwrite_keeps_original_key_and_unique_backups(self):
        self.prepare({self.url + "/": self.note})
        self.run_cli("--mode", "overwrite", "--apply")
        first = self.target.read_bytes()
        self.assertEqual(json.loads(first), {self.url: self.note | {"source": "curated"}})
        self.prepare({self.new: self.note})
        self.run_cli("--apply")
        self.assertEqual({p.read_bytes() for p in self.root.glob("*.bak")}, {self.original, first})

    def test_atomic_replace_after_backup_and_failure_cleanup(self):
        def fail(src, dest):
            self.assertEqual(Path(src).parent, self.root)
            self.assertIn(self.new, json.loads(Path(src).read_bytes()))
            self.assertEqual(dest, self.target)
            self.assertEqual(next(self.root.glob("*.bak")).read_bytes(), self.original)
            raise OSError("模拟替换失败")

        with patch.object(os, "replace", side_effect=fail) as replace:
            self.assertIn("模拟替换失败", self.run_cli("--apply", fails=True))
            replace.assert_called_once()
        self.assertEqual(self.target.read_bytes(), self.original)
        self.assertFalse(list(self.root.glob("*.tmp")))

    def test_backup_failure_aborts_write(self):
        with patch.object(os, "fsync", side_effect=[None, OSError("模拟备份失败")]):
            self.assertIn("模拟备份失败", self.run_cli("--apply", fails=True))
        self.assert_unchanged()


if __name__ == "__main__":
    unittest.main()
