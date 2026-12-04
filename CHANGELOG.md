# Changelog

## Unreleased: a calm review loop

- The focus view is a review workspace: one state, one primary button (Send, Next state, Approve), a small toolbar (pin, draw, ask).
- Notes rest as numbered pins. A click opens the note beside its pin; the side panel lists them.
- Claude answers every mark (`job.mjs done --replies`): Answered, Changed, Kept or Didn't change. The author can reply back, or accept a "Didn't change".
- A job that changes a mock makes a new version. Older versions open read-only from the chips under the mock.
- States can be approved; the board shows how far the review is.
- A past version can be compared with the latest either side of a handle, and restored (it becomes the newest version).
- When every state is approved, "What was decided" lists each answered note as an editable sentence, or leaves it for the build; Export the spec starts there.
- The export carries each state's older versions, approvals and decisions.
- Not yet: questions Claude raises itself in "Still open", an answer to an Ask beyond the activity summary. See `docs/design/calm-review-loop/spec.md`.

## 0.5.0 (2026-11-15): components, a vertical board, removal flags

- **A component library.** Mocks are composed from shared components, `components/<name>.html` in the project, included with `<ddd-component name="…" …>`. The server (and export) put them in place before the page loads; attributes adapt each use (`{{attr}}`, `{{attr|default}}`, `{{attr=value:text}}`, `{{children}}`), components nest, and a missing one shows as a red box. The skill writes the library before the screens, with a **Component library** flow on the board to see and mark each component. A mark on a component is tagged with it; its job's pack says to fix the component, not the mock, and the job holds every screen that uses it. Packs list the library and who uses what; `board.mjs <project> components` prints it; a component change reloads the frames that show it. `ddd.mjs init` creates `components/`.
- **The board scrolls down, not sideways.** A flow's screens stack one under another (a screen's states still run left to right), flow titles are larger, and a screen's title stays in view while its states scroll.
- **Ask about one screen** from the board: each screen has "Ask about this screen…", beside each flow's "Ask about this flow…".
- **Flag for removal.** A trash button on a state (and **Remove screen** on a screen, and both in the focus view's panel) flags what you don't need: the frame is striped "Flagged for removal" until you send, and the worker removes it from the board and deletes its files. Press again to take the flag back. It's a mark with shape `remove`.

## 0.4.1 (2026-11-10): the full-screen marks panel

- **Full screen:** the single note card is now a panel of every mark on the state, beside the toolbar: write, edit or delete each note before sending. It no longer stays open: it folds into the toolbar when you're done (Enter, its ×, Esc, or clicking elsewhere), and the toolbar's note button, with the count of marks on the state, shows it again.
- A mark's delete button is a trash can (in the side panel too), so it isn't mistaken for the × that closes the marks panel.

## 0.4.0 (2026-11-10): full screen, export from the board

- **Full screen in the focus view.** **F** (or the button beside the zoom) hides the top bar, sidebar, tool rail, strip and panel and fits the state to the window, which matters most for desktop states. A floating vertical toolbar, docked on the left, keeps marking up possible: the tools, Send to Claude with the count to send, and Exit. Drag it anywhere by its grip (it remembers where), double-click to dock it; the selected mark's note opens as a card beside it.
- **Export from the board.** The Export popover is a request box prefilled with "export the spec" that you can extend ("…and break the work into epics and stories") and send. It becomes an `export` job (`POST /api/ask` with `scope: "export"`), which covers no screen and runs alongside other jobs; its context pack says how to run `export.mjs`, write `spec.md`, and anything else asked for as its own file. The listener prints `export job <id>: …`, Activity lists it, and the pill says "Exporting the spec".
- A mark just drawn stays selected (the click ending the drag no longer deselects it).

## 0.3.0 (2026-11-09): devices

- **Not just phones.** A project is designed for a device: `phone` (390×844), `tablet` (820×1180), `laptop` (1280×800), `desktop` (1440×900) or any `WxH`. `ddd.mjs init --device`, `ddd.mjs set-device`; `board.mjs add-screen|add-state|update --device` gives a screen or a state its own (`inherit` drops it), so one board can hold a responsive design. A state's device beats its screen's, which beats the project's; projects from before keep the phone. `lib/devices.mjs` resolves it for everything.
- **Board:** frames are sized to each state's device, with a chrome to match (a phone, a tablet, a browser window with the state's title in its address bar, a plain frame), and scaled so wide frames sit tidily beside phones. The focus view fits any size and zooms (Fit, −, +, 100%), marks work at any size and scale, and the device is shown beside the zoom. Captions and the sidebar show a device when it isn't the project's.
- **Desktop kit:** `kit/desktop.css` (app shell, page header, grids, KPIs, tables, forms, toggles, tabs, toolbar and filters, menus, dialogs, toasts, split view, `.hover` states, responsive rules) on the same theme variables, with `kit/example-desktop.html`. Templates per device: `templates/mock-desktop.html`, `templates/mock-tablet.html`.
- **Everything else follows the device:** `shoot.mjs` renders each state at its viewport; the exported board shows the right frames and the spec skeleton names each state's device; context packs give every state's device, size and template; the skill picks the device from the product and `authoring.md` covers desktop layouts, density, hover states and responsive pairs.

## 0.2.0 (2026-11-09): renamed, public

- **Renamed** from design-first-spec to **design-driven-development**: plugin, marketplace, skill and `/design-driven-development`, server identity (`/api/health`), listener lines, page titles and docs. The CLI is `scripts/ddd.mjs`; `scripts/dfs.mjs` stays as a shim.
- **Project home** is `~/.design-driven-development/` (`DDD_HOME` overrides it). `~/.design-first-spec/` is still used while the new folder doesn't exist, with a one-time note on how to move it. `DFS_*` environment variables are read when the `DDD_*` ones aren't set, and a server started under the old name is recognised.
- **Export** goes to `<repo>/docs/design/<slug>/` (was `docs/design-first-specs/<slug>/`).
- **Screenshots**: `playwright-core` is an optionalDependency (`DDD_PLAYWRIGHT` points at another copy); without it, PNGs are skipped with the commands that install it. Any Chromium in playwright's cache (macOS, Linux, Windows) or a system Chrome is used when the matching one is missing. No machine-specific paths.
- The `/design-driven-development` command is now the skill itself (plugin skills are invocable by name), not a separate command file.
- The kit's stand-in keyboard is QWERTY by default (`data-layout="azerty"` for French); kit samples use a fictional cast.
- Public packaging: MIT license, README with screenshots, CI on Node 18 and 22 (ubuntu, macOS).

## 0.1.0

- First version as design-first-spec: board server, listener and jobs, board UI with drawing tools, sidebar, whole-app and flow requests with exclusive jobs, project `theme.css`, mock kit, export with a `spec.md` skeleton, the skill and its authoring guide.
