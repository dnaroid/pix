#!/usr/bin/env python3
"""Split an EPUB or text-layer PDF into chapter text files and reading batches.

Usage:
  python3 -I book_extract.py BOOK OUT_DIR [--target-words 35000] [--level N] [--pages-per-chunk 40]

Writes:
  OUT_DIR/chapters/NNN.txt   one file per EPUB spine item or PDF outline entry
  OUT_DIR/batches/bNN.txt    consecutive chapters grouped up to --target-words
  OUT_DIR/manifest.json      titles, word counts and batch membership

EPUB: zip is read in memory (no extraction to disk); chapters follow the OPF spine.
PDF: needs poppler `pdftotext`/`pdfinfo`; chapter ranges come from `mutool show FILE outline`
(level auto-picked: shallowest level with >= 5 entries, or --level). Without an outline the
PDF is cut into --pages-per-chunk page chunks. Scanned PDFs (no text layer) need OCR first.
"""
import argparse
import html
import json
import os
import posixpath
import re
import shutil
import subprocess
import sys
import zipfile
from xml.etree import ElementTree as ET


def clean_html(s):
    s = re.sub(r"(?s)<(script|style)\b.*?</\1>", "", s)
    s = re.sub(r"(?i)<br\s*/?>", "\n", s)
    s = re.sub(r"(?i)</(p|h\d|li|div|tr|blockquote|section)>", "\n", s)
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(s)
    s = re.sub(r"[ \t]+", " ", s)
    return re.sub(r"\n\s*\n+", "\n\n", s).strip()


def epub_chapters(path):
    z = zipfile.ZipFile(path)
    cont = ET.fromstring(z.read("META-INF/container.xml"))
    opf_path = next(e.get("full-path") for e in cont.iter() if e.tag.endswith("rootfile"))
    base = posixpath.dirname(opf_path)
    opf = ET.fromstring(z.read(opf_path))
    man = {e.get("id"): e.get("href") for e in opf.iter() if e.tag.endswith("}item")}
    out = []
    for ref in (e for e in opf.iter() if e.tag.endswith("}itemref")):
        href = man.get(ref.get("idref"))
        if not href:
            continue
        name = posixpath.normpath(posixpath.join(base, href.split("#")[0]))
        try:
            text = clean_html(z.read(name).decode("utf-8", "ignore"))
        except KeyError:
            continue
        if text:
            out.append((text.split("\n", 1)[0][:80], text))
    return out


def run(cmd):
    return subprocess.run(cmd, capture_output=True, text=True, check=False).stdout


def pdf_pages(path):
    m = re.search(r"Pages:\s+(\d+)", run(["pdfinfo", path]))
    if not m:
        sys.exit("pdfinfo failed: install poppler")
    return int(m.group(1))


OUTLINE_JS = r"""
var doc = Document.openDocument(scriptArgs[0]);
function walk(items, lv) {
  for (var i = 0; i < items.length; i++) {
    var it = items[i], p = -1;
    try { if (it.uri) p = doc.resolveLink(it.uri); } catch (e) {}
    if (typeof p === "object" && p !== null) p = (p.page !== undefined) ? p.page : -1;
    print(lv + "\t" + p + "\t" + it.title);
    if (it.down) walk(it.down, lv + 1);
  }
}
walk(doc.loadOutline() || [], 1);
"""


def clean_title(t):
    return re.sub(r"[\u200b-\u200f\ufeff]", "", t).strip()


def pdf_outline(path):
    """(level, title, 1-based page). Uses `mutool run` so named destinations resolve."""
    if not shutil.which("mutool"):
        return []
    import tempfile
    items = []
    with tempfile.TemporaryDirectory() as d:
        js = os.path.join(d, "outline.js")
        with open(js, "w", encoding="utf-8") as fh:
            fh.write(OUTLINE_JS)
        for line in run(["mutool", "run", js, path]).splitlines():
            parts = line.split("\t", 2)
            if len(parts) == 3 and parts[0].isdigit() and re.fullmatch(r"-?\d+", parts[1]):
                if int(parts[1]) >= 0:
                    items.append((int(parts[0]), clean_title(parts[2]), int(parts[1]) + 1))
    if not items:  # older mutool without JS: plain outline, #page= links only
        for line in run(["mutool", "show", path, "outline"]).splitlines():
            m = re.match(r'^[|+\-]?(\t+)"(.*)"\t#page=(\d+)', line)
            if m:
                items.append((len(m.group(1)), clean_title(m.group(2)), int(m.group(3))))
    return items


def outline_ranges(outline, pages, max_pages):
    """Adaptive split: keep an entry whole unless it spans > max_pages and has children."""
    n = len(outline)

    def end_of(i):
        lv = outline[i][0]
        for j in range(i + 1, n):
            if outline[j][0] <= lv:
                return outline[j][2] - 1
        return pages

    def children(i):
        lv, out = outline[i][0], []
        for j in range(i + 1, n):
            if outline[j][0] <= lv:
                break
            if outline[j][0] == lv + 1:
                out.append(j)
        return out

    def expand(i):
        _, t, p = outline[i]
        e = end_of(i)
        kids = children(i)
        if e - p + 1 <= max_pages or not kids:
            return [(t, p, e)]
        res = []
        if outline[kids[0]][2] > p:
            res.append((t, p, outline[kids[0]][2] - 1))
        for k in kids:
            res.extend(expand(k))
        return res

    top = min(lv for lv, _, _ in outline)
    ranges = []
    if outline[0][2] > 1:
        ranges.append(("front matter", 1, outline[0][2] - 1))
    for i, o in enumerate(outline):
        if o[0] == top:
            ranges.extend(expand(i))
    return [r for r in ranges if r[2] >= r[1]]


def pdf_chapters(path, level, chunk, target):
    pages = pdf_pages(path)
    outline = pdf_outline(path)
    ranges = []
    if outline and level is not None:
        starts = [(t, p) for lv, t, p in outline if lv <= level]
        for i, (t, p) in enumerate(starts):
            end = starts[i + 1][1] - 1 if i + 1 < len(starts) else pages
            if end >= p:
                ranges.append((t, p, end))
    elif outline:
        words = len(run(["pdftotext", path, "-"]).split())
        per_page = max(1.0, words / pages)
        ranges = outline_ranges(outline, pages, max(1, int(target / per_page)))
    else:
        for p in range(1, pages + 1, chunk):
            ranges.append((f"pages {p}-{min(p + chunk - 1, pages)}", p, min(p + chunk - 1, pages)))
    out = []
    for t, a, b in ranges:
        text = run(["pdftotext", "-layout", "-f", str(a), "-l", str(b), path, "-"]).strip()
        if text:
            out.append((f"{t} (p.{a}-{b})", text))
    if out and sum(len(x[1].split()) for x in out) < pages * 20:
        print("WARNING: very little text per page; the PDF may be scanned and need OCR", file=sys.stderr)
    return out


def split_big(title, text, target):
    words = len(text.split())
    if words <= target:
        return [(title, text)]
    parts, cur, n = [], [], 0
    for para in text.split("\n\n"):
        w = len(para.split())
        if cur and n + w > target:
            parts.append("\n\n".join(cur))
            cur, n = [], 0
        cur.append(para)
        n += w
    if cur:
        parts.append("\n\n".join(cur))
    return [(f"{title} [part {i + 1}/{len(parts)}]", p) for i, p in enumerate(parts)]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("book")
    ap.add_argument("out")
    ap.add_argument("--target-words", type=int, default=35000)
    ap.add_argument("--level", type=int, default=None, help="PDF outline level (1 = top)")
    ap.add_argument("--pages-per-chunk", type=int, default=40)
    a = ap.parse_args()

    ext = os.path.splitext(a.book)[1].lower()
    if ext == ".epub":
        chapters = epub_chapters(a.book)
    elif ext == ".pdf":
        chapters = pdf_chapters(a.book, a.level, a.pages_per_chunk, a.target_words)
    else:
        sys.exit("Supported: .epub, .pdf (convert other formats with Calibre ebook-convert first)")

    for sub in ("chapters", "batches"):
        os.makedirs(os.path.join(a.out, sub), exist_ok=True)
    pieces = []
    for t, x in chapters:
        pieces.extend(split_big(t, x, a.target_words))

    manifest = {"book": os.path.basename(a.book), "chapters": [], "batches": []}
    batch, bwords = [], 0

    def flush():
        nonlocal batch, bwords
        if not batch:
            return
        n = len(manifest["batches"]) + 1
        f = os.path.join(a.out, "batches", f"b{n:02d}.txt")
        with open(f, "w", encoding="utf-8") as fh:
            fh.write("\n\n".join(f"=== {t} ===\n{x}" for t, x in batch))
        manifest["batches"].append({"file": f, "words": bwords, "chapters": [t for t, _ in batch]})
        batch, bwords = [], 0

    for i, (t, x) in enumerate(pieces):
        w = len(x.split())
        with open(os.path.join(a.out, "chapters", f"{i:03d}.txt"), "w", encoding="utf-8") as fh:
            fh.write(x)
        manifest["chapters"].append({"file": f"{i:03d}.txt", "title": t, "words": w})
        if batch and bwords + w > a.target_words:
            flush()
        batch.append((t, x))
        bwords += w
    flush()

    with open(os.path.join(a.out, "manifest.json"), "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, ensure_ascii=False, indent=1)
    total = sum(c["words"] for c in manifest["chapters"])
    print(f"{len(manifest['chapters'])} chapters, {total} words, {len(manifest['batches'])} batches")
    for b in manifest["batches"]:
        print(f"{b['file']}  {b['words']:>6}w  {b['chapters'][0][:40]} .. {b['chapters'][-1][:40]}")


if __name__ == "__main__":
    main()
