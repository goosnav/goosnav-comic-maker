# Center browser tools

These are the standalone Card Maker and Book Maker modules from [Goosnav Center d463125](https://github.com/goosnav/goosnav-center/tree/d4631259fde81351cf380b60df3ca5fdffe15af2). Comic Maker serves this subset directly. No separate Center checkout, npm install, Node process or hosted website is needed at runtime.

The two index files follow Center’s `tools/package-cards.mjs` and `tools/package-book.mjs`. The panels share Comic Maker’s Fieldwork CSS and fonts. Each panel has its own document, controls and browser draft. The parent retains both documents across switches.

For an upstream refresh, compare the import graphs of `src/cards/standalone.js` and `src/book/standalone.js` against this snapshot. Keep the relative imports for the bundled libraries and the Card Maker additions in `coloring.js`, `studio.js`, `view.js`, `drawing-ink.js`, `queue.js`, `queue-view.js`, `project.js` and `card-color.css`. The parent owns consent and the editor dialog. Card Maker stores the composite and optional Art Bot project alongside the deck’s existing attachments.

Preserve Book Maker’s session placeholder in `book/index.html`. The local launcher supplies the token for `src/book/downloads.js` to save PDFs and editable projects in Downloads. Book Maker also uses the shared drawing editor and ink renderer to process scan colors before applying paint edits.

The card artwork, sample and Goosnav typefaces are Goosnav assets. The browser libraries are fflate 0.8.3 and the UTIF module from Three.js 0.186.1. See `lib/LICENSE-fflate.txt`, `lib/LICENSE-three.txt`, `book/NOTICE.txt` for Liberation Serif and `../static/fonts/LICENSE.txt` for Fieldwork Screen.
