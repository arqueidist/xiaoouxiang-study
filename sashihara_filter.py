"""Identify Mond posts about Sashihara's groups, members, and auditions."""

import json
import re
from functools import lru_cache
from pathlib import Path
from unicodedata import normalize


PROFILES = Path(__file__).resolve().parent / "data" / "profiles.json"

STRONG_TERMS = (
    "=LOVE", "≠ME", "≒JOY", "イコラブ", "イコさん", "ノイミー", "ニアジョイ",
    "イコノイ", "イコノイジョイ", "代アニ", "代々木アニメーション学院", "指原",
    "さっしー", "さしこ", "名無しのシンデレラ", "ノイミー学園", "イコラブちゃんねる", "ノイミー新メン",
)

MEMBER_NAMES = (
    # =LOVE
    "大谷映美里", "大場花菜", "音嶋莉沙", "齋藤樹愛羅", "佐々木舞香", "髙松瞳", "高松瞳",
    "瀧脇笙古", "野口衣織", "諸橋沙夏", "山本杏奈", "齊藤なぎさ", "佐竹のん乃",
    # ≠ME
    "尾木波菜", "落合希来里", "蟹沢萌子", "蟹澤萌子", "河口夏音", "川中子奈月心", "櫻井もも",
    "菅波美玲", "鈴木瞳美", "谷崎早耶", "冨田菜々風", "富田菜々風", "永田詩央里", "本田珠由記",
    # ≒JOY
    "逢田珠里依", "天野香乃愛", "市原愛弓", "江角怜音", "大信田美月", "大西葵", "小澤愛実",
    "髙橋舞", "高橋舞", "藤沢莉子", "村山結香", "山田杏佳", "山野愛月",
)

MEMBER_SHORTHAND = (
    "ちょこもなか", "いかりんぐ", "ひいさや", "しおみる", "もえなな", "みりにゃ", "きあら", "衣織",
    "菜々風", "萌子", "瞳美", "詩央里", "夏音", "奈月心", "珠由記", "波菜", "希来里", "美玲", "早耶",
    "樹愛羅", "舞香", "笙古", "沙夏", "映美里", "莉沙", "珠里依", "香乃愛", "怜音", "美月", "愛実", "杏佳",
    "愛月", "knsw", "szk", "tmt",
)

OTHER_FANDOMS = (
    "2.5次元", "刀剣乱舞", "声優", "ジャニーズ", "超特急", "Da-iCE", "メンズ地下", "メン地下",
    "ハロプロ", "Juice=Juice", "乃木坂", "櫻坂", "日向坂", "AKB48", "NMB48", "SKE48", "VTuber", "男性v",
)


def matching_text(value):
    return normalize("NFKC", value).casefold()


def term_pattern(term):
    term = matching_text(term)
    pattern = re.escape(term)
    if term.isascii():
        # Latin IDs need ASCII boundaries so they can still sit next to Japanese text.
        pattern = rf"(?<![a-z0-9_]){pattern}(?![a-z0-9_])"
    return re.compile(pattern)


STRONG_PATTERNS = [(term, term_pattern(term)) for term in STRONG_TERMS]
SHORTHAND_PATTERNS = [(term, term_pattern(term)) for term in MEMBER_SHORTHAND]
OTHER_FANDOM_KEYS = tuple(map(matching_text, OTHER_FANDOMS))


@lru_cache(maxsize=1)
def full_name_patterns():
    profiles = json.loads(PROFILES.read_text(encoding="utf-8")) if PROFILES.exists() else []
    names = dict.fromkeys(MEMBER_NAMES)
    for group in profiles:
        for member in group["members"]:
            name = normalize("NFKC", member["name"]).strip()
            # The profiles also include a placeholder for an unnamed candidate.
            if len(name) >= 3 and name != "台湾候选生":
                names[name] = None
    return [(name, term_pattern(name)) for name in names]


def match_sashihara(post: dict) -> list[str]:
    body = matching_text(f"{post.get('question') or ''}\n{post.get('answer') or ''}")
    matched = [term for term, pattern in STRONG_PATTERNS if pattern.search(body)]
    matched.extend(name for name, pattern in full_name_patterns() if pattern.search(body))
    if not matched and any(term in body for term in OTHER_FANDOM_KEYS):
        return []
    matched.extend(term for term, pattern in SHORTHAND_PATTERNS
                   if pattern.search(body) and not any(matching_text(term) in matching_text(existing) for existing in matched))
    return list(dict.fromkeys(matched))[:5]
