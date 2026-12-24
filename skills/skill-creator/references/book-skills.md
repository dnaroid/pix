# Building a skill from books

Use this when the user wants a skill based on one or more books (EPUB/PDF): "make a skill
from this book", "distill this book into an advisor or critic", "add this book to skill X".
The result is a compact, paraphrased knowledge base the agent can apply. It is not a copy of
the book.

## Contents
1. Decide the shape
2. Extract and batch
3. Distill with cheap subagents
4. Assemble the skill
5. Verify against the source
6. Clean up and report

## 1. Decide the shape

Settle these before reading anything. Ask only about what the conversation doesn't already answer:

- **New skill or addition?** A book on the same domain as an existing skill (a second design
  book for a design critic) belongs in that skill as another group of digests. A book on a
  different domain (game AI vs. game design) gets its own skill.
- **Job of the skill:** advise/critique, implement, or both. This sets the digest format (below).
- **Language and location.** Draft in the project's `.pi/skills/<name>/`, then publish to the Registry as described in SKILL.md (add `--global` to offer it to other projects; never place it in `~/.agents/skills/`).
- **Duplicates.** A translated edition of a book you already distilled adds nothing. Check the
  title page before spending tokens on it.
- **Overlap with neighbouring skills.** Note which installed skills cover adjacent areas so
  the new one doesn't take over their triggers.

Target layout:

```
<skill>/
├── SKILL.md              # workflow + map of reference files; short
└── references/
    ├── <index>.md        # optional: condensed checklist/lens/pattern index, greppable
    ├── critique.md       # optional: answer format for advisor/critic skills
    └── chapters/         # or flat: one digest per batch, prefixed by author
        ├── <author>-1-<topics>.md
        └── ...
```

## 2. Extract and batch

Run the bundled extractor. It reads the book itself, so the main session never loads the
full text:

```bash
python3 -I <skill-creator>/scripts/book_extract.py BOOK.epub|BOOK.pdf /tmp/<slug> --target-words 35000
```

- It writes `chapters/NNN.txt`, `batches/bNN.txt` (consecutive chapters up to the word
  target, with `=== title ===` headers) and `manifest.json`, then prints one line per batch.
- For PDFs it follows the outline (named destinations are resolved through `mutool run`). An
  outline entry longer than one batch is split into its sub-entries, so a 1000-page book is
  divided by chapter or section rather than by part.
- Without an outline, pass `--pages-per-chunk`. To force one outline depth, pass `--level N`.
- If it warns about very little text per page, the PDF is scanned and needs OCR first.
- For other formats (mobi, azw3, fb2, djvu), convert to EPUB or PDF with Calibre's `ebook-convert`.
- Check the batch list. Front and back matter (copyright, index, bibliography) rarely needs
  distilling: drop those batches or let the worker skip them.

About 25–40k words per batch suits a cheap long-context model. A 300-page book is roughly
4–7 batches.

## 3. Distill with cheap subagents

Spawn one worker per batch in a single `spawn` call, on the cheapest capable model.

- **The worker must be able to write files.** Read-only roles such as `research` cannot write
  the digest. Their answer then exists only as a chat result, and that result gets truncated
  (around 12k characters). Use a role with write access, e.g. `implement-core`, and tell it
  to write only its one output file.
- **Give each worker a fixed format.** The digests then merge cleanly and can be grepped.

Advisor/critic skills (design, UX, writing, management):

```
Read <batch>. Write <out>.md in English, in your own words (no quote longer than one
sentence). Per chapter: heading, then 3-8 principles as
**Principle** — why it matters — how to apply — antipattern.
Then list every named checklist item of these chapters (lenses, rules, heuristics) as
'#N Name: 1-3 condensed questions'. End with 'Review questions' (5-10 checkable questions).
Dense, 1500-2500 words. Only write that file. Return path + word count.
```

Technical/implementation skills (algorithms, engines, patterns):

```
... For each technique: **Technique** — what it does — when to use — tradeoffs/costs —
antipattern — <stack> note (concrete APIs of the user's engine/language).
No long code; pseudocode only when a few lines clarify. Dense, 1800-2500 words. ...
```

Name the chapters in each task ("ch. 12-13: mechanics, balance"), so the worker knows what
the batch covers and the output file name is meaningful. Then wait for the workers; this is
a real dependency. Check `wc -w` on the outputs: a missing or empty file means that worker
failed.

## 4. Assemble the skill

The main session works from the digests, not the book (roughly 10-15x smaller).

- **Digests** go into `references/` (or `references/chapters/`) with descriptive names:
  author prefix, number, topics.
- **A greppable index** gets the book's own enumerated items (lenses, heuristics, patterns),
  one per line, merged from all digests and sorted by number. The agent then pulls 5-10
  relevant items per question instead of reading everything. Its header should say exactly that.
- **SKILL.md** holds:
  - the workflow: understand the user's case first (read their code or docs), then pick a
    few relevant items, load a digest only when depth is needed, answer in the format;
  - a table mapping each reference file to its topics;
  - a few principles for good output: specific to the user's case, cause plus fix, priority
    order, how to verify.

  Keep it well under 500 lines.
- **critique.md**, for critic skills: the answer structure (target / what works / problems
  with symptom, cause, item, fix, test / open questions) and a short sweep checklist.
  Every additional book contributes a few checklist lines.
- **The description** names the domain and the source books. If the user asks for a minimal
  description, keep it to one line and tell them it will trigger less often on its own.
- **Copyright.** Keep paraphrase and short condensed questions only. No long quotes, no
  copied chapters, no code listings.

When a book is added to an existing skill, add its rows to the map table, append checklist
lines and extend the description by a few words. Don't restructure what already works.

## 5. Verify against the source

Do this before deleting the extracted text. Digests made by a cheap model can drop items or
drift in meaning.

- **Completeness of enumerated items.** Take the book's own list (a table of lenses or
  patterns, or `grep -oE '^#[0-9]+ ...'` on the chapter files) and diff its numbers against
  the index. Watch for odd numbering such as `#67½`, which number-only regexes miss.
- **Name mismatches.** For each number, check that the first word of the source name appears
  in the index line.
- **Meaning spot-check.** Pick about 10 items spread across the book. Print the source
  questions next to the digest line and confirm the paraphrase keeps the meaning.
- **Key frameworks.** Confirm that the named frameworks (for example "12 balance types" or
  "usability pillars") are all present and named as in the book.
- Fix gaps directly in the index and the matching digest. Update any counts stated in SKILL.md.

## 6. Clean up and report

- Delete the temporary extraction directory. The book itself stays where the user keeps it.
- Report: the files created or changed, word counts (book vs. digests), which checks were
  done and their results, and what was not verified.
- Mention that a new skill appears in `available_skills` only in a new session, and that
  `/skill:<name>` force-loads it.
- Offer a real test run of the skill on the user's own project (the normal eval loop in SKILL.md).
