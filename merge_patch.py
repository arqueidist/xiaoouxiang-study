"""Merge a reviewed JSON patch and rebuild the study site."""

import argparse
import json
import re
from urllib.parse import urlsplit
from datetime import date, datetime
from pathlib import Path
from unicodedata import normalize

from build_site import build
from mond_crawler import DATA, archive_lock, read_json, save_json
from study_data import CHINA, NOTES, note_fields, post_url


def required_text(record, field):
    value = record.get(field) if isinstance(record, dict) else None
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field} 必须是非空字符串")
    return value.strip()


def merge_vocab(vocab, entries, today):
    words = {entry["word"] for entry in vocab}
    for entry in entries:
        word = required_text(entry, "word")
        fields = {field: required_text(entry, field) for field in ("word", "reading", "meaning", "category")}
        if fields["category"] not in {"饭圈黑话", "SNS高频词"}:
            raise ValueError(f"无效 category：{fields['category']}，仅允许饭圈黑话或 SNS高频词")
        if word in words:
            continue
        vocab.append(fields | {"added_at": today})
        words.add(word)


def merge_profiles(profiles, entries):
    groups = {group["name"]: group["members"] for group in profiles}
    for entry in entries:
        group = required_text(entry, "group")
        name = required_text(entry, "name")
        aliases = entry.get("aliases")
        if aliases is None:
            aliases = []
        if not isinstance(aliases, list):
            raise ValueError("aliases 必须是数组")
        aliases = [required_text({"alias": alias}, "alias") for alias in aliases]
        bio = entry.get("bio")
        if bio is None:
            bio = ""
        if not isinstance(bio, str):
            raise ValueError("bio 必须是字符串")
        bio = bio.strip()
        update = entry.get("update")
        stamp = required_text(update, "date")
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", stamp) or date.fromisoformat(stamp).isoformat() != stamp:
            raise ValueError("update.date 必须为 YYYY-MM-DD")
        update = {"date": stamp, "text": required_text(update, "text")}
        if group not in groups:
            groups[group] = []
            profiles.append({"name": group, "members": groups[group]})
        members = groups[group]
        name_key = normalize("NFKC", name).casefold()
        exact = [member for member in members if normalize("NFKC", member["name"]).casefold() == name_key]
        candidates = exact or [member for member in members if any(
            normalize("NFKC", alias).casefold() == name_key for alias in member["aliases"])]
        if len(candidates) > 1:
            raise ValueError(f"成员名称有歧义，请改用全名：{group} / {name}")
        if candidates:
            member = candidates[0]
        else:
            # Keep existing member IDs stable and use both group and name for new cards.
            member = {"id": f"{group}/{name}", "name": name, "aliases": [], "bio": bio}
            members.append(member)
        member["aliases"] = list(dict.fromkeys([*member["aliases"], *aliases]))
        updates = member.setdefault("recent_updates", [])
        if not any(item["date"] == stamp and item["text"] == update["text"] for item in updates):
            updates.append(update)


def merge_notes(notes, entries):
    known = {}
    for url in notes:
        known.setdefault(post_url(url), []).append(url)
    seen = set()
    for url, note in entries.items():
        fields = note_fields(note)
        try:
            parts = urlsplit(url)
            if parts.scheme not in {"http", "https"} or not parts.hostname or parts.username or parts.password or parts.port is not None and not 0 < parts.port < 65536 or any(c.isspace() for c in url):
                raise ValueError("无效原帖链接")
            key = post_url(url)
        except ValueError as error:
            raise ValueError(f"无效原帖 URL：{url}") from error
        if key in seen:
            raise ValueError(f"补丁内 URL 归一化后重复：{url}")
        seen.add(key)
        for previous in known.get(key, []):
            notes.pop(previous)
        notes[url] = {**fields, "source": "curated"}
        known[key] = [url]


def merge(path, validate_only=False):
    def unique_object(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError(f"JSON 对象中存在重复键：{key}")
            result[key] = value
        return result
    with path.open(encoding="utf-8-sig") as stream:
        patch = json.load(stream, object_pairs_hook=unique_object)
    if not isinstance(patch, dict):
        raise ValueError("补丁须为 JSON 对象")
    unknown = set(patch) - {"vocab", "profiles", "notes"}
    if unknown:
        raise ValueError(f"未知顶层字段：{sorted(unknown)}")
    vocab_entries, profile_entries, note_entries = (patch.get("vocab", []), patch.get("profiles", []), patch.get("notes", {}))
    if not isinstance(vocab_entries, list) or not isinstance(profile_entries, list) or not isinstance(note_entries, dict):
        raise ValueError("vocab 和 profiles 须为数组，notes 须为对象")
    if not (vocab_entries or profile_entries or note_entries):
        raise ValueError("空补丁：至少需要一条词条、档案更新或笔记")
    def process():
        vocab_path = DATA / "vocab.json"
        profiles_path = DATA / "profiles.json"
        vocab = read_json(vocab_path, [])
        profiles = read_json(profiles_path, [])
        notes = read_json(NOTES, {})
        merge_vocab(vocab, vocab_entries, datetime.now(CHINA).date().isoformat())
        merge_profiles(profiles, profile_entries)
        merge_notes(notes, note_entries)
        summary = {"vocab": len(vocab_entries), "profiles": len(profile_entries), "notes": len(note_entries)}
        if validate_only:
            print(json.dumps(summary, ensure_ascii=False))
            return
        # Validate the entire patch before touching any source file.
        for path, data in ((vocab_path, vocab), (profiles_path, profiles), (NOTES, notes)):
            if data != read_json(path, None):
                save_json(path, data)
        build()
    if validate_only:
        process()
    else:
        with archive_lock(NOTES):
            process()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("patch", type=Path)
    parser.add_argument("--validate-only", action="store_true", help="只校验并打印汇总，不写文件或构建")
    args = parser.parse_args()
    try:
        merge(args.patch, args.validate_only)
    except (OSError, ValueError, RuntimeError) as error:
        parser.exit(1, f"补丁导入失败：{error}\n")


if __name__ == "__main__":
    main()
