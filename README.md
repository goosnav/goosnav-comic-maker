# Goosnav Comic Maker

Turn pencil scans into print masters and two social carousels. Processing is local by default. Optional Auto color uses Art Bot on this computer or an OpenAI strip plan with your API key. Originals are never modified.

Double-click **run.command** on macOS, or run `./run.sh`. First launch needs uv and internet access to install the private Python environment. Local processing works offline once dependencies are installed. Windows and Linux launchers are included; native acceptance was performed on macOS.

## Switch makers

Use the buttons in the green bar to move between **Comic Maker**, **Card Maker** and **Book Maker**. The pressed button shows the active tool. Each panel keeps its work when you switch. Card and book drafts live in this browser. The launcher tries to reuse the last local port. Save a project with the original assets before changing browsers, clearing site data or moving computers.

- **Card Maker** scans a folder or individual sheets and queues each drawing as a card. Review the details, paint the artwork or adjust placement, then choose **Keep & next**. Save a `.goosklerf` project or export print PNGs and a deck ZIP. **Try sample card** opens the editable Autonomous Apple.
- **Book Maker** combines comics, drawings and essays into a book. New books start at **Digest (zine)**, 9 × 6 inches in landscape. To resize an existing book, choose **Book → Trim preset**.

### Make a zine

1. Use **Add drawings** to treat each detected frame as a separate drawing. **Reshuffle art** can move those drawings independently. Use **Add comics** to keep a strip’s panels together when shuffling.
2. Select a drawing in **Sources**. **Highlight** outlines it on the page, **Drawing only** isolates it, and **Print preview** shows the page without the outline. Click the red **×** to remove a drawing from the book. **Undo delete** restores it. The original scan stays intact.
3. In **Pages**, click the red trash can beside a thumbnail to delete that page. Book Maker updates the page numbers, left and right margins, and spine estimate. To delete just one panel or drawing, select it on the page in **Highlight** and use **Delete panel** or **Delete drawing** on the right. You can also select it from **Artwork** and **Panel on this page**.
4. Scans print in black ink by default. Choose **Original colors** under **Page → Comic color** or **Drawing color** for an exception. Cover colors and painted marks keep their colors.
5. Choose **Download PDF → Download full PDF** for the front cover, all inside pages and back cover in one file. For separate pages and a wrap cover, expand **Separate files for a print shop**.
6. Choose **Project → Save project to Downloads** to keep editing. Open the `.gsbook` with **Project → Open project**. It includes the original scans, edits, page order, essays and custom font.

**Undo delete** or **⌘Z / Ctrl+Z** restores consecutive deletions until your next edit. Removing a page leaves the original scan intact. Whole pieces are marked **Omitted** in **Sources**, where you can check **Include in book pages** to restore them. Removing a single panel changes the panel selection. Deleting an essay page removes the words on it and reflows the rest. Deleting an alignment blank lets the following pages change sides.

Book Maker saves both file types in **Downloads**. The status bar shows the saved path and **Open Downloads**. If the app can’t confirm a save, check Downloads first, then use the browser download link if the file is missing.

**Returning to a draft?** Use **Project → Reconnect source folder** to restore access to the original scans. For older comics, use **Book → Find panels again** to refresh automatic selections. Hand-edited panels stay as you set them. If a scan has a four-panel grid and a tall right column, check **Panel 5** for side notes and delete it if you only want the grid.

If an earlier import grouped multiple panels together or counted a scanner streak as a drawing, select a drawing and choose **Find drawings again on this sheet**. Confirming replaces that sheet’s selections and resets their edits and placement. Use **Undo rescan** to restore them before making another edit.

## Daily use

1. **Choose folder** or **Choose files**. Set **Include subfolders** as needed. You can also paste paths.
2. Choose an **Export** mode, check the destination (the saved destination is ignored unless you picked one yourself, so the run always lands in your source folder by default) and press **Process comics**. It defaults to the first folder you choose (or the folder holding the first file), so the numbered run lands inside it. Choosing a destination yourself overrides this.
3. Use **Open exports**, **Open all social**, **Open book prints**, **Open processed pages**, or **Open full-size pages** to collect the results.

The main screen shows active processing and the most recent batch started there. **Export history** opens past batches in a separate tab, including their export, retry, and panel editing actions.

Each batch creates a new numbered run. Failed comics do not stop the others. Estimated boundaries export with a **Needs review** flag. Refreshing the browser does not interrupt a batch; restarting the app resumes interrupted work. **Stop** takes effect between processing operations. **Retry unfinished** preserves completed stages whose output hashes still match.

## Pencil scans and finished artwork

Open **Filters** beside Export. **Pencil to ink** starts on and runs first on every export. Raise **Ink strength** to keep fainter strokes. Turn **Dust removal** off to keep isolated marks, or adjust its strength.

For a finished comic, turn **Pencil to ink** off and leave **Auto color** off. This keeps the source colors and shading. Turn off **Red Sun** for smooth artwork. For a paper finish, enable **Newsprint** and adjust **Paper grain** and **Color bleed**. Set either to zero to remove it.

With Auto color off, **Apply effects to** defaults to **Stylized panels and summaries**. Choose **All exports** to include regular slides, full pages and print crops. Effects above Newsprint use the whole source page. Each export gets one Newsprint pass after cropping, border matching and layout, so the paper continues across margins and gutters. Effects below Newsprint run on that finished sheet. Compare **Whole page**, **First panel** and **Summary** in the preview, then click **Save filters**.

### Match borders across a batch

Select the comics to process together and turn on **Normalize borders** beside **Filters**. It starts off. The preview and export use Book Maker's method across the entire selection. Each complete frame contributes the median of its four sides. The batch median accounts for the size of the panel on a carousel slide, on a summary or in a print crop. The preview shows how many frames contributed.

Thin strokes grow toward the paper. Heavy strokes are trimmed from the outside only where the outline is clear. Uncertain frames stay untouched. Shared grids keep their original dividers in the summary and book crop. **Full-size pages and uncropped print pages skip border normalization**, even when other effects apply to all exports.

For a missed edge, choose **Edit panels**, adjust the crop and use **Save & regenerate**. Comic Maker measures the corrected edges again and matches them to the saved batch median. The other comics stay in place. Start a new batch to calculate a new median from all saved corrections.

## Auto color

Auto color starts off. This checkout uses [Art Bot](https://github.com/goosnav/art-bot) as a pinned submodule. On another machine, clone Comic Maker with `--recurse-submodules` or run `git submodule update --init vendor/art-bot` before launching. The first color pass installs Art Bot’s separate locked environment with uv. Comic Maker’s usual black-and-white workflow works without the submodule.

1. Turn on **Auto color** beside **Filters**. **Local** uses Art Bot’s offline Color page engine. Select a comic and open **Filters** to see a proof.
2. Read from the Start triangle down to the Finish flag. Drag the grips or use the arrows to change the order. Red Sun uses a bicubic grid before Auto color by default. The widest detected panel sets the scale for the strip. Dithering can run independently. Newsprint starts off and follows Auto color when enabled.
3. **Save filters**, then **Process comics**. Active steps above Auto color affect the entire drawing, including print files and regular slides. Art Bot colors the page once. Steps below Auto color apply to stylized panels and summaries. Ads and extra slides bypass all effects.
4. Use **Edit colors** in the results or **Export history**. Select a layer and swatch, choose **Recolor**, or fix individual pieces with Art Bot’s tools. **Save & update exports** updates only this comic in the original run. If coloring fails, the editor opens the prepared page. Try **Color page** locally or paint by hand. Art Bot’s own **Save** downloads a separate editable `.artbot` project.

For the API version choose **Filters → Auto color → OpenAI (API key)**. Review the estimate and confirm each batch. Enter a key for that batch or launch with `OPENAI_API_KEY` set. Comic Maker keeps the key out of preferences, job history and exports. The strip planner can send panel images, visible lettering, detail crops and an initial color preview to OpenAI. The local engine paints the results. Filter previews, manual edits and automatic restart recovery never start paid requests. An interrupted paid run may need **Retry unfinished** and a new confirmation. Art Bot keeps its usual plan cache and spending ledger under `ARTBOT_HOME` or its default application data folder. A different prepared image can require another plan.

Art Bot accepts pages up to 67,108,864 pixels. Drafts stay in the local `colors` directory under Comic Maker’s app data. Keep the original scan and run folder available to regenerate your exports.

### Card coloring

Enable **Auto color** in deck setup before choosing files. Each drawing is processed separately at up to 2,400 pixels on its longest side. The card template, stats and text fields stay local. A failed drawing stays in the queue for **Retry color**. You can also use **Color card** or **Color remaining** on an existing deck. Skipped cards are excluded from the batch.

**Local** works offline. **Sol** uses an OpenAI plan and local rendering. **Luna** uses the OpenAI agent to produce a single PNG. Both paid modes require confirmation for the selected drawings and reuse matching results from Art Bot’s cache. Enter a key for this batch or set `OPENAI_API_KEY`. A blank key with no environment key only replays saved results.

### Edit colors on a card or comic

- **Regenerate** in the editor rebuilds the automatic layers locally from the source. Try a different preset or palette. Manual corrections survive. **Undo** restores the previous draft.
- **Needs work** runs Art Bot’s **Another pass** on the current draft. Compare the suggested piece with **Current**, then **Apply change** or **Keep current**. Repeat for further changes. If no change is suggested, the draft stays intact. Neither editor command starts a paid request.
- **Bucket** previews a fill. Choose **Apply fill** to keep it. **Brush** paints beneath the lines with the selected color and size. **More** reveals the full toolbars on narrow screens.
- Use **Save to card** or **Save & update exports**. Local and Sol layers travel with the deck. **Edit colors** on a Luna PNG needs the original scan on first edit and builds a local approximation of up to 24 flat colors. Cancel to keep the PNG or use **Paint artwork** for direct corrections. **Remove color** restores the source drawing. Card Maker keeps one previous result for **Undo color** during this session.

## Export modes

- **Full:** per-comic folders, all collection folders, and manifests (the previous layout).
- **Batch:** only the five collection folders: book crops, PNG/TIFF pages, original-format filtered pages, flat social images, and carousel folders.
- **Minimal:** only `all-social-carousels` and `all-full-size-pages`.
- **Selected folders:** choose any combination of filtered pages, carousel folders, summary slides only, book crops, PNG/TIFF pages, or flat social images.

Every mode creates a new numbered run beneath the destination. The selection is remembered for the next batch. Compact modes keep manifests and working files in local app storage, so their exports contain only the selected folders. Editing and retrying use the original batch's mode. Unselected processing stages are skipped. Print enlargement does not affect the original-format filtered pages.

**Selected folders → Summary slides (4:5)** creates `all-social-summaries` with one stylized portrait summary per comic, named after the comic. Each summary uses the selected slide effects and a 2160 × 2700 canvas. A detected square with shared panel borders keeps its original composition. When selected alone, this skips individual slides, ads, caption text files and print exports.

For posting, choose **Selected folders → Social carousel folders**, then drag the child folders from `all-social-carousels` into Drive:

```text
all-social-carousels/
  stylized-carousel-2026-11-02_1032-01/
    image-1.png
    image-2.png
    image-3.png      (ad, if enabled)
    image-4.png      (summary)
    stylized-carousel-2026-11-02_1032-01.txt
```

The caption filename is the exact name of its containing carousel folder plus `.txt`. Slides are numbered without padding or descriptions. For multi-panel comics, the summary comes last, after any ad and extra slides. A single-panel comic uses its first slide as its summary and can end with an ad or extra slides. Caption files are created when a caption source is selected. Existing collected carousels are brought into this format when the app opens.

## Upload carousels to Google Drive

Install [rclone](https://rclone.org/install/) for Drive uploads. On macOS with Homebrew, use `brew install rclone`. Paste your Repurpose folder link into **Google Drive folder link** beside the ad settings and connect your Google account once. The link is saved on this computer. After a batch that includes `all-social-carousels` finishes, click **Upload to Drive** on that batch. The account needs permission to add files to that folder.

Use a Google Desktop OAuth client in Production for this installation. On a new Mac, save its downloaded JSON privately as `~/Library/Application Support/GoosnavComicMaker/drive-client.json` and click **Connect Google Drive**. Reconnect keeps the dedicated client. One authorization is needed per account and installation.

Each carousel becomes a direct subfolder of the linked folder. The app sends its matching caption first, if present, then uploads `image-1.png`, `image-2.png`, and the remaining images in order. It waits for each transfer to finish and checks the order by Drive creation time. The upload includes only the completed social carousel folders and their files.

The app retries temporary Drive errors. If an upload stops, use the same link again to continue. The app checks existing files and continues after slides already present in the correct order. Use a different destination if matching carousel folders contain different or out-of-order files. **View upload log** opens the batch log, which is stored in `drive-uploads/` under local app data.

## Print and social quality

- The processor straightens tilted scans using the top and bottom edges of panel frames before it detects panels or cleans the page. The editor and exports use the same full-resolution, straightened scan.
- **Print** saves the full page and comic-only crop as lossless PNG and TIFF at their native dimensions before optional enlargement. The crop encloses accepted panel boundaries with a small margin.
- **DPI:** preserve source DPI, or use 600 when missing. Optional integer print enlargement increases DPI proportionally, preserving physical print size. It enlarges existing pixels; it cannot reconstruct missing scan detail.
- **Regular carousel:** one 2160 × 2700 slide per panel. Multi-panel comics also get a final summary. For a square two-by-two grid with shared borders, the summary uses a crop of the complete comic. Grids with gutters use the usual layout. High-quality resizing retains fine strokes.
- **Stylized carousel** uses the choices in **Filters** beside Export. Select a scan first to preview the first panel or summary. Click the lettering to see it at 100%, then drag to inspect nearby lines. **Save filters** remembers your choices for future batches. Cancel discards the draft.

Use the **Newsprint** and **Red Sun** checkboxes beside **Filters** to switch either effect on or off. Newsprint is disabled on a fresh installation.

**Sunday comics** is the default newsprint finish. Pressure varies the ink spread along the edges of each stroke. **Fine print** uses smaller fibers and sharper ink edges. **Daily newsprint** simulates ink soaking along longer fibers, with occasional dry spots. Each uses a separate texture assembled from small blank paper samples in the three reference images. The app varies the placement by slide and batch. Retries reuse the saved placement. Each slide uses one continuous crop. The textures are sized for 2160 × 2700 exports. Enlarging a slide also enlarges its fibers and adds no new paper detail.

- **Neutral (color bleed only)** keeps the paper and solid ink grayscale. **Warm paper** adds a light cream tint.
- **Paper grain** adjusts texture strength. **Color bleed** adjusts the offset around the ink.
- **Bleed saturation** controls edge color from 0% to 300%. On all three new finishes the paper tone stays fixed.

**Earlier finishes** includes Scanned newsprint, Newspaper and Original. Choose Warm paper to reproduce their earlier appearance, including whole-image saturation. Existing batches retain their original settings. Saved Scanned newsprint and Newspaper preferences switch to Sunday comics with neutral paper on upgrade.

The earlier Scanned newsprint texture combines blank areas of a [Library of Congress newspaper scan](https://tile.loc.gov/storage-services/service/sgp/sgpbatches/batch_dlc_delancey_ver02/data/sn84024350/print2436/1896102601/0390.pdf) with fibers from [ambientCG Paper 006](https://ambientcg.com/view?id=Paper006) ([CC0](https://docs.ambientcg.com/license/)).

**Red Sun pixel grid** is on by default and can be combined with Newsprint. The panel and summary widths start at 512 and 1024 pixels per panel. Leave either blank for native resolution. For a whole-page grid the widest panel sets the scale.

**Dithering** starts off. **Ordered** uses a repeating dot pattern. **Floyd–Steinberg** distributes dots across neighboring pixels. Adjust **Dither strength** from 0% to 100% or uncheck **Dithering** to keep the method and strength for later. Dithering immediately after Red Sun acts on the reduced pixels. It also works independently and can dither a color palette.

**Use captions as image filenames** draws one random line per comic for the selected image collections. For example, a line of “Happy Friday!” produces “Happy Friday!.png” in the summaries folder. The app removes unsafe filename characters, shortens long lines and uses distinct names before adding (2), (3) and so on. Flat social images include a slide number. Retries keep the same choice. Source scans and numbered carousel filenames stay unchanged.

**Caption lines:** pick a .txt file on the main screen (remembered between launches). Each stylized carousel folder gets a `<carousel-folder-name>.txt` holding one randomly chosen non-blank line from it. Stylized folders are named `stylized-carousel-<date>_<time>-<NN>`; NN is the comic's position in the run. Leave the field blank to skip captions.

**Ad slide:** tick *Include an ad after the panels* and choose a folder of images (png, jpg, tif, bmp, webp, gif). One random image per comic is saved as `image-N.png` after the last panel. Multi-panel comics place the summary after the ad. It applies to the stylized carousel only. Non-PNG images are converted to PNG; PNGs are copied unchanged.

**Extra slides** default to *None*. Choose *Selected images* to add up to five CTA or other images across folders. Use *Move earlier* to set their posting order. Choose *Random from folder* to draw one to five distinct images per comic. Extra slides follow the panels and optional ad in the stylized carousel, before the multi-panel summary. The app remembers the selection between launches.

`all-social-carousels` holds a complete copy of every stylized folder (slides, ad, caption) so you can drag them all at once.

**Settings** contains print enlargement and filename filtering.

Inputs are limited to 85 megapixels. Enlarged print outputs have a separate 200-megapixel limit. Oversized enlargement is rejected before a run starts. The supplied 6602 × 5088 scans support 2× print enlargement.

## Edit panels

Open **Edit panels** on an imported comic or a completed result. Saved boundaries load immediately. The editor uses full-resolution coordinates in the deskewed scan.

- **Select** is the default. Drag a panel body to move it. Drag a handle to resize it. A temporary magnifier shows the scan pixels and the crop boundary while you drag an edge or draw a panel.
- Use **Add panel** to draw a new region. Delete and reorder panels with the sidebar controls.
- Use **Fit**, **100%**, **Zoom to panel**, and **Pan**. Hold Space to pan or Ctrl/Cmd while scrolling to zoom.
- Arrow keys nudge one source pixel; Shift + arrow nudges ten. Delete/Backspace deletes the selected panel. Ctrl/Cmd + Z undoes; Ctrl/Cmd + Shift + Z or Y redoes.
- The summary sits beside the scan on desktop and below it on narrow screens. It updates when you finish a boundary or reading-order edit. Crop, regular, stylized, and summary previews reuse the cleaned scan.
- **Save boundaries** commits corrections. **Cancel**, Close, and Escape discard unsaved edits. **Restore automatic detection** changes the draft.
- **Save & regenerate** updates only that comic in its existing run. A boundary-only correction leaves full-page print masters unchanged, replaces affected outputs, removes obsolete slides, and refreshes collected social copies. On an imported comic, **Save & process** starts a new run.

Frame editing changes crop regions. It does not redraw visible border lines. Corrections are tied to source content and coordinate version; a changed source invalidates them.

## Full export folders

```text
comic-maker-run-001/
  Comic A/
    print/
      full-page.png
      full-page.tif
      comic.png
      comic.tif
    regular-carousel/
      image-1.png
      image-2.png
      image-3.png
    stylized-carousel-2026-10-17_1032-01/
      image-1.png
      image-2.png
      image-3.png            (only with the ad toggle)
      image-4.png
      stylized-carousel-2026-10-17_1032-01.txt (only with a caption file)
    manifest.json
  Comic A-2/
    ...
  all-book-prints/
    Comic A--comic.png
    Comic A--comic.tif
    Comic A-2--comic.png
    Comic A-2--comic.tif
  all-processed-pages/
    Comic A--full-page.png
    Comic A--full-page.tif
    Comic A-2--full-page.png
    Comic A-2--full-page.tif
  all-full-size-pages/
    Comic A.tiff            (same format as its source scan)
    Comic A-2.jpg
  all-social/
    Comic A--stylized-carousel--image-1.png
    Comic A--stylized-carousel--image-2.png
    Comic A--stylized-carousel--image-3.png
    ...
  all-social-carousels/
    stylized-carousel-2026-10-17_1032-01/   (full copy of each comic's folder)
    stylized-carousel-2026-10-17_1032-02/
  batch-<id>.json
```

`all-full-size-pages` contains one cleaned, uncropped page per comic in its original image format and native pixel dimensions, regardless of print enlargement. Source DPI is retained where the format supports it (600 DPI if missing). JPEG sources use maximum-quality JPEG output. Existing runs fill this folder from their saved full-page print masters when the app opens, if the batch includes this collection.

`all-book-prints` collects the cleaned comic-only crops; `all-processed-pages` collects the cleaned full scans. Both contain byte-identical PNG and TIFF copies, retaining print dimensions and DPI. Completed print stages are collected even if a later carousel stage fails. Regeneration refreshes the affected copies; restarting or retrying also repairs missing copies. Opening the app fills in missing collections for existing version 2 runs from saved exports.

Multi-panel carousels include one summary in each version. A single-panel carousel uses the panel slide as its summary. `all-social` contains byte-identical copies of only the stylized slides and summaries. Regular slides stay in each comic’s `regular-carousel` folder. Prefixes distinguish comics; numbers preserve reading order. Duplicate comic names receive deterministic suffixes. Marked export folders are excluded from recursive discovery.

Manifests and recipes use version 2, with completed stages and output hashes. Replacement files are prepared before successful exports are replaced. Older exports remain untouched and accessible through history. Saved cleanup preferences migrate. Obsolete AI preferences cannot activate Auto color.

## Local state and CLI

Settings, correction records, previews, and SQLite batch history live outside the repository:

- macOS: `~/Library/Application Support/GoosnavComicMaker`
- Windows: `%LOCALAPPDATA%/GoosnavComicMaker`
- Linux: `$XDG_DATA_HOME/GoosnavComicMaker` or `~/.local/share/GoosnavComicMaker`

Set `COMIC_MAKER_DATA` for isolated work. The server binds to loopback and checks Host, Origin, and a session token for mutations. Sibling apps are reference sources, not runtime dependencies.

```sh
./run.sh batch "/path/to/scans" --out "/path/to/exports" --json
./run.sh batch "/path/to/scans" --out "/path/to/exports" --pattern '*raw*'
./run.sh batch "/path/to/scans" --out "/path/to/exports" --settings settings.json
```

For a finished color page with only newsprint on every export, use `{"pencil_to_ink": false, "pixel_grid": false, "newsprint": true, "filter_all": true}`. Add `"dither": "floyd", "dither_strength": 50` for a half-strength screen.

Set `"normalize_borders": true` to match borders across the files in one batch command.

For local color, add `"auto_color": true` to the settings JSON. The default `filter_order` is `["pixel_grid", "dither", "color", "newsprint"]`. Set `"color_mode": "api"` to use the strip planner. Paid CLI requests require both `OPENAI_API_KEY` and an explicit `--allow-paid-color` for that batch. Without that flag the API mode can only replay a saved plan.

GUI and CLI share the same processing service. CLI runs create new numbered folders; automatic restart recovery belongs to the GUI queue. Exit code 0 means all images completed; 2 means missing inputs or incomplete results.

## Verification

Run `./verify.sh` for processing, metadata, recovery, HTTP, CLI, and shutdown checks. Run `PYTHONPATH=app/src uv run --locked --with playwright python tests/browser_edges.py` with Chrome to check filters, Art Bot editing, the panel editor and downloads. See `VERIFICATION.md` for the executed checks and visual inspection record.

For Book Maker, run `node --test tests/book_*.mjs` to check drawing detection, ink, shuffling, deletion and page layout. Run `PYTHONPATH=app/src uv run --locked --with playwright python tests/browser_book_selection.py` with Chrome to check drawing controls, ink processing, project recovery and download fallback. To run the same checks in WebKit, install it once with `uv run --locked --with playwright python -m playwright install webkit` and append `--webkit` to the browser test command.

Comic Maker’s detector targets mostly rectangular bordered comics. Use one image per comic and split animated images and multi-page TIFFs before import. PDF and PSD inputs are not supported.

### Border detection and existing exports (0.2.1)

Detection now prefers the complete outside frame over table edges, walls, speech
bubbles, and other rectangles inside the drawing. Duplicate measurements of one
border no longer count as separate panels. A page is split only where independent
frames have a paper gutter that also opens through the surrounding border. Thin
gutters and slightly uneven borders are supported; crop expansion stops before a
neighboring panel. Crop coordinates round outward when restored to full resolution.

If most of one edge is missing, three aligned sides can recover the outer extent
of an otherwise verified frame. These estimates are flagged for review. A shared
divider without a paper gutter may remain one complete crop; use the frame editor
to split it explicitly. The detector does not redraw or invent missing artwork.

Pull the update and relaunch the app. New imports and regenerated comics use the
updated detector; cached automatic previews are refreshed. Previously saved manual
boundaries remain in place. For a manually corrected comic, use **Restore automatic
detection**, then **Save & regenerate**, to adopt the new boundaries. Existing PNGs,
TIFFs, and posted carousels change only when you regenerate/re-export them.

The interface uses Goosnav Center’s Fieldwork styles, icons and Screen fonts. See [font credits](app/static/fonts/README.txt) and [license](app/static/fonts/LICENSE.txt).
