# Verification

## 2026-12-23 — Book Maker page deletion and black ink

Reviewing a 44-page export uncovered two scans where yellow paper survived
black ink processing. Three sheets had a tall sketch column beside four
panels. Reimporting the embedded scans through the suite produced five
selectable regions on one page per sheet. Deleting the column kept the
four panels together. Undo restored the column. Chrome and Playwright
WebKit each exported seven 9 × 6 inch pages and 15 grayscale images.
In both PDFs the artwork stayed within the trim and the panels did
not overlap. All private files stayed outside the repository.

Chrome and Playwright WebKit passed `tests/browser_book_selection.py`
at 1440 × 900 and 390 × 844. The test checks the page trash button, click
selection, undo, color overrides, project reopening and PDF page numbers.
It sets numbering to start at 7, verifies that the unnumbered copyright
page counts, then reads 8 and 9 from the two remaining artwork pages.
It also checks that one colored pixel keeps the image in color.

All 21 cases in `node --test tests/book_*.mjs` passed. They cover detection,
ink, layout, shared scans, cover selections, essay text, spreads and page
paint. `./verify.sh` passed with 96 tests and 12 skips for the optional
Art Bot checkout and private TIFFs.

## 2026-12-23 — Book Maker drawings and downloads

Chrome and Playwright WebKit each found 31 drawings on the same six local
scans. Both six-panel sheets produced six separate drawings apiece. All four
scanner streaks were skipped. Detached steam stayed with its drawing. The
scans and generated files stayed outside the repository.

Each browser saved a 16-page full PDF and reopened a portable project from
an isolated Downloads directory. All 16 pages measured 648 × 432 points
(9 × 6 inches). Rendered artwork pages contained 31 pictures and no pixels
where blue exceeded red by more than 25 levels. The embedded scans matched
their original files byte for byte.

The old embedded download reported success in WebKit even when the browser
blocked the file. The updated browser tests exercise both confirmed local
writes and manual download links after a failed write. They also cover
reopening an older draft, reconnecting originals, rescanning, switching
views, removing a drawing and undoing changes.

`./verify.sh` passed with 96 tests and 12 skips. Five require the optional
Art Bot checkout and seven require private TIFF fixtures. The seven Node
detection and shuffle cases passed. The browser commands are in the README.

## 2026-11-22 — complete-frame cropping (0.2.1)

Executed in an isolated Linux/Python 3.12 environment, using the locked project
dependencies. `./verify.sh` passed: **45 tests passed, 7 skipped**, followed by the
real loopback HTTP import/export, collected-file checks, CLI success/failure,
launcher refresh, and clean shutdown. The seven skips are the pre-existing private
raw-TIFF fixtures, which are not checked into this repository. Two upstream test
client deprecation warnings remain. Local HTTP verification ran without the test
host's SOCKS proxy environment variables. No production application data was used.

`tests/test_detection.py` adds **22 synthetic regression cases**. All pass with the
new detector; the same suite against the previous commit passed 1 and failed 21.
Cases cover strong internal lines on every side, crossing lines, speech bubbles,
inset scene rectangles, duplicate measurements of a border, faint/broken/wavy
frames, 2/4/6-panel layouts, artwork bridging gutters, 2–4 pixel paper gutters,
three-sided recovery with a review warning, ±3 degree scans, and 33.66 megapixels.
Assertions check complete frame containment and neighboring-panel exclusion, not
only panel counts.

An additional visual check used existing book images from `goosnav-center`:
pages 001, 002, 003, 004, 006, 007, 008, 020, 036, and 095. All **10 framed pages /
33 panels** retained the correct counts and complete frames, without review
warnings. These private artwork files were not copied into this public repository.
Borderless page 005 still uses a review-required gutter estimate; a detached
caption falls outside its estimated boxes. This update does not establish complete
automatic support for borderless vignette pages.

Timing below measures `detection.analyze()` only, with one warmup followed by three
timed calls; values are medians on this test host, not complete export times.

| Synthetic scan | Previous | 0.2.1 |
| --- | ---: | ---: |
| 1200 × 900, crossed scene lines | 203 ms | 94 ms |
| 1200 × 1000, four panels | 152 ms | 161 ms |
| 6600 × 5100, crossed scene lines | 497 ms | 196 ms |

The four-panel case adds about 9 ms. Correctly resolving difficult frames on the
first pass avoids repeated normalization/detection in the other two cases.
`uv sync --locked --group dev`, Python compilation, and `git diff --check` passed.
No GUI controls changed; the historical interactive browser suite below was not
rerun for this detector-only release. Existing workflow tests cover saved manual
boundaries, preview caching, regeneration, and source-file integrity.

## Earlier verification — 2026-10-12

Executed on macOS against version 0.2.0. Test state and exports were isolated from the artist's application data. Originals and older exports were preserved.

## Automated processing checks

`./verify.sh` passed: **27 pytest cases**, real loopback HTTP import/export, CLI success and missing-input failure, collected-file integrity, and clean shutdown. JavaScript syntax checks and `git diff --check` also passed.

Coverage includes:

- Native print dimensions, binary PNG/TIFF, preserved 600 DPI, fallback DPI, and proportional DPI for integer enlargement.
- Separate 85-megapixel input and 200-megapixel print limits. A 6602 × 5088 scan permits 2× and rejects 3×; rejection occurs before a batch/run is created.
- Source hashes unchanged after exports; independent print, regular, and stylized stages.
- Exact Red Sun black-and-white parity when the sibling reference is present. Independent 512/1024 artwork grids and blank/native values. Styled exports and preview thumbnails contain no gray pixels.
- One numbered summary per version, deterministic duplicate names, byte-identical flat social copies, and exclusion of marked exports from discovery.
- Uncertain estimates export and flag review; a damaged input does not stop another comic.
- Stage hash repair, preservation of successful exports when a replacement fails, cancellation/resume, and interrupted queue recovery in the existing run.
- Explicit correction persistence, fingerprint reuse after renaming, coordinate-version invalidation, source-change invalidation, cached cleanup for draft previews, legacy settings/history, and HTTP guards.
- Single-comic regeneration preserving the full-page hash and modification time while removing obsolete social slides and refreshing collected copies.

The only pytest warnings were upstream Starlette/AnyIO test-client deprecations.

## Real browser checks

`tests/browser_workflow.mjs` ran through the Codex in-app browser using actual pointer/keyboard input and DOM locators: **31 checks passed**. No app-internal state was used to drive interactions.

Checks cover selection/body movement, every edge/corner resize handle, explicit drawing, deletion, reading order, one/ten-pixel nudges, zoom, pan, undo/redo, restoration of detection, coordinate editing before save, save/reopen, draft cancellation, regeneration/reopen, and actual crop previews. Image/SVG bounds match before and after panning, scrolling, and resizing the window to 1100 × 780. Temporary viewport changes were reset. Blank panel/summary grid settings also saved and reopened correctly before restoring 512/1024.

To repeat the browser suite, launch the app with isolated `COMIC_MAKER_DATA`, import and export a two-panel `fixture.png`, then invoke the exported function with a cua_repl tab and its browser's viewport capability. `scripts/verify.py` shows how to construct the fixture. This browser suite requires the Codex browser runtime and is separate from `verify.sh`.

The browser run exposed a numeric-coordinate commit issue. Coordinates now commit on blur and explicit save; the suite checks that the SVG changes before saving and that reopening retains the correction.

## Seven supplied scans

The social counts in this section and the original GUI acceptance record below predate the Red Sun-only collection correction.

All seven raw TIFFs completed native-resolution production. Print masters were 6602 × 5088, binary, with 600 DPI. Source hashes remained unchanged. The output run contained **56 collected social files**.

| Scan | Panels | Collected slides |
| --- | ---: | ---: |
| 09.08.2026 COMICS | 4 | 10 |
| 09.15.2026 COMICS 1 | 1 | 4 |
| 09.15.2026 COMICS 2 | 3 | 8 |
| 09.15.2026 COMICS | 2 | 6 |
| 09.20.2026 COMICS 1 | 4 | 10 |
| 09.20.2026 COMICS 2 | 4 | 10 |
| 09.20.2026 COMICS | 3 | 8 |

Inspected source/cleaned comparisons and lettering/border patches at native resolution across all seven scans, plus regular and stylized summaries. Sampled lettering, punctuation, speech bubbles, and fine strokes retained their hand-drawn shapes. Summary previews showed complete frames and preserved reading order. The automatic layouts for the three-panel scans use a vertical stack; review retains layout overrides. Visual inspection was of sampled native regions and complete summary compositions, not every individual pixel.

## GUI acceptance on a supplied comic

Processed `09.08.2026 COMICS.tiff` through the GUI. Reopened its completed result and changed panel 1 from x=575, width=1377 to x=563, width=1401, retaining y=1623 and height=1757. Saved and regenerated in the same run, then reopened the saved boundaries.

Confirmed:

- The saved source-coordinate correction reopened correctly.
- The print crop became 5601 × 1822; its file hashes changed.
- Both carousels' affected file hashes changed.
- All ten collected social copies matched the regenerated outputs.
- Full-page print hashes and modification time remained unchanged.

A separate fixture test reduced two panels to one and confirmed old panel/summary files disappeared, leaving four collected slides. Cancelling a subsequent draft left the saved correction intact.

## Scope of evidence

macOS and the in-app browser were exercised. Windows/Linux native launchers were not tested on their operating systems. Enlargement dimensions/DPI and the supplied-scan 2× limit were checked; the seven-scan visual review used native print exports. Frame edits adjust crop regions and do not redraw ink borders.

## Collected print folders — extension

Added `all-book-prints` for comic-only crops and `all-processed-pages` for cleaned full scans, with PNG/TIFF copies and dedicated open actions. Extended the existing tests to cover collection hashes, retained DPI, duplicate names, refreshed crops, unchanged full-page copies, missing-copy repair, print availability after carousel failure, and filling older runs from completed prints. The 27-case verifier, HTTP/CLI smoke checks, and JavaScript syntax check passed.

Collected both print sets from the seven-scan acceptance run: 14 book-print files and 14 processed-page files. Every copy matched its source print export's bytes, dimensions, and DPI. Original print files were not rewritten.

## Red Sun-only collections and launcher repair

`all-social` now collects only stylized slides and summaries. Regular carousels remain in the per-comic directories. Existing version 2 runs are upgraded on app startup using their saved exports; cleanup is not repeated. The launcher records a source revision and gracefully restarts an idle outdated instance. It reuses an unchanged instance and leaves an active batch running.

The 27-case verifier passed again. Its HTTP export check now runs through `run.command`, checks all three collections, reopens the same instance, simulates an outdated instance, and verifies a clean replacement with unchanged saved output hashes. Existing tests cover startup backfill and removal of previously collected regular slides.

Launched the actual application through `run.command` against the artist's history after backing up SQLite. Repaired both completed version 2 runs on the PRO-G40 drive:

| Run | Comics | Red Sun social | Book prints | Processed pages |
| --- | ---: | ---: | ---: | ---: |
| comic-maker-run-001 | 5 | 25 | 10 | 10 |
| comic-maker-run-002 | 18 | 75 | 36 | 36 |

All 192 collected copies matched their per-comic originals by SHA-256. Both runs had zero regular slides in `all-social`. All existing per-comic output hashes were unchanged. Through the actual GUI, Open book prints opened the latest run's 36-file collection in Finder; Open exports showed all three collection folders. Schema 1 exports were left unchanged.

## Export modes and auto-poster format — 2026-11-02

Added full, batch, minimal, and single-folder export selections. Carousel images now use `image-N.png`, and caption files use their containing carousel folder name. Updated existing filename expectations. Python parsing, JavaScript syntax, and diff whitespace checks passed. Processing and browser tests were not run for this change; earlier results above apply to the versions described there.

## Separate export history — 2026-11-02

Moved past batches to `/history`, linked from the main screen in a separate tab. The main screen shows active jobs and the current visit's latest started batch; the results section stays hidden when neither exists. The history page reuses export actions and the panel editor. Python parsing, JavaScript syntax, and diff whitespace checks passed; browser tests were not run for this change.

## Summary-only single-folder export — 2026-11-08

Added `all-social-summaries` as a single-folder choice. Its dedicated stylized-summary phase uses the existing summary renderer and skips individual slides, ads, captions, and print stages. The collector publishes one comic-named PNG per source and uses the existing retry, regeneration, and restart paths. Python parsing, JavaScript syntax, and diff whitespace checks passed; processing and browser tests were not run for this change.
