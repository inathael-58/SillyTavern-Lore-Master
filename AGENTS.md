# Lore Master — handoff for coding agents

Repo `inathael-58/SillyTavern-Lore-Master` (public) · SillyTavern extension · version **0.16.0** · default branch `main` · handoff updated 2026-12-21.

The README is the user guide (Thai). This file is for whoever changes the code.

## What it does

Mobile-first lorebook manager beside (or instead of) ST's World Info panel, with Thai explanations: books & entries editor, 'ตรวจ & รวม' (import from other sites, merge, find misfires, fix, test), per-turn entry cap, emergency brake, AI tools (Thai keys, glossary, shorten, translate, categorize), backups.

## Where its data lives

Own settings in extension settings (prefs.js). IndexedDB: book backups before overwrite and entry text before AI rewrites (backup.js); cache of Thai spellings per name (cache.js).

## Talks to

`globalThis.LoreMaster` (Lore Lens calls `LoreMaster.openEntry`). Reads `globalThis.LoreLens` stats (`apiVersion >= 1` or `history()` fallback) via `lens.js` and listens to `lorelens:updated`. AI calls use an ordered API list like Memory Hub: `'main'` (ST's current API) or Connection Manager profile ids, falling back to the next on failure.

## Files

- `README.md` (387 lines) — User guide (Thai).
- `ai.js` (133 lines) — Lore Master — calling a model, with an ordered list of APIs (like Memory Hub): 'main' (SillyTavern's current API) or Connection Manager profile ids. When one fails,…
- `backup.js` (36 lines) — Lore Master — backups kept in this browser (IndexedDB): whole books before they are overwritten, and entry contents before an AI rewrite.
- `brake-probability.diff` (183 lines) — Leftover patch; see Watch out.
- `cache.js` (60 lines) — Lore Master — remembers the Thai spellings the AI gave for each name (IndexedDB, this browser), so a name is never asked twice: not when asking again, not for another…
- `diagnostics.js` (161 lines) — Shared file (same in every repo). Copy whole; never edit here only.
- `doctor.js` — ตรวจ & รวม screen.
- `editor.js` — Lore Master — the lorebook editor: library (all books) → one book (entries) → one entry. Replaces SillyTavern's World Info panel, built for phones first.
- `index.js` — Lore Master — SillyTavern extension A mobile-first lorebook manager next to SillyTavern's World Info panel (or, if chosen in Settings, in place of it): • Books: every…
- `lens.js` — Read-only bridge adapter for `globalThis.LoreLens` stats with cache and legacy `history()` fallback.
- `lib.js` — Lore Master — pure logic (no DOM, no SillyTavern imports), so it can be tested in Node. • read lorebooks from other sites (JanitorAI export, character_book / V2 card,…
- `look.js` (438 lines) — Lore Master — how the entry points look (idea from Chat Browser's launcher look): • the floating button: shape (or a mask such as a hexagon, shield or heart, or no shape…
- `manifest.json` (13 lines) — ST extension manifest.
- `night-palette.js` (53 lines) — Shared file (same in every repo). Copy whole; never edit here only.
- `organize.js` — Lore Master — AI organiser: sort a book's entries into categories and give them short, tidy titles. 1. plan one request with every title: the AI picks 4–12 categories…
- `package.json` (6 lines)
- `prefs.js` (66 lines) — Lore Master — this extension's own settings (stored in SillyTavern's extension settings).
- `settingsview.js` (334 lines) — Lore Master — settings screen: SillyTavern's global World Info settings (in plain Thai) and Lore Master's own options.
- `store.js` (408 lines) — **The only file that reads/writes ST lorebook data.** Views never call ST directly.
- `style.css` — Lore Master — follows the SillyTavern theme through its variables, with optional light / dark schemes. Mobile first: a full-screen app with a bottom bar; a centred…
- `test/lib.test.mjs` — tests
- `theme-palette.js` (247 lines) — Shared file (same in every repo). Copy whole; never edit here only.
- `ui.js` (251 lines) — Lore Master — small UI toolkit shared by the views: action registry, dialogs, sheets.
- `update.js` — Update a book from a newer file (entries paired by title, then text, then keys).

## Build, test, release

- Tests: `npm test` (runs `node --test test/*.test.mjs`). Run before every commit.
- Release: bump `manifest.json` version **and** `const VERSION` in `index.js` together.

## Watch out

- `brake-probability.diff` at the root is a leftover patch from Nov 11. It no longer applies to the current code. Don't apply it blindly; ask the owner whether the idea is still wanted.
- The owner wants to edit functions by hand: keep functions small and comments clear, and say which file a change lives in.

## Latest changes (newest first)

- 2026-12-05 Keep a tapped chip under the finger when the list re-draws (0.13.1)
- 2026-12-05 Update a book in place from a newer file of it (0.13.0)
- 2026-11-22 Import a lorebook to use it, not to fix it (0.12.2)
- 2026-11-22 Importing a lorebook no longer goes silent on phones (0.12.1)
- 2026-11-19 Night-friendly dark mode and a one-tap scheme button on the header (0.12.0)
- 2026-11-18 ST's World Info button can open Lore Master on hold or on tap (0.11.0)

---

## Rules shared by every inathael-58 SillyTavern extension

These repos were built as one family. The same rules hold in all of them.

### Who uses this and where
- Owner: Kitima (GitHub `inathael-58`), Thai. User-facing text (UI labels, toasts, README) is **Thai**; code comments and commit messages are **English**.
- Runs on **hosted SillyTavern** (a VPS the owner cannot configure: no server plugins, no config changes) and **TauriTavern** (native SillyTavern port) on iPhone and iPad. Phones are the main screen. Every iPhone browser is WebKit, so test assumptions against iOS Safari, not desktop Chrome.
- Installed through SillyTavern → Extensions → Install extension → repo URL. Anything that needs a server plugin is not an option.

### Workflow
- Work on a branch, open a PR, merge into the default branch. Past branches are named `claude/<name>`; use any name you like.
- Commit messages: one English line in the imperative, with the new version in parentheses when it is a release, e.g. `Keep the tray under Quick Dock's z-index (1.6.4)`.
- Change only what the task asks. Do not rewrite or reformat whole files; these files are tuned by hand and a rewrite loses fixes that are not obvious from the code.

### Versions (this has broken several times)
- A release bumps **both** `manifest.json` → `"version"` **and** `const VERSION` in the code (see the repo section for which file). The update toast compares the two; if they differ it loops forever ("tap to load the new version" never goes away).
- After editing `manifest.json`, check it still parses (`node -e "JSON.parse(require('fs').readFileSync('manifest.json'))"`). A commit once left it empty and the extension stopped loading.

### Shared files: copy whole, never edit in one repo only
These files are identical across repos. Never patch them locally. If one must change, bump its version constant and copy the same file to every repo that has it.
- `theme-palette.js` (`PALETTE_VERSION 4`): readable, opaque colors computed from the user's theme.
- `float-colors.js`: adaptive colors for floating buttons.
- `night-palette.js` (`NIGHT_VERSION 1`): dark-room night mode.
- `diagnostics.js`: on-screen Diagnose button (phones have no console).

### Code layout
- Pure logic lives in `lib.js` / `core.js` / `engine.js` with **no DOM and no SillyTavern imports**, so it runs under `node --test`. Keep it that way: put new logic there and test it.
- Run the tests before every commit when the repo has them (`npm test` or `node --test …`, see the repo section).
- Prefer `SillyTavern.getContext()` over importing ST's internal modules (`../../../script.js` etc.); internal imports break when ST updates.
- Each extension exposes itself on `globalThis.<Name>` and some talk to each other (see "Talks to"). Do not rename those globals, events or element ids.

### Phone UI rules (each one cost a release)
- **No `transform` on `position: fixed` elements.** ST puts a 3D perspective on `<html>`; WebKit then draws fixed layers wrongly. Place floating buttons in px from `visualViewport`.
- Size full-screen layers with `100vh` then `100dvh`, never `height: 100%` or `top:0; bottom:0` (can be 0px tall on iPhone).
- Open panels from `click`, not `pointerup`/`touchend` (the same tap otherwise closes it). Let the backdrop ignore clicks for ~450 ms after opening.
- Un-hide the panel first, then render, and catch render errors so they show on screen.
- Settings panel (Extensions tab): long dropdown options and unbroken Thai text widen the whole column on iPhone. Constrain width (`min-width: 0`, `max-width: 100%`, `overflow-wrap: anywhere`) and test at 375 px.
- Respect Reduced Motion, but keep busy spinners turning (slower).

### Look: one visual system
- Information panels are **opaque**; floating buttons may stay translucent.
- Contrast floor on panels: text 4.5:1; icons, accent borders, state colors 3:1. Take colors from the palette variables, never literal hex.
- One accent per extension. One grey family. At most four border radii, defined once as tokens on `:root`.
- Icons are Font Awesome classes (ST already loads them), not emoji. No decorative gradients, glow, sparkles or confetti on extension chrome.
- Old code breaks some of these; apply them to what you touch, don't mass-rewrite.

Full guides are in the `skills/` folder of the handoff pack: `sillytavern-extension-overlays`, `sillytavern-extension-settings-ui`, `sillytavern-theme-colors`. Read the matching one before UI work.

### Thai text
- When writing Thai text that a chat model will read (prompts, greetings), put no space before or after names or `{{user}}`; models copy the spacing.
- Thai has no word spaces. Word splitting uses `Intl.Segmenter('th')`. Keep this in mind for search, keyword matching and line wrapping.

## Efficient Execution & Token Budget
- **Targeted Reads:** Read only files directly relevant to the task. Avoid broad codebase scans when target files are known.
- **No Redundant Reads:** Do not reread an already-inspected file unless it was modified, new evidence requires it, or prior details were lost after context compaction.
- **No Loop Verification:** Reuse findings from previous reads and tool outputs. Do not repeatedly summarize, re-plan, or re-verify established facts.
- **Strict Subagent & Browser Policy:** Never spawn subagents, browser agents, or Playwright unless explicitly requested or strictly required for the task.
- **Scoped Testing:** Run only tests directly related to the changed files or functions (e.g., skip full test suites for CSS/UI tweaks).
- **Stop When Done:** Make focused edits, verify once, then stop immediately and report. If blocked, state the exact blocker instead of repeating the same checks.
