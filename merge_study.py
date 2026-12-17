"""按现有精读库校验并合并 URL 笔记。默认仅预演，显式 --apply 才备份和写入。"""

import argparse
import json
import os
import tempfile
from contextlib import nullcontext
from pathlib import Path
from urllib.parse import urlsplit

from mond_crawler import archive_lock
from study_data import NOTES, note_fields, post_url


def unique_object(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError(f"重复 JSON 键：{key}")
        obj[key] = value
    return obj


def decode(raw):
    value = json.loads(raw.decode("utf-8-sig"), object_pairs_hook=unique_object)
    if not isinstance(value, dict):
        raise ValueError("顶层须为 JSON 对象")
    return value


def url_index(rows):
    index = {}
    for url in rows:
        parts = urlsplit(url)
        if (any(c.isspace() or ord(c) < 32 for c in url) or "@" in parts.netloc
                or "\\" in url or parts.port == 0):
            raise ValueError(f"非法原帖 URL：{url!r}")
        key = post_url(url)
        if key in index:
            raise ValueError(f"归一化后重复的原帖 ID：{url} / {index[key]}")
        index[key] = url
    return index


def infer_schema(baseline):
    """Infer required/optional keys and exact scalar types, checking the reader contract."""
    if not baseline:
        raise ValueError("精读基线为空，无法推断字段")
    url_index(baseline)
    required = None
    types = {}
    for url, row in baseline.items():
        note_fields(row)
        if row.get("source") not in ("curated", "api"):
            raise ValueError(f"{url} 的来源无效")
        required = set(row) if required is None else required.intersection(row)
        for field, value in row.items():
            if type(value) not in (str, bool) or types.setdefault(field, type(value)) is not type(value):
                raise ValueError(f"基线字段 {field} 类型不一致或不支持")
    return required, types


def validate(rows, schema):
    required, types = schema
    index = url_index(rows)
    for url, row in rows.items():
        if not isinstance(row, dict):
            raise ValueError(f"{url} 的笔记须为对象")
        missing, extra = required - row.keys(), row.keys() - types.keys()
        if missing or extra:
            raise ValueError(f"{url} 缺少字段 {sorted(missing)}，未知字段 {sorted(extra)}")
        for field, value in row.items():
            if type(value) is not types[field]:
                raise ValueError(f"{url} 的 {field} 须为 {types[field].__name__}")
            if isinstance(value, str) and not value.strip() and not (field == "gossip_point" and value == ""):
                raise ValueError(f"{url} 的 {field} 不能为空")
        if row["source"] not in ("curated", "api"):
            raise ValueError(f"{url} 的 source 须为 curated 或 api")
        note_fields(row)
    return index


def read_incoming(path):
    patch = decode(path.read_bytes())
    if "notes" in patch:
        other = set(patch) - {"notes"}
        if other - {"vocab", "profiles"} or any(not isinstance(patch[k], list) for k in other):
            raise ValueError("标准补丁仅支持 notes 对象、vocab 和 profiles 数组")
        if other:
            print("仅处理 notes，未校验或合并 " + "、".join(sorted(other)))
        patch = patch["notes"]
    if not isinstance(patch, dict) or not patch:
        raise ValueError("请提供非空的 URL → 精读笔记对象")
    for note in patch.values():
        if isinstance(note, dict):
            note.setdefault("source", "curated")
    return patch


def plan(existing, incoming, schema, mode):
    known = validate(existing, schema)
    patch = validate(incoming, schema)
    result = existing.copy()
    added = changed = skipped = 0
    for key, url in patch.items():
        row = incoming[url]
        if key not in known:
            result[url] = row
            added += 1
            print(f"+ {url}")
            continue
        original = known[key]
        old = existing[original]
        if mode == "update-empty":
            row = old | {k: v for k, v in row.items() if old.get(k) in (None, "")}
        if mode == "skip-existing" or row == old:
            skipped += 1
            print(f"= {original}（跳过）")
            continue
        result[original] = row
        changed += 1
        fields = sorted(k for k in row.keys() | old.keys() if row.get(k) != old.get(k))
        print(f"~ {original}（{', '.join(fields)}）")
    print(f"新增 {added}，更新 {changed}，跳过 {skipped}，合计 {len(result)} 条", flush=True)
    return result


def save_atomic(target, original, content):
    def stage(data, suffix):
        with tempfile.NamedTemporaryFile(dir=target.parent, prefix=target.name + ".",
                                         suffix=suffix, delete=False) as stream:
            path = Path(stream.name)
            try:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            except BaseException:
                stream.close()
                path.unlink(missing_ok=True)
                raise
        return path

    temp = stage(content, ".tmp")
    try:
        if target.read_bytes() != original:
            raise RuntimeError("预演后目标已变化，请重新运行")
        backup = stage(original, ".bak")
        print(f"备份：{backup}", flush=True)
        os.replace(temp, target)
    finally:
        temp.unlink(missing_ok=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--incoming", type=Path, required=True, help="标准 patch.json 或 URL 映射")
    parser.add_argument("--target", type=Path, default=NOTES, help="已有精读 JSON 文件，默认 data/ai_notes.json")
    parser.add_argument("--mode", choices=("skip-existing", "update-empty", "overwrite"), default="skip-existing")
    actions = parser.add_mutually_exclusive_group()
    actions.add_argument("--dry-run", action="store_true", help="仅校验并显示差异（默认）")
    actions.add_argument("--apply", action="store_true", help="备份后原子替换目标文件")
    args = parser.parse_args(argv)
    try:
        target = args.target.resolve(strict=True)
        if target.samefile(args.incoming):
            raise ValueError("输入与目标不能是同一文件")
        with archive_lock(target) if args.apply else nullcontext():
            original = target.read_bytes()
            existing = decode(original)
            baseline = existing if target == NOTES.resolve() else decode(NOTES.read_bytes())
            schema = infer_schema(baseline)
            incoming = read_incoming(args.incoming)
            print(f"{'写入' if args.apply else '预演'} · {args.mode} · {target}")
            result = plan(existing, incoming, schema, args.mode)
            content = (json.dumps(result, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
            if args.apply and result != existing:
                save_atomic(target, original, content)
                print("写入完成")
            else:
                print("未写入文件")
    except (OSError, ValueError, RuntimeError) as error:
        parser.exit(1, f"合流失败：{error}\n")


if __name__ == "__main__":
    main()
