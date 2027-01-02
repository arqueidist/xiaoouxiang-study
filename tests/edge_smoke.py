r"""Run with .mond-venv\Scripts\python.exe tests/edge_smoke.py on Windows."""

import json
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright


DOCS = Path(__file__).resolve().parents[1] / "docs"
EDGE = Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
OUT = Path(os.environ["TEMP"]) / "xiaoouxiang-e2e"
KEY = "mond-notebook-flash-srs-v1"


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def check_viewport(browser, url, width, height):
    mobile = width == 390
    context = browser.new_context(viewport={"width": width, "height": height},
                                  is_mobile=mobile, has_touch=mobile, locale="zh-CN")
    page = context.new_page()
    page.set_default_timeout(6000)
    page.clock.install()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
    # Exercise the browser write path without changing the Windows clipboard.
    page.add_init_script("""Object.defineProperty(navigator, 'clipboard', {value: {
      async writeText(text) {
        if (window.denyCopy) throw Error('denied');
        window.copied = text;
      }
    }});""")
    # Capture requested audio without speaking through the user's speakers.
    page.add_init_script("""window.spoken = [];
      Object.defineProperty(window, 'speechSynthesis', {value: {
        getVoices: () => window.noVoices ? [] : [{lang: 'ja-JP', localService: true}],
        speak: u => spoken.push([u.text, u.lang, u.rate]), cancel: () => {}
      }});
      Object.defineProperty(window, 'SpeechSynthesisUtterance', {value: class {
        constructor(text) { this.text = text; }
      }});""")
    page.goto(url)
    loc = page.locator
    click = page.tap if mobile else page.click

    def check(name, screenshot=False):
        client, scroll = page.evaluate("() => [document.documentElement.clientWidth, document.documentElement.scrollWidth]")
        assert client == width and scroll <= client, (name, client, scroll)
        assert not errors, errors
        if screenshot:
            if mobile:
                page.wait_for_timeout(220)  # Let Edge's touch highlight fade out.
            page.screenshot(path=OUT / f"{width}x{height}-{name}.png")

    def state():
        return json.loads(page.evaluate("key => localStorage.getItem(key)", KEY))

    # Default landing tab is learning-first flashcards.
    assert loc("#flashcards").is_visible() and loc("[role=tabpanel]:visible").count() == 1
    check("flashcards-landing", True)

    # Test the new Usage Dictionary (browse) mode before switching tabs.
    click('#practice-modes [data-choice="browse"]')
    assert loc("#vocab-browser").is_visible() and not loc("#flash-body").is_visible()
    assert loc(".vocab-card").count() >= 10
    assert loc(".vocab-card .usage-row").first.is_visible()
    loc("#vocab-search").fill("バズる")
    assert loc(".vocab-card").count() >= 1 and "バズる" in loc(".vocab-card .vocab-word").first.inner_text()
    check("vocab-browser", True)
    loc("#vocab-search").fill("")
    click('#practice-modes [data-choice="flip"]')
    assert loc("#flash-card").is_visible()

    for tab in ("reader", "profiles", "flashcards", "gossip"):
        click("#tab-" + tab)
        assert loc("#" + tab).is_visible() and loc("[role=tabpanel]:visible").count() == 1
        check(tab, True)

    payload = json.loads(loc("#site-data").text_content())
    originals = {p["url"]: p for p in payload["posts"]}
    feed = payload["feed"]
    assert len(originals) >= 659
    click(".gossip-card .listen")
    assert page.evaluate("spoken.at(-1)[1]") == "ja-JP"
    click(".gossip-card .word-hit")
    assert loc("#definition-usage").is_visible()
    hit_word = loc("#definition-word").inner_text()
    click("#definition-audio .listen")
    assert page.evaluate("spoken.at(-1)[0]") == loc("#definition-reading").inner_text()
    click("#definition-to-dict")
    assert loc("#vocab-browser").is_visible()
    assert loc(".vocab-card .vocab-word").first.inner_text() == hit_word
    loc("#vocab-search").fill("")
    click('#practice-modes [data-choice="flip"]')
    click("#tab-gossip")
    click("#toggle-selection")
    inputs = loc(".post-select")
    box = inputs.first.bounding_box()
    assert min(box["width"], box["height"]) >= 36
    for index in range(2):
        control = inputs.nth(index)
        control.evaluate("e => e.scrollIntoView({block: 'center'})")
        control.tap() if mobile else control.click()
    assert "2 条" in loc("#copy-selection").inner_text()
    click("#copy-selection")
    copied = page.evaluate("window.copied")
    assert "先讲瓜 → 再拆词 → 更新成员档案 → 最后给 patch.json" in copied
    assert copied.count("原帖 URL：") == 2
    for item in feed[:2]:
        post = originals[item["url"]]
        for field in ("id", "url", "source_name", "question", "answer"):
            assert post[field] in copied, field
    page.evaluate("window.scrollTo(0, 0)")
    check("selected", True)
    page.evaluate("window.denyCopy = true")
    click("#copy-selection")
    assert loc("#selection-fallback").is_visible()
    assert loc("#selection-fallback").input_value() == copied.replace("\r\n", "\n")
    check("fallback")
    page.evaluate("window.denyCopy = false")
    for action, count in [
        ("filtered", len(feed)),
        ("pending", sum(payload["notes"].get(p["url"], {}).get("source") != "curated" for p in feed)),
        ("members", sum(bool(originals[p["url"]]["tags"]) for p in feed)),
        ("clear", 0),
    ]:
        click("#clear-selection" if action == "clear" else "#select-" + action)
        assert f"（{count} 条）" in loc("#copy-selection").inner_text(), action
    click("#toggle-selection")
    click("#open-sync")
    click("#export-summary")
    loc("#export-range").select_option("all")
    page.evaluate("window.copied = null")
    click("#copy-new")
    assert "patch.json" in page.evaluate("window.copied") and loc("#copy-status").inner_text()
    check("quick-copy")
    click("#close-sync")
    click("#tab-flashcards")
    click("#flash-audio .speech-speed")
    click("#flash-audio .listen")
    assert page.evaluate("spoken.at(-1)[2]") == 0.8
    loc("#tab-flashcards").focus()
    for index, grade in enumerate(("again", "fuzzy", "remember")):
        assert not loc("#flash-grades").is_visible()
        if mobile:
            click("#flash-card")
        else:
            page.keyboard.press("Space")
        assert loc("#flash-grades").is_visible()
        if index == 0:
            click("#flash-audio .listen")
            assert page.evaluate("spoken.at(-1)[0]") == loc("#flash-reading").inner_text()
        check("answer", index == 0)
        if mobile:
            click("#" + grade)
        else:
            page.keyboard.press(str(index + 1))
        assert loc("#flash-reviewed").inner_text() == str(index + 1)
    backup = state()
    assert [c["due"] - c["reviewed"] for c in backup["cards"]] == [600000, 86400000, 259200000]
    assert len(backup["remembered"]) == 1
    page.reload()
    click("#tab-flashcards")
    assert state() == backup and loc("#flash-reviewed").inner_text() == "3"
    assert loc("#flash-due").inner_text() == "0"
    page.clock.fast_forward("10:01")
    assert loc("#flash-due").inner_text() == "1"
    assert loc("#flash-word").inner_text() == backup["cards"][0]["word"]
    click("#open-backup")
    with page.expect_download() as download:
        click("#export-progress")
    assert json.loads(download.value.path().read_text(encoding="utf8")) == backup
    loc("#progress-file").set_input_files({"name": "bad.json", "mimeType": "application/json", "buffer": b"{}"})
    page.wait_for_function("document.querySelector('#backup-status').textContent.includes('无法导入')")
    assert state() == backup
    page.evaluate("localStorage.clear()")
    page.reload()
    click("#tab-flashcards")
    assert loc("#flash-reviewed").inner_text() == "0"
    click("#open-backup")
    page.once("dialog", lambda dialog: dialog.accept())
    loc("#progress-file").set_input_files(download.value.path())
    page.wait_for_function("document.querySelector('#flash-reviewed').textContent === '3'")
    assert state() == backup
    check("restored", True)
    page.evaluate("navigator.serviceWorker.ready.then(() => true)")
    context.set_offline(True)
    page.reload()
    click("#tab-flashcards")
    assert state() == backup and loc("#flash-reviewed").inner_text() == "3"
    assert loc("#flash-progress").evaluate("el => el.value") > 0
    check("offline")
    click('#flash-modes [data-choice="all"]')
    assert str(len(payload["vocab"])) in loc("#flash-status").inner_text()
    click("#open-sync")
    click("#import-summary")
    loc("#import-input").fill("")
    page.keyboard.type("1 23")
    assert loc("#import-input").input_value() == "1 23" and state() == backup
    click("#close-sync")
    click('#practice-modes [data-choice="dictate"]')
    assert "____" in loc("#dictation-quote").inner_text()
    assert not loc("#flash-card").is_visible() and not loc("#flash-grades").is_visible()
    page.evaluate("window.noVoices = true")
    click("#dictation-audio .listen")
    assert "日语" in loc("#dictation-audio .audio-status").inner_text()
    page.evaluate("window.noVoices = false")
    click("#dictation-audio .listen")
    sentence = page.evaluate("spoken.at(-1)[0]")
    term = next(t for t in payload["vocab"] if t["meaning"] == loc("#dictation-meaning").inner_text()
                and any(e["text"] == sentence for e in t["examples"]))
    field = loc("#dictation-input")
    field.fill("1 23")
    field.press("Enter")
    assert "不同" in loc("#dictation-result").inner_text() and state() == backup
    check("dictation-miss", True)
    field.fill("　" + term["reading"] + " ")
    assert not loc("#flash-grades").is_visible()
    click("#dictation button[type=submit]")
    assert "答对了" in loc("#dictation-result").inner_text()
    check("dictation", True)
    click("#remember")
    assert term["word"] in state()["remembered"] and field.input_value() == ""
    click("#reveal-answer")
    assert loc("#flash-grades").is_visible() and loc("#dictation-usage").is_visible()
    click('#practice-modes [data-choice="flip"]')
    assert loc("#flash-card").is_visible() and not loc("#flash-grades").is_visible()
    legacy = payload["vocab"][0]["word"]
    page.evaluate("""([key, word]) => {
        localStorage.setItem('mond-notebook-vocab', JSON.stringify([word]));
        localStorage.setItem(key, 'broken');
    }""", [KEY, legacy])
    page.reload()
    click("#tab-flashcards")
    assert loc("#storage-warning").inner_text() and loc("#flash-word").inner_text() != legacy
    click("#flash-card")
    click("#remember")
    assert legacy in state()["remembered"] and len(state()["remembered"]) == 2

    # Mobile-first P0 video capture -> Gemini prompt -> local import -> recent study -> cloze switch -> v2 full backup.
    click("#open-capture")
    assert loc("#capture-sheet").is_visible()
    loc("#capture-term").fill("ツボっちゃって")
    loc("#capture-context").fill("もうめっちゃツボっちゃってさ。")
    loc("#capture-source").fill("SR 直播")
    loc("#capture-timecode").fill("04:12")
    click("#capture-save")
    assert loc("#capture-badge").inner_text() == "1"
    assert loc("#capture-source").input_value() == "SR 直播"
    page.evaluate("window.copied = null")
    loc("#capture-term").fill("普通に気まずい")
    loc("#capture-timecode").fill("08:30")
    click("#capture-save-copy")
    assert "视频遇词精讲包" in (page.evaluate("window.copied") or "")
    check("capture-add", True)

    click('#capture-tabs [data-choice="inbox"]')
    assert loc("#capture-inbox-list .export-item").count() == 2
    # Verify select-all / unselect-all toggle stays unselected and does not snap back.
    click("#capture-select-all")
    assert "已选 0/2 条" in loc("#capture-inbox-count").inner_text()
    click("#capture-select-all")
    assert "已选 2/2 条" in loc("#capture-inbox-count").inner_text()
    page.evaluate("window.copied = null")
    click("#capture-copy-prompt")
    batch_prompt = page.evaluate("window.copied") or ""
    assert "共 2 条" in batch_prompt and "examples[].cloze" in batch_prompt
    check("capture-inbox", True)

    click("#capture-go-import")
    gemini_reply = (
        "这里是 Gemini 的精讲说明：\n```json\n"
        + json.dumps({
            "vocab": [{
                "word": "ツボる",
                "reading": "つぼる",
                "meaning": "戳中笑点",
                "category": "口语表达",
                "note": "用法：表示某件事正中自己笑点。\n语气：轻松口语。",
                "examples": [
                    {
                        "text": "もうめっちゃツボっちゃってさ。",
                        "collection": "🎬 视频摘录 · SR直播 04:12",
                        "url": "",
                        "cloze": "ツボっちゃって",
                        "note": "ツボってしまって的口语缩约",
                    },
                    {
                        "text": "今のツボるわ。",
                        "collection": "🎬 视频摘录 · SR直播 09:00",
                        "url": "",
                    },
                ],
            }],
            "profiles": [],
            "notes": {},
        }, ensure_ascii=False)
        + "\n```"
    )
    loc("#capture-import-input").fill(gemini_reply)
    click("#capture-import-parse")
    assert loc("#capture-import-preview").is_visible()
    click("#capture-import-local")
    assert loc("#capture-study-new").is_visible()
    assert loc("#capture-badge").is_hidden()
    check("capture-import", True)

    click("#capture-study-new")
    assert loc("#capture-sheet").is_hidden()
    assert loc("#flash-word").inner_text() == "ツボる"
    assert "当前 1 张" in loc("#flash-status").inner_text()
    click("#flash-card")
    assert loc("#flash-examples .example-note").is_visible()
    assert loc("#flash-examples .term-hit").first.inner_text() == "ツボっちゃって"

    click('#practice-modes [data-choice="dictate"]')
    assert loc("#dictation-quote").inner_text() == "もうめっちゃ____さ。"
    assert loc("#dictation-switch").is_visible() and "1/2" in loc("#dictation-switch").inner_text()
    click("#dictation-switch")
    assert "2/2" in loc("#dictation-switch").inner_text() and "____" in loc("#dictation-quote").inner_text()
    click("#dictation-switch")
    loc("#dictation-input").fill("ツボっちゃって")
    click("#dictation button[type=submit]")
    assert "答对了" in loc("#dictation-result").inner_text()
    assert loc("#dictation-example-note").is_visible()

    # Full v2 backup roundtrip (progress + private local patch + inbox).
    click("#open-capture")
    click('#capture-tabs [data-choice="add"]')
    loc("#capture-term").fill("待备份草稿")
    click("#capture-save")
    click("#close-capture")
    if not loc("#flash-backup").is_visible():
        click("#open-backup")
    with page.expect_download() as full_dl:
        click("#export-full-backup")
    v2_data = json.loads(full_dl.value.path().read_text(encoding="utf8"))
    assert v2_data["version"] == 2 and len(v2_data["localPatches"]) == 1 and len(v2_data["inbox"]) == 1
    page.evaluate("localStorage.clear()")
    page.reload()
    click("#tab-flashcards")
    assert loc("#capture-badge").is_hidden()
    click("#open-backup")
    page.once("dialog", lambda dialog: dialog.accept())
    loc("#progress-file").set_input_files(full_dl.value.path())
    page.wait_for_function("document.querySelector('#backup-status').textContent.includes('完整本机备份')")
    assert loc("#capture-badge").inner_text() == "1"
    check("finished")
    context.close()
    print(f"{width}x{height}: four tabs, two posts, fallback, SRS, restore, offline reload, speech controls, dictation OK. "
          "No page/console errors or horizontal overflow.")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    handler = partial(QuietHandler, directory=str(DOCS))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as playwright:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            browser = playwright.chromium.launch(executable_path=EDGE, headless=True)
            print("Edge", browser.version)
            for width, height in [(390, 844), (1280, 800)]:
                check_viewport(browser, f"http://127.0.0.1:{server.server_port}/index.html", width, height)
            browser.close()
        finally:
            server.shutdown()
            thread.join()


if __name__ == "__main__":
    main()
