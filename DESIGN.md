# Fitifact design system

One system serves the web app, the desktop app (which loads the same `web/dist`
build), the documentation site, and the browser extension's panel and popup.

| Layer | File | Used by |
| --- | --- | --- |
| Tokens | `web/public/brand/tokens.css` | web, desktop, docs, extension |
| Components (`ft-*`) | `web/public/brand/components.css` | web, desktop, docs, extension |
| Theme bootstrap | `web/public/brand/theme.js` | web, desktop, docs |
| The light around a photo | `web/src/lib/aura.ts` | web, desktop, extension |
| App layout and app-only parts | `web/src/styles.css` | web, desktop |
| Docs bridge to Fumadocs | `apps/docs/app/styles.css` | docs |
| Extension panel and popup | `apps/extension/src/extension.css` | extension |

The docs build copies `web/public/brand` into `apps/docs/public/brand`
(`apps/docs/scripts/sync-brand.mjs`), so all three surfaces render from the
same files. Change a token once, in `tokens.css`.

## Themes

`<html data-theme>` is `system`, `light`, or `dark`. The default is `system`,
which follows `prefers-color-scheme`. The choice is stored locally under
`fitifact.theme` and shared by the app and the docs. Dark is the base palette;
light overrides it for `[data-theme="light"]` and for `system` when the OS
prefers light.

Every text token meets 4.5:1 against `--bg`, `--panel`, and `--raised` in both
themes. `--line-strong` meets 3:1 for control boundaries.

## Tokens

| Group | Tokens |
| --- | --- |
| Type | `--font-sans` (Geist), `--font-mono` (Geist Mono), `--text-xs` 12 → `--text-2xl` 30, `--text-display`, `--leading`, `--leading-tight`, `--weight-regular/medium/bold`, `--tracking-tight/display/caps` |
| Space | `--space-1` 4 … `--space-16` 64 |
| Radius | `--radius-sm` 4, `--radius` 8, `--radius-lg` 12, `--radius-pill` |
| Layout and motion | `--tap` 44px minimum target, `--page-max`, `--ease`, `--duration-fast`, `--duration` |
| Layers | `--z-overlay`, `--z-dialog`, `--z-skip` |
| Surfaces | `--bg`, `--panel`, `--raised`, `--scrim`, `--shadow-overlay` |
| Text and lines | `--ink`, `--muted`, `--subtle`, `--line`, `--line-strong`, `--focus` |
| Action | `--accent`, `--accent-ink` |
| Tones | `--success`, `--warning`, `--danger`, `--info`, each with a `-surface` tint |
| Light | `--aura`, the mint of a file that fits |

## Components

| Class | Use |
| --- | --- |
| `ft-btn` | Primary action. One per state. |
| `ft-btn ft-btn-secondary` | Other actions (Copy, Share, Retry, Cancel). |
| `ft-btn ft-btn-text` | Quiet actions and recovery links. |
| `ft-btn-block` | Full-width modifier for the state's main action. |
| `ft-card` | A surface on a page without the light, such as the forms on the package's demo page. |
| `ft-notice` | A callout. Add a tone class for meaning. |
| `ft-tone-success`, `-warning`, `-danger`, `-info` | Set `--tone` and `--tone-surface` for notices, badges, and icons. |
| `ft-badge` | A short status label. |
| `ft-field` | Text inputs, selects, and text areas. |
| `ft-eyebrow` | The small label above a title. |
| `ft-numeric` | Tabular numbers for sizes, dimensions, and counts. |

Status never relies on color alone: every tone pairs an icon with words, and
the measured table marks each value as Pass, Fail, or Not measured.

## States

Each state is one designed screen, with the file's picture as its largest part.
`web/e2e/states.spec.ts` drives every state,
runs axe on it in both themes, and captures it at 1280×900 and 390×844.

| State | When | Title | Tone | Main action |
| --- | --- | --- | --- | --- |
| Empty | Nothing chosen yet | Make your file work there. | neutral | Choose a file, or drop one |
| Inspecting | Reading the file locally | Inspecting {file} | neutral | Cancel processing |
| Inspected | The file is read, and has no destination yet | Where does it need to work? | neutral | Pick a destination |
| Changes ready | Something has to change | Minimum changes ready | neutral | Adapt and download |
| Consent | A crop or first-frame change needs approval | Crop approval required | info | Approve, then Adapt and download |
| Adapting | Executing the plan | Working locally, with progress | neutral | Cancel processing |
| Already fits | The file meets every requirement | Already compatible. Nothing changed. | success | Use original |
| Adapted | The output passed validation | Adapted and verified | success | Download |
| Warning | A result with rules Fitifact ignored, or destination rules not re-checked in 30 days | (result title) plus "Check before you rely on it" | warning | Download, after reading the caveat |
| Refusal | Unsupported input, or requirements no output can meet | Fitifact can't adapt this file / Cannot satisfy these requirements | refusal | Change requirements |
| Error | Processing failed | Could not process this file | danger | Retry or Change requirements |

## The main path

A file that needs no consent takes three interactions: drop it, pick a
destination, and choose **Adapt and download**. The plan (what fails, the
minimum change, what is kept) stands with that button before anything runs, so
every plan is inspectable before execution. The download starts only after the output passes
validation; a failed validation shows the error state and saves nothing. A file
that already fits takes the same three: drop, destination, **Use original**.

Results show:

- each requirement with the measured value before and after;
- the original and the output side by side;
- what changed, why, and what was kept, in plain words;
- Download, plus Copy and Share where the browser can hand over the exact
  validated file. Desktop video and audio results are already saved beside the
  original, so they offer **Copy file** (the file itself on the clipboard) and
  Show in folder instead.

## The scene

The web app is one scene. The words stand on the left and the stage on the
right. On a phone the photo comes first, once there is one.

- The stage (`web/src/components/Stage.tsx`) holds one frame from the first
  screen to the result. It's the drop area, then the photo, then the result, and
  takes each photo's shape. A file without a picture shows its format instead.
- The words hold one title, one main button, and the plan. Once a target is set,
  the requirements fold to one line that says what they are.
- In a result, **Before** and **After** switch the large picture. While a crop
  waits for approval, dragging the photo moves it. A slider does the same.
- The page's HTML holds the first screen in the same boxes, so nothing moves when
  the app starts. Change both together.

## The extension's card

The card and the popup put the photo first. Below it stand one title, what
changes as pairs (`4.6 MB → under 2 MB`), a sentence on how, and one main button.
The rule and the page's own words come last, in small type.

## The light

The light around the photo is the one animated part, on the site and on the
extension's card. It carries the photo's own colors past its edges and shows how
well the photo fits:

| Mood | When | Light | Badge |
| --- | --- | --- | --- |
| `opens` | A file is held over the page (site only) | Wide and quick, partly mint | |
| `checks` | Reading the photo | Faint and close | |
| `asks` | Something has to change, or the site waits for a file or a destination | Wide and drifting | An exclamation mark on a result with a warning |
| `works` | Fitting it | Drawn in, with a ring that shows the progress | |
| `fits` | The new file passed validation, or the original already fits | Mint, with a closed ring and one wave | Check mark |
| `stuck` | Fitifact can't fit it | Gray and nearly still | Exclamation mark |

- The light says nothing that the words beside it don't say too.
- In the popup the light stands around Fitifact's mark: `asks` while it's on for
  the page, and `stuck` while it's off or can't run there.
- Words over the light keep 4.5:1 in both themes, also around a bright yellow
  photo. The mask of `.aura` in `styles.css` and `extension.css` dims it behind
  them.
- It stops after 30 seconds, off screen, and in a hidden tab, and is one still
  picture with `prefers-reduced-motion`. Without a graphics processor a plain
  gradient takes its place, and with forced colors there is none.
- On the site it starts after the page has loaded.
- A page can read the style of the extension's frame. So the glow outside the card
  is always Fitifact's mint, and never has the photo's colors.

## Accessibility and motion

- Every interactive target is at least `--tap` (44px).
- Focus is always visible (`--focus` outline).
- Every primary journey completes with the keyboard alone
  (`web/e2e/keyboard.spec.ts`).
- `prefers-reduced-motion` turns off transitions and holds the light still.

## Privacy

The web build's Content Security Policy allows connections only to its own
origin (`connect-src 'self'`). The desktop build adds Tauri IPC. The Vite
plugin in `web/vite.config.ts` writes the final policy. `web/e2e/privacy.spec.ts`
asserts that a full journey makes no cross-origin request and that the policy
refuses one.
