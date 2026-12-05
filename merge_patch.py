"""Merge a reviewed JSON patch and rebuild the study site."""

import argparse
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
        if word in words:
            continue
        vocab.append({field: required_text(entry, field) for field in ("word", "reading", "meaning", "category")}
                     | {"added_at": today})
        words.add(word)


def merge_profiles(profiles, entries):
    groups = {group["name"]: group["members"] for group in profiles}
    for entry in entries:
        group = required_text(entry, "group")
        name = required_text(entry, "name")
        aliases = entry.get("aliases", [])
        if not isinstance(aliases, list):
            raise ValueError("aliases 必须是数组")
        aliases = [required_text({"alias": alias}, "alias") for alias in aliases]
        update = entry.get("update")
        stamp = required_text(update, "date")
        if date.fromisoformat(stamp).isoformat() != stamp:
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
            member = {"id": f"{group}/{name}", "name": name, "aliases": [], "bio": ""}
            members.append(member)
        member["aliases"] = list(dict.fromkeys([*member["aliases"], *aliases]))
        updates = member.setdefault("recent_updates", [])
        if not any(item["date"] == stamp and item["text"] == update["text"] for item in updates):
            updates.append(update)


def merge_notes(notes, entries):
    known = {}
    for url in notes:
        known.setdefault(post_url(url), []).append(url)
    for url, note in entries.items():
        fields = note_fields(note)
        key = post_url(url)
        for previous in known.get(key, []):
            notes.pop(previous)
        notes[url] = {**fields, "source": "curated"}
        known[key] = [url]


def merge(path):
    patch = read_json(path, None)
    if not isinstance(patch, dict):
        raise ValueError("补丁须为 JSON 对象")
    vocab_entries, profile_entries, note_entries = (patch.get("vocab", []), patch.get("profiles", []), patch.get("notes", {}))
    if not isinstance(vocab_entries, list) or not isinstance(profile_entries, list) or not isinstance(note_entries, dict):
        raise ValueError("vocab 和 profiles 须为数组，notes 须为对象")
    with archive_lock(NOTES):
        vocab_path = DATA / "vocab.json"
        profiles_path = DATA / "profiles.json"
        vocab = read_json(vocab_path, [])
        profiles = read_json(profiles_path, [])
        notes = read_json(NOTES, {})
        merge_vocab(vocab, vocab_entries, datetime.now(CHINA).date().isoformat())
        merge_profiles(profiles, profile_entries)
        merge_notes(notes, note_entries)
        # Validate the entire patch before touching any source file.
        for path, data in ((vocab_path, vocab), (profiles_path, profiles), (NOTES, notes)):
            if data != read_json(path, None):
                save_json(path, data)
        build()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("patch", type=Path)
    args = parser.parse_args()
    try:
        merge(args.patch)
    except (OSError, ValueError, RuntimeError) as error:
        parser.exit(1, f"补丁导入失败：{error}\n")


if __name__ == "__main__":
    main()
