# Companion Dashboard Redesign

Files: `companion/src/app/ui.html` (shell), `companion/src/app/ui/ui.css`,
`companion/src/app/ui/app.js` (rendering in `renderStatus()` and friends) and
`companion/src/app/ui/i18n/` (window texts).
The window is native on both platforms: Windows runs a small WebView2 host
(`windows/Host.cs`, §8), macOS a Swift `NSWindow` (`macos/App.swift`); both
open at 1280×720 and remember the size the user leaves them. `system.js →
openWindow` keeps a four-line fallback to `msedge --app=<url>
--window-size=1280,720` for machines without the WebView2 runtime. Geometry
on that path is Edge's business — the flag is ignored whenever the launch
joins an already-running Edge (verified on real Edge) — and is deliberately
not worked around: the fallback is never meant to be the everyday window.
(Early builds used the Edge window as the primary and tried to force sizing
first with a dedicated `--user-data-dir` — reverted, a fresh Edge profile
auto-signs in with the device's Microsoft account — then with page-side
`resizeTo`, removed together with §8.)

## 1. The core problem

The dashboard puts four different jobs on one scrolling page:

- monitoring (is everything working?)
- reading (what did the companion answer?)
- configuring (AI, search, delivery, updates, autostart…)
- recovering (fix a problem, re-run setup, uninstall)

Because all four share one column, every job pays for the others: reading
your answers means scrolling past settings; checking status means wading
through banners. The section headings ("Needed to play", "The AI's
answers", "Other actions") narrate instead of labeling, and the same status
is drawn three times (top pill, banner, per-row badges) without ever being
one readable thing.

## 2. Structure: a navigation shell with three views

Replace the single page with the standard desktop-app shell: a fixed left
navigation column, a content area that swaps between three short views. No
view is tall enough to need more than a screen or two of scrolling.

```
┌──────────────────────────────────────────────────────────────────────┐
│ Forever AI Companion v1.4.2                            ● Running     │  top bar
├──────────────┬───────────────────────────────────────────────────────┤
│ Status       │                                                       │
│ History      │              content of selected view                 │
│ Settings     │                                                       │
│              │                                                       │
│              │                                                       │
└──────────────┴───────────────────────────────────────────────────────┘
  nav (200px)                       content area
```

- **Status** — the glance page: a connection table and recent activity.
- **History** — the full chat log, as master–detail.
- **Settings** — everything configurable, grouped into standard
  settings categories.

The wizard stays as the guided first-run flow; after that everything is
editable directly in the views (see §5 and §7).

## 3. View: Status (default)

Instead of banners and narrative cards, one status **table** — the format
users already read in system trays, router pages and SaaS consoles. Every
service gets a row: name, state, and the one action that applies. The
"needed to play" idea disappears; the table simply lists the components,
and a broken row is obvious without being announced.

```
Status
──────────────────────────────────────────────────────────────
Component        State                     Action
Game             D:\World of Warcraft      Change
Add-on           Installed · v1.4.2        Reinstall
AI provider      Claude · Sonnet           Change
Transfer         TTS voice · last: voice   Switch
──────────────────────────────────────────────────────────────

Issues                                  ⚠ 1
  TTS voice is not working — questions are using the
  on-screen line.                       [Fix voice]

Activity                                        View all →
  12m  Fizzi   "Which dungeon should I do now?"   Thinking…
  1h   Rizzik  "Gear for my Frost mage"           answered · 4 turns
  2h   Fizzi   "What drops this weapon?"          answered
```

Rules:

- **Issues section appears only when something is wrong** and carries the
  fix actions that today's banners and channel-row buttons hold. When all
  rows are green the section is absent — no green celebration card.
- The top-bar pill stays; it is the honest single indicator. Row states in
  the table are its detail.
- **Activity** lists the latest 3–5 conversations with state (thinking /
  answered / error); "View all" goes to History. This is what replaces the
  feed at the bottom of the old page — a preview, not the archive.
- A pending question updates its Activity line live (same data the feed
  draws today).

## 4. View: History

Master–detail, the standard pattern for logs (mail clients, browser
devtools consoles):

```
History                                     [Search]
───────────────┬──────────────────────────────────────────
Fizzi          │  "Which dungeon should I do now?"  12m · 4.2k tokens
 Where to go…  │  ─────────────────────────────────────────
  2 · 12m      │  Thought for 4s · tool: gear
Rizzik         │  <full answer, markdown, wrapped>
 Gear for my…  │
  4 · 1h       │  "What should I craft…"   1h · 2.1k tokens
What drops…    │  ─────────────────────────────────────────
  1 · 2h       │  <answer…>
               │
```

Left pane: conversations (persona/chat, title from last question, turn
count, time). Right pane: selected conversation, turns oldest→newest,
answers shown in full — the "Show whole answer" clamp disappears because
detail view has room. Search filters questions and answers.

## 5. View: Settings

Two-pane settings (category list + panel), the layout of Obsidian,
Blender, VS Code. Headings are nouns, not sentences; "Needed to play",
"The AI's answers", "Other actions" all go away.

```
Settings
─────────────┬─────────────────────────────────────────────
AI           │  AI provider
Answers      │  ┌────────────────────────────────────────┐
Transfer     │  │ My Claude subscription          [ ▾ ] │  grouped dropdown:
General      │  │ Install Claude Code   [Install]       │  every provider
About        │  │ Sign in with your Claude account      │  with its saved
             │  │   [Sign in]                           │  state (key
             │  │ ▸ Get your key / run-your-server help │  ••••42, signed
             │  └────────────────────────────────────────┘  in, missing…)
             │  Model          ◉ Sonnet  ○ Opus …
             │  How much it thinks  ◉ Quick ○ Balanced ○ Deep
             │  Capabilities   Search the internet [●]
             │                   Character data tools  [○]
             │  [ Save and test ]  ✓ answered in 3.1s
```

The AI panel is deliberately *not* the wizard's step. The wizard keeps the
guided provider cards and the numbered checklist; Settings re-renders the
same form data (`aiForm()` returns tagged fields, `aiSettingsView()` lays
them out) as configuration: provider choice is one grouped `<select>` whose
options carry each provider's saved state, settings are plain label/control
rows, tutorial steps ("get your key", run-your-server notes) sit behind one
`<details>` disclosure, and the capability switches always render — dimmed
with "Not available with {provider}" when the current provider lacks them —
so the page keeps one shape across all eight providers. The web/tools
switches left Settings ▸ Answers; guide and notes stayed.

Category contents:

| Category | Contains (all existing controls) |
|---|---|
| **AI** | provider dropdown (grouped: subscriptions / API keys / local & advanced, each option showing its saved state), the selected provider's rows (CLI install/login, API key with a how-to disclosure, endpoint + address, model name), model and thinking-level pickers, always-visible web-search and character-data switches, "Save and test" with the result |
| **Answers** | guide + check-updates, notes folder |
| **Transfer** | question delivery: TTS voice / on-screen line radio, install/fix voice, screen-recording permission state |
| **General** | open at Windows startup, when-closing-window dropdown, updates (channel + check now + "update now" when available) |
| **About** | version, GitHub links, re-run setup wizard, close app; **Uninstall** last, inside a separated danger section with its own heading (confirm dialog unchanged) |

Panel controls use one aligned label/control column; toggles, selects and
buttons are the ones already in the CSS. No new visual language, no cards
inside panels — sections separated by a heading and a rule.

The update-available and voice-migration prompts stop being banners:
Status lists them under Issues with their action buttons; General shows
the update state when the user goes looking.

## 6. Where every current element goes

| Current element | New location |
|---|---|
| Top bar (logo, name, version, pill) | unchanged, spans full width |
| Wizard (entire setup flow) | unchanged flow, entered on first run or from Settings ▸ About ▸ "Run setup" (the single re-entry button) |
| "Everything is working" / "Something needs setting up" banner | removed; absence of an Issues section *is* "working" |
| "Version available" banner | Status ▸ Issues with Update action; also visible in Settings ▸ General |
| "Update the TTS voice" banner | Status ▸ Issues with Update action |
| "3 of 4 ready" count | removed; the status table shows per-component state directly |
| Needed to play section (Game/Add-on/AI/Transfer rows) | Status ▸ table |
| Recent questions chat drawers | History view (master–detail); Status ▸ Activity shows latest few |
| The AI's answers toggles/guide/notes | toggles → Settings ▸ AI (Capabilities); guide + notes stay in Settings ▸ Answers |
| The app (updates, autostart, close behavior) | Settings ▸ General |
| Run setup again / Close the app | Settings ▸ About |
| Uninstall | Settings ▸ About, danger section, confirm unchanged |
| Footer hint line | Status, bottom, small text — or removed entirely (the tray tooltip can carry it) |

## 7. Implementation shape (as implemented on this branch)

- `ui.html` holds three view roots (`#view-status`, `#view-history`,
  `#view-settings`) inside a `#app` shell with a three-button nav; `mode`
  stays `'wizard' | 'dash'` and a `view` variable picks the section.
- `renderDash()` became `renderShell()` + `renderStatus()`,
  `renderHistory()`, `renderSettings()`; the shared channel logic moved to
  `channelInfo()`. Event wiring is one `bindShell()` (`#app [data-act]`,
  `[data-viewgo]`, `[data-ch]`, `[data-cat]`, `[data-hopen]`, `[data-hselect]`).
- New CSS: the grid wrapper, nav buttons (`.navbtn`), status rows
  (`.strow`/`.sdot`), issue rows (`.issue`), activity rows (`.arow`), the
  history master–detail (`.hist`), and the settings two-pane (`.sett`).
  Settings panels reuse the existing `.rows`/`.rowi` controls, so switches,
  selects and the channel segment keep their ids and handlers.
- History reads the chat data the poll already delivers in
  `status.events` (client-side grouping and search); no server changes were
  needed, and full answers need no clamp in the detail pane.
- Each view re-renders through a diff guard (`setHtml`), so the 2 s poll
  never disturbs focus; the History search box restores selection after a
  redraw the same way the wizard's inputs already did.
- Below 960px the nav becomes a horizontal tab strip and both two-pane
  layouts stack, mirroring the existing 780px wizard behavior.
- i18n: 16 new keys per language (en/es/de) for the nav, status labels,
  history search/labels, and settings categories; the banner strings the
  old dashboard used (`dash.ok`, `sec.essential`, …) remain in the
  dictionaries but are no longer referenced.
- Settings needs no wizard: the wizard's AI step body was factored into a
  shared `VIEWS.aiForm()` (provider cards, per-provider setup steps, key,
  endpoint, model, reasoning, web/tools switches, test result) that both
  the wizard step and Settings ▸ AI render, saving through the same
  `saveAndTest()` → `set-ai` path. Its inputs survive the 2 s poll because
  the AI panel re-renders with the value-preserving `swapHtml`. The only
  wizard entry after first run is the single "Run setup" button in
  Settings ▸ About. Status edits around it: Game opens the native folder
  picker (`pick-wow`), Add-on installs on the spot (`install-addon` +
  toast, "restart the game" when WoW is open), the AI row and the AI-issue
  "Review" line jump to Settings ▸ AI.

## 8. The native WebView2 window (Windows default; opt out with FAIC_WIN_HOST=0)

Windows traditionally has no app window of its own: `openWindow` starts
`msedge --app=<url>`, and every profile prompt, ignored size flag and
taskbar quirk that comes with it (see the popup incident at the top of this
doc). The app replaces that with a real native window:

- `windows/Host.cs` — a WinForms form hosting WebView2: our title/icon,
  1280×720 default with the last size restored from
  `%LOCALAPPDATA%\ForeverAICompanion\window.json`, no context menu, no
  status bar, external links handed to the default browser. It injects
  `window.__faicNative = true` (the page already hides browser workarounds
  behind it), posts `window-closed` on close so the tray question /
  keep-running / quit behavior stays server-side, lets a second copy show
  the open window (mutex + window message), and self-exits when `api/ping`
  stops answering so the window can never outlive the app.
- `windows/lib/` — the WebView2 SDK assemblies (NuGet
  `Microsoft.Web.WebView2`, net462 + x64 loader, ~950 KB vendored).
- `src/win-host.js` — runtime registry probe, hash-cached `csc.exe`
  compile, and the detached spawn; same pipeline as `tray.js`.
- `src/app/server.js` — `FAIC_PORT` override so a dev copy does not join
  the installed instance (needed to test while the app is running).

Verified on this Windows machine: compiled at runtime, window opened at
1280×720 with the app title, killing the server exited the window within
seconds, a compile failure fell back to the Edge window with a log line.
This is now the default on Windows when the WebView2 runtime is present;
`FAIC_WIN_HOST=0` opts out back to the Edge window.

Still open before this ships as the default: gate the host close on the
close behavior (the tray "ask" question), keep a maximized window
maximized, copy the DLLs during self-install so packaged builds ship them,
and embed Host.cs through `assets.js` for the single-file exe.
