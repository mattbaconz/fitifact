# Changelog

All notable changes to Fitifact are documented here.

## [Unreleased]

### [added]

- `fitifact.com/discord/` is the same app with Discord picked and a tier
  picker (Free 20 MB, Nitro Basic 50 MB, Nitro 1 GB) above the drop area.
  Below it, a limits table built from the shipped Discord profiles at build
  time, why a clip under 20 MB can still fail, a dated table of the limits 18
  other Discord compressors state (checked 12 November 2026), and what the
  browser can't do.
  The site also serves `robots.txt` and `sitemap.xml`, and a new issue form
  reports a file a destination rejected after Fitifact passed it.
- `packages/fitifact` puts the photo engine in other sites' upload boxes. A
  photo that a form would refuse is changed in the visitor's browser to fit the
  form's own rules, checked against them, and explained, with a button that
  brings the original back. It works on a plain file input
  (`import "fitifact/auto"` and `data-fitifact`), as a replacement for
  react-dropzone's `useDropzone`, and as one function, `fit(file, rules)`. A
  demo page shows one form with and without it. It is not published to npm
  (D-049).
- A Chrome extension in `apps/extension/`, loaded unpacked, makes a photo fit
  any site's upload box. Open it from the toolbar on that page, and it reads
  what the page asks for: the box's list of file types, the words around it, and
  what the page says when it turns a photo down. A photo that the box would
  refuse waits, and a card shows the rule, the words it came from, and what
  would change. You can correct the rule, choose the crop, or use the original.
  The light around the photo has the photo's own colors, and turns mint once the
  new file has passed its checks. It runs only on the page where you open it
  (D-050).
- On Discord, Gmail, and WhatsApp Web, the same extension fits a video over that
  destination's limit (on Discord, the limit of the plan you declare) without
  being opened first. Its popup sets your Discord plan and opens a tab that fits
  a chosen video for download (D-047). In both modes only an output that passes
  the same checks again reaches the page, a file that fits is never touched, and
  the extension makes no network requests.
- The homepage explains, below the drop area, how to check the three claims
  yourself (works offline once loaded, nothing is uploaded, every output is
  re-checked) and links the desktop app's downloads. The desktop app doesn't
  show these sections.
- A light stands around the photo in the web and desktop apps, the same one as in
  the extension. It has the photo's own colors, opens up while a file is held
  over the page, draws in while Fitifact works, and turns mint once the new file
  has passed its checks. The words beside it say all of that too. It starts after
  the page has loaded, stops after 30 seconds, off screen, and in a hidden tab,
  and is one still picture with reduced motion.

### [changed]

- The web and desktop apps have a new look, with the photo first. One large frame
  stays in place from the empty page to the result: it's the drop area, then the
  photo, then the new file. Beside it stand one title, one main button, and what
  would change. The step rail, the file card, and the drop area's own box are
  gone.
- Once a destination is set, the requirements fold to one line. In a result,
  **Before** and **After** switch the large picture, and while a crop waits for
  approval, you can drag the photo to move it.
- The homepage is shorter and quieter: the samples are three pictures, the three
  claims sit in one strip, and the desktop and CLI links share one short section.
  The desktop app's start screen no longer links the CLI docs.
- The page's first paint is the app's own first screen, so nothing moves when the
  app starts.
- Every button and link outside a sentence is at least 44 pixels tall to tap, and
  the drop area has a visible edge in high-contrast mode.
- The picture that stands beside a shared link shows the new look.
- Fitifact's home is now `https://fitifact.com/`, a static Vercel deployment
  of the same `web/dist` build at base `/` with the docs at `/docs/` (D-046).
  Canonical, Open Graph, and README links point there.
- `https://mattbaconz.github.io/fitifact/` now sends every old link to the same
  path, query, and anchor on `fitifact.com` instead of serving its own copy of
  the app (D-046).
- The web app loads its engine and video tools once the page has loaded
  (about 870 KB compressed), so a photo or video still works if the network
  drops afterwards. With Save-Data on, the tools still load only for a file
  (D-045).
- The CLI's video re-encodes need FFmpeg 5.1 or newer (Ubuntu 22.04 ships
  4.4). `fitifact doctor` now reports an older FFmpeg as unhealthy, and an
  encode that reaches one says so instead of failing with only an exit code.
- Building from source needs Rust 1.88 or newer (was 1.85), the oldest that
  `image` 0.25.10 supports.
- The desktop app uses Tauri 2.12 (was 2.11), so building it needs Rust 1.90 or
  newer. With Tauri 2.11, a build by Rust 1.100 left FFmpeg out of the folder
  that the app is built into.
- Photos of up to 25 megapixels open (was 24), so the 24-megapixel photos that
  recent iPhones take fit: they have slightly more than 24 million pixels
  (D-049).
- A PNG or WebP without transparency becomes a JPEG when the destination takes
  one and a lossless copy could go over its size limit. It was made smaller in
  pixels before, which left screenshots unreadable (D-049).
- Getting a photo under a size limit takes about a quarter of the time. A
  12-megapixel photo aimed at 2 MB went from 3.0 to 0.75 seconds.
- The rules of every named destination were checked against its official help
  page again on 25 December 2026. The limits of Discord, Gmail, GitHub, Slack,
  WhatsApp, and X are the same. Claude on Google Cloud has the Claude API's
  10 MB limit now, so it uses `anthropic/vision`, and `anthropic/vision-cloud`
  is for Amazon Bedrock only. `openai/transcription` also takes FLAC and OGG.
  The MP4 rule for Discord videos is marked as Fitifact's own, because Discord
  names MOV files too.

### [fixed]

- A second file of another kind, such as a video after a photo, keeps its
  destination and gets that destination's rules for it. If the destination
  doesn't take that kind, the app asks again where the file needs to work. It was
  refused before, because the first file's rules still applied.
- A width or height limit resizes a photo instead of demanding a crop when the
  other side comes out between two whole pixels, as it does for many photos:
  3024x4032 at 1000 pixels wide is 1333.3 pixels tall.
- "Must not be below 20 KB" and "must not be under 600x600" are read as
  minimums. They were read as maximums.
- "File is too big (4.2 MB). Max filesize: 2 MB" is read as a limit of 2 MB, not
  4.2 MB, and "up to 600 x 600" as a limit, not an exact size. More of the ways
  upload forms word their rules are understood, such as "Accepted file types:
  JPG, PNG", "Files larger than 2 MB will be rejected", "10 MB per file", and
  "between 600x600 and 1200x1200 pixels". "Your photo is larger than 2 MB" may
  ask or complain, so it still sets nothing.
- A video re-encoded only to get under a size limit now says "Re-encode so the
  file fits the size limit" instead of "Re-encode the video so it plays there".
- These get a result instead of a refusal: a small PNG for a destination with a
  minimum size, a flat drawing that takes more room as a JPEG, an approved crop
  that leaves out every transparent part, and a photo whose PNG copy is larger
  than 32 MiB.
- `fitifact check` said that a moving GIF fits the OpenAI API, which takes only
  GIFs that don't move. Fitifact's rules can't tell the two apart, so
  `openai/vision` doesn't list GIF anymore.
- A still GIF, BMP, or TIFF that already fits is left alone, and a still WebP is
  no longer taken for an animation because of four letters inside it.
- A camera raw file is refused. Some were turned into a copy of the small
  thumbnail inside them.
- The README and the docs link the Windows installer on its release page. They
  still said that only CLI archives were published.
- A photo that already fits has a **Use original** button, whatever its format.
  For a HEIC, GIF, BMP, or TIFF, the web app said that the file fits, but offered
  no file.
- An iPhone photo (HEIC) in the web app is judged as the file you chose. It was
  judged as its decoded copy, a PNG several times as large, so a photo within the
  limit could be shrunk or refused.
- When a picture had to get smaller to fit a size limit, the result says
  "Resized to" with the new size. It listed only the removed metadata before. The
  plan for a PNG or WebP says that the picture gets smaller, not "Reduce quality".
- Requirements that name no format, such as Gmail's, read "Any format" in the one
  line they fold to. They read "JPG or PNG", although every format passed.
- Discord's default 20 MB limit is labelled as the free account's. It said "the
  cap you set" before anyone had set one.
- **Retry** is gone beside rules that Fitifact couldn't use, such as "PNG, WebP
  not supported". It read the same file again, which can't help.
- Making a picture smaller to fit a size limit no longer ends in "Validation
  failed" when its shape doesn't divide into whole pixels.
- The CLI's `--for` works in a downloaded build. The rules were read only from a
  `profiles` folder that the release archives don't contain, so every named
  destination failed.
- The CLI and the web app use `serde_json` 1.0.157, for RUSTSEC-2026-0649,
  RUSTSEC-2026-0650, and RUSTSEC-2026-0659, and no longer the yanked `serde`
  1.0.229.
- The desktop app uses `serde_json` 1.0.157 too, and `cookie` 0.18.4, `url`
  2.5.9, `zbus` 5.19.2, and `zvariant` 5.15.2, for RUSTSEC-2026-0592,
  RUSTSEC-2026-0594, RUSTSEC-2026-0724, RUSTSEC-2026-0740, and
  RUSTSEC-2026-0741. None of its packages is yanked anymore, and CI and
  Dependabot check its list as well.
- The documentation's browser tab shows Fitifact's icon. Its address was wrong.
- A plan that turns a PNG into a JPEG says that metadata is removed, and every
  image plan says when colors made for gray or for print are read as sRGB.
- A changed photo keeps its colors. A photo with its own color profile, such as
  an iPhone's Display P3, came out washed out, because the profile was dropped
  and the pixels were left as they were. They are converted to sRGB now, and
  the plan says so before anything runs (D-049).
- The plan and the result say when a photo holds a second picture, such as HDR
  data, that a changed copy leaves out (D-049).
- A long video aimed at a small size limit no longer comes out as flat grey,
  unreadable frames reported as a success. A 7-minute 1080p 60 fps recording
  aimed at 20 MB kept its full size and frame rate on about 209 kbit/s of
  video: 82 of 414 sampled seconds were flat grey, and Fitifact still said
  `adapted`. The quality floor now counts frame rate (0.02 bits per pixel per
  frame, at least 80 kbit/s). When the limit would push the picture under it,
  the plan encodes the sound at 96 kbit/s, then lowers a frame rate of 48 fps
  or more toward 30, then shrinks the picture, and lists each change before
  anything runs. Sound that fits beside the picture finally chosen, or already
  measures 96 kbit/s or less, is still copied. The same recording now comes
  out at 810x454, 30 fps, 17.2 MB, with no flat frames; it is visibly soft,
  because 20 MB over 7 minutes leaves about 250 kbit/s for the picture. The
  web app follows the same plan (D-048).
- The size budget counts copied sound at its measured bitrate when the file
  states one, instead of assuming 160 kbit/s. A heavy soundtrack no longer
  uses up every attempt and ends in a size refusal, and a light one leaves the
  picture the room it really has.
- In the web app, a 60 fps video encoded under a size limit no longer spends
  about twice the bitrate it was given. The browser's encoder is now told the
  frame rate; in Chromium a 60 fps encode went from 2.0 times its bitrate to
  1.03 times.
- A video too long for its size limit is now refused, with advice to trim it or
  pick a destination that allows a larger file, instead of being encoded under
  the floor. With sound, a 1080p recording aimed at 20 MB is refused beyond
  about 13.6 minutes.
- An encode made to fit a size limit is now re-checked for its frame rate,
  counted from the output's frames when the container counts them. An output
  with more frames per second than the plan counted on fails validation
  instead of passing with fewer bits per frame than the quality floor allows.
  A rate the plan states must be met; a rate measured on the source may come
  out higher only when the picture still got the floor's bits (D-048).
- CLI video encodes on FFmpeg before 7.1 no longer repeat frames. Those
  versions wrote MP4 at a constant rate, padding a variable-rate recording
  with copies of its frames up to the source's nominal rate, which the size
  plan never counted on. The desktop app's bundled FFmpeg was not affected.
  On those versions a silent clip that ends on a long still now comes out
  shorter and is refused, as it already was on FFmpeg 7.1 and newer.
- In the web app, a video's frame rate, frame count, and sound bitrate are
  measured over the whole track, the same way the output is re-checked.
  Before, an MKV or WebM frame rate and every sound bitrate came from the
  first 120 packets, so a recording that opens on a still or silent screen
  read slower or lighter than it is. This reads every packet header: about a
  second for a 138 MB recording, a few seconds for an hour at 60 fps. Files
  over 1 GB, which the browser can't change anyway, are still sampled.
- A file already under its size limit that still needs re-encoding (HEVC, for
  example) and is too long for the encode to fit is refused with advice to
  trim it or pick a destination that allows a larger file, instead of "no
  proven plan". The web and desktop apps now show this advice, and the advice
  for a file over its limit, beside the failed checks.
- A file under its size limit whose sound must still become AAC (FLAC, or
  Opus beside H.264 video) now runs the sound's bitrate ladder against that
  limit, instead of encoding once at 160 kbit/s and possibly failing
  validation. An audio file that can't fit even at the lowest sound quality
  is refused before anything runs.
- A file opened while offline, before the tools have loaded, says the device is
  offline instead of "The local image worker stopped unexpectedly", and the
  engine retries its load instead of failing for the rest of the visit.
- A file the browser can't read (moved or deleted after you chose it, or a
  cloud file that isn't on the device yet) is refused in plain words instead of
  leaving the page silent.
- The desktop app's Setup window shows one scroll bar. It showed two side by side.

## [1.0.0-rc.1] - first 1.0 candidate

1.0.0 replaces the planned 0.1.0 as the first stable version. Existing
`v0.1.0-rc.1` through `v0.1.0-rc.5` tags stay where they are; `0.1.0-rc.6` was
never tagged, and there will be no `v0.1.0` or `v0.2.0` tag.

### [fixed]

- Bundled tool lookup accepts only `<tool>` or `<tool>-<target triple>`
  executables, not any file that starts with the tool name.
- Native tool diagnostics no longer mistake the app's launch directory for an
  output destination and disable otherwise healthy bundled media tools.
- Native file selection uses keyboard-accessible buttons. Damaged-file and
  Explorer failure messages describe recovery without promising a missing file exists.
- Captured media subprocesses no longer flash console windows on Windows.
- Cancelling a desktop media job on Windows also ends FFmpeg when it runs
  behind a launcher shim, so Cancel no longer waits for the encode to finish.
- A damaged image is reported as unreadable instead of as a requirements
  problem, and engine refusals read as plain sentences with the code under
  Technical details.
- Video re-encoded from a source with no color tags (common for screen
  recordings and generated clips) is now tagged BT.709, so it passes validation
  instead of failing every Discord fit.
- Desktop and CLI: video a phone stored sideways with a rotation flag is sized,
  scaled, and checked the way players show it. Before, fitting it to a
  dimension or size limit could squash the picture into the wrong shape and
  still pass validation, and re-encoding it at full size always failed
  validation. Validation now also refuses any re-encode that changes the shape
  of the picture or of its pixels, and a mirrored video is copied but never
  re-encoded.

### [added]

- One design system for the web app, the desktop app, and the docs: shared
  tokens and `ft-` components in light and dark, following the system theme by
  default. `DESIGN.md` documents the tokens, components, and every state.
- **Adapt and download** runs the visible plan, validates the output, and
  downloads it only if validation passes: a file that needs no consent takes
  three interactions (drop, destination, Adapt and download).
- Results compare each requirement's measured value before and after, show the
  original and the output side by side, and offer Copy and Share where the
  browser can hand over the exact validated file.
- Designed inspecting, consent, adapting, warning, refusal, and error states.
  Refusals offer new requirements instead of Retry.
- A strict Content Security Policy on the web build (its own origin only), and
  end-to-end checks for keyboard-only journeys, axe on every state in both
  themes, and zero cross-origin requests.
- A shared graphite/chalk interface, local dark/light/system appearance, real
  sample scenarios, and a compact workspace with inspect → plan → adapt → validate states.
- A static Fumadocs site with local search, task guides, examples, and accurate
  browser, desktop, and CLI download guidance, included in the application build.
- Named saved targets with rename and undo, report/constraint exports, and
  recovery actions that retain valid source files after rejected replacements.
- Native operation identifiers, cancellable subprocess execution, an atomic
  cancellation/publication boundary, and recoverable Show in folder actions.

- Web app video: MP4, MOV, WebM, and MKV files are inspected and checked in the
  browser. A video that already fits is left untouched. An H.264 video with AAC
  audio (or none) in MOV, MKV, or WebM that only needs an MP4 container is
  copied into MP4 without re-encoding. A video that needs re-encoding (HEVC,
  VP8, VP9, or AV1, or H.264 over a size or dimension limit) is scaled to fit
  and encoded to H.264 with the browser's own WebCodecs encoders, stepping down
  the same bitrate ladder and quality floor as the desktop app; AAC that already
  passes is copied, other audio is encoded to AAC. Each output is re-read and
  validated against the same rules as the desktop app before it is offered. The
  engine first has the browser encode the video's first half second exactly as
  planned. A browser missing an encoder the plan needs or unable to finish that
  trial, HDR video, video stored rotated, mirrored, or stretched, and a
  soundtrack-only re-encode are refused in plain words with a link to the
  desktop app. An encode that makes no progress for 30 seconds stops with a
  plain error instead of hanging. The video tools (Mediabunny 1.61.1) load only
  when a video is opened.
- Desktop and CLI video: WebM/MKV sources, AAC audio encode, scale-to-fit, and
  VP8/VP9/AV1 transcode to H.264 when the destination needs it.
- Desktop and CLI: audio-only inspect/adapt/verify. Size-only destinations
  (Gmail, Discord file upload, Slack, WhatsApp, X) no-op when the file already
  fits; oversized or AAC-required sound encodes to AAC in MP4. Video destinations
  refuse audio-only files.
- Shipped size-only profiles: `discord/file-upload` (and Nitro caps),
  `slack/file-upload`, `whatsapp/audio`.
- `registry.json` at the site root lists every shipped profile with per-rule
  source type, URL, and check date. The UI shows when a profile's rules were
  checked, each rule's source and age, and marks profiles older than 30 days
  as stale. Profile sources gain the `fitifact-rule` type; trust is derived.
- `fitifact mcp` serves `list_destinations`, `inspect`, `check`, and `fit` to
  AI clients over stdio (Model Context Protocol). `fit` validates every output
  and saves it beside the original without replacing any file.
- `file.base64_bytes` and `--max-base64-size` limit the base64-encoded size
  that APIs accept inline; Fitifact fits the file under 3 × ⌊N ÷ 4⌋ bytes.
- AI destinations: `anthropic/vision`, `anthropic/vision-cloud`,
  `openai/vision`, and `openai/transcription`.
- Every profile records its change history. The docs have a page per
  destination with its rules, sources, and history, linked from the app's
  provenance panel.
- A weekly check confirms that each profile's quoted source sentences are
  still published and opens a tracking issue when one changes or a profile
  goes 30 days without re-verification.
- `?for=<destination>` links preselect a destination.
- Byte windows: `file.bytes` accepts `gte`, the requirements parser reads
  floors and ranges such as "20-50 KB", and JPEG fitting lands inside the
  window or refuses. Files below a floor are refused, never padded.
- Visible intelligence in the UI: what was wrong, what Fitifact changes, what
  stays, and whether the result is verified.
- Desktop app ships `ffmpeg`/`ffprobe` as sidecars so video and audio work
  without a PATH install. CLI still uses FFmpeg from PATH. ffmpeg.wasm stays
  forbidden. PDF, ZIP, Office, and SVG are refused in one sentence.
- Windows desktop CI packages an unsigned NSIS installer (`desktop-windows` artifact). MSI is skipped because `1.0.0-rc.1` is not a valid MSI prerelease.
- Desktop results offer **Copy file**: the validated output, or the untouched
  original when it already fits, goes on the Windows clipboard as a file, so it
  pastes into Discord, an email, or an Explorer folder as a copy.
- A code signing policy in the README that meets SignPath Foundation's
  conditions. Windows releases stay unsigned until the project is accepted.

### [changed]

- Version `1.0.0-rc.1` across Cargo, the web app, the desktop app, and the
  docs. Settings reads the version from the web package, and a check fails
  when any declared version differs from the Cargo workspace.
- Results put measured properties and output actions first. Compatible files keep
  their original bytes and filename, and mobile results collapse the target picker.
- Crop and first-frame removal require explicit approval for each file. Plans
  disclose provider metadata removal instead of attributing it to a destination.

- Destination-first copy and chips (Discord, Gmail, GitHub, WhatsApp, Slack, X,
  web image, web video). Public Pages stays still-image only.
- Desktop accepts WebM and MKV. The web app still refuses video and audio with a
  pointer to desktop.
- FFmpeg missing: per-OS copy buttons instead of a command wall.
- Work surface is file, destinations, then the verdict and download. Paste override sits below so compatible/no-op is visible without scrolling past the form.
- Desktop no longer asks consumers to install FFmpeg. The CLI still does.
- The desktop app ships one pinned FFmpeg build (9.0.2, the gyan.dev essentials
  build), checked by SHA-256, with its GPLv3 text and build notes installed
  beside it. The third-party notices name that build and its source.
- A file that meets every hard constraint is never re-encoded. Picture format,
  bit depth, and HDR are explicit profile rules (`media.video.pixel_format`,
  `bit_depth`, `hdr`), and an encode cites the rule that failed. HDR is
  tone-mapped to SDR with zscale when FFmpeg has it and refused otherwise.
- Profiles re-verified on 2026-10-17: Discord Nitro uploads up to 1 GB;
  Discord images stay at 20 MB on every tier because larger images arrive as
  downloads; WhatsApp video is 64 MB in MKV, MOV, or MP4 with no codec rule;
  WhatsApp audio uses the 2 GB documents limit; X and GitHub images are GIF,
  JPEG, or PNG; GitHub video accepts MOV, MP4, or WebM; Slack images keep
  edges under 25,000 px. `x/audio` is removed because X takes no audio-only
  uploads. `whatsapp/photo` is shown as stale because its source page moved.
- `whatsapp/photo` no longer enforces a 16 MB limit: its old source page is
  gone and WhatsApp's media FAQ lists no photo limit, so Fitifact applies none.
  Photos still go out as JPEG.
- `whatsapp/photo` re-verified on 2026-10-20. WhatsApp's help center names no
  photo formats, so its JPEG rule is now labeled a Fitifact rule. A profile
  whose rules are all Fitifact rules gets the new `fitifact-rules` trust level
  instead of being called documented.
- `matroska,webm` probes classify as WebM only when the codecs are WebM-legal
  (VP8/VP9/AV1 plus Opus or Vorbis). H.264 in that probe is MKV and can remux.

## [0.1.0-rc.6] - 0.2 session Pages UI

Docs call this the 0.2 session. Do not invent a `v0.2.0` tag. Existing
`v0.1.0-rc.1` through `v0.1.0-rc.5` tags stay where they are.

### [added]

- Destination chips ("Where does it need to work?") with shipped YAML profiles compiled in WASM.
- First-paint drop skeleton via `boot.css`, plus brand mark, 32px favicon, and a 1200x630 `og.png`.

### [changed]

- Public Pages stays still-image only: Generic video is not a Pages chip. Setup is desktop first-run, not a Pages tour.
- Idle job is "Make your image pass the upload." Paste is an override when a chip is wrong.

### [fixed]

- Keep an unsupported drop instead of wiping the session. Map oversized stills onto inspection/resource limits.

## [0.1.0-rc.5] - 0.2 usable session

Docs call this the 0.2 session. Do not invent a `v0.2.0` tag. Existing
`v0.1.0-rc.1` through `v0.1.0-rc.4` tags stay where they are.

### [added]

- File-first web session: inspect without a target, auto-parse rejection text,
  hide the schema behind Looks right / Edit, and adapt with **Fix image**.
- Still WebP as an adapt source (JPEG/PNG out; animated WebP refused).
- Local named saved targets in `localStorage` only.
- D-028 public/default lazy HEIC decoder with notices and a decoder-free CI job.

### [changed]

- Public Pages and default web builds include the pinned lazy `libheif-js`
  decoder; `FITIFACT_HEIC_APPROVED=false` remains the decoder-free proof.
- README, GitHub metadata, and consumer docs describe drop-then-paste instead
  of a CLI-first product.
- Compact the landing so the drop zone is visible on first paint; the paste
  field stays empty so people paste their own rejection text.

### [fixed]

- Allow the owned still-WebP fixture in the public-readiness binary allowlist.
- Make crop consent a 44px keyboard-operable control so WebKit mobile can
  approve it before **Fix image**.

## [0.1.0-rc.4] - consumer image upload candidate

These changes must not be tagged as `v0.1.0-rc.1`. The freeze SHA remains
`b033552cb2729e96ca97c649a7bb4a223f2ad900`.

### [added]

- Consumer image upload workflow with local-only browser adaptation, owned
  synthetic image fixtures (including HEIC), pinned web CI, and a moderated
  ten-user viability protocol.

### [changed]

- Align the canonical product, specification, legal, competitor, threat, and
  roadmap surfaces to the confirmed-requirements consumer image boundary.
- Tighten the web workflow hierarchy, density, state clarity, keyboard focus,
  and mobile layout while preserving the existing product system.

### [fixed]

- Preserve short byte limits adjacent to dimension limits during natural-
  language requirement parsing, and allow opaque decoded HEIC pixels to enter
  the JPEG adaptation path without weakening transparency refusal.

## [0.1.0-rc.3] - buildable candidate

### [fixed]

- Collect only `crates/fitifact-cli` CycloneDX XML so the global release job
  does not fail when cargo-cyclonedx also emits a wasm SBOM.

## [0.1.0-rc.2] - buildable candidate

### [added]

- D-025 image slice: JPEG already matching JPEG is a no-op; PNG targeting JPEG
  encodes in-process; WebP, HEIC/HEIF, TIFF, animation, and resize/byte-fitting
  are refused. The image provider never constructs or spawns FFmpeg.
- Tracked `fixtures/image` pair, `--image-format`, and a bench proof that image
  adapt spawns ffmpeg zero times.
- `fitifact-wasm` byte API and a static `web/` drop page for that image matrix
  only. Video files tell the user to use the CLI. No ffmpeg.wasm and no uploads.
- `ft.` visual monogram in `web/public/` for README and future icon use. It is
  not a trademark filing.

### [fixed]

- Define `[profile.dist]` so cargo-dist 0.32 artifact builds can run. The
  freeze tag `v0.1.0-rc.1` does not include this; do not move that tag.
- Pin `image` to 0.25.9 so MSRV 1.85 still checks.
- Resolve Markdown files for the doc-link scan from `git ls-files` so CI pwsh
  does not need ripgrep.

## [0.1.0-rc.1] - unpublished candidate

### [added]

- Release-ready public repository documentation and governance files.
- Versioned constraint, artifact, check, plan, adaptation, error, and doctor
  contracts with strict YAML parsing and normalized all-stream media facts.
- Stable JSON CLI/error/doctor envelopes, bounded transform timeouts, strict
  human-size flags, FFmpeg capability diagnostics, and structured validation
  provenance claims.
- Deterministic synthetic media fixtures, native four-target CI, dependency
  policy, and cargo-dist 0.32.0 release assets with checksums, CycloneDX SBOM,
  installers, and GitHub artifact attestations.
- `fitifact bench` demo/benchmark report (`fitifact.bench/v1`) for the three
  canonical fixtures, CLI inspect cold start, and lazy-provider / no-network
  proofs.

### [changed]

- Renamed the Shoehorn prototype to Fitifact across crates, CLI, schemas,
  examples, fixtures, and documentation.
- Defined v0.1 as the CLI/media slice distributed through GitHub only.
- Replaced deprecated `serde_yaml` with maintained `yaml_serde` and bounded the
  planner to provider-neutral remux and selective video-transcode operations.
- Hardened system FFmpeg execution to typed file-only/no-clobber argv, bounded
  process output/time, hidden sibling staging, atomic create-if-absent
  persistence, and defensive typed-plan validation.

### [fixed]

- Distinguished executable adaptation constraints from check-only constraints.
- Labelled later image, web, profile, natural-language, cloud, packaging, and
  operations work as deferred.
- Refused unsafe stream topology, unsupported mutation classes, HDR/bit-depth
  conversion, and uncertain post-transform size claims.
- Made overlapping target sets order-independent, added strict public JSON
  constraint compilation, and refused unproved pixel/color conversion.
- Prevented existing-output overwrite, partial-stage leakage, silent stream
  loss, raw provider diagnostic leakage, and false adaptation success by fresh
  topology/fact/duration checks plus SHA-256 copied-stream provenance.
- Bound staging and cleanup to atomically reserved workspaces and stable file
  identities, reject post-validation replacement, identity-confirm the
  published hard link, and preserve validated finals when cleanup cannot
  complete.
- Removed pathname rollback deletion: Windows cleanup is handle-bound, Unix
  workspaces are atomically mode-0700, ordinary provider partials are claimed
  and removed, ambiguous or replaced objects are retained, and
  publication/cleanup uncertainty returns structured warning paths.
- Refused ambiguous MOV-family demuxer labels without a recognized MP4 or
  QuickTime brand, rejected mixed constraint-file/flag targets, bounded
  constraint-file reads to 1 MiB, and locked GitHub publication to one
  attestation-ordered release creation command.
- Treated FFprobe's shared `matroska,webm` label as unknown, kept unknown
  container facts from being reinterpreted during checks, and aligned planning
  and execution to the exact MOV/H.264 remux and MP4/HEVC transcode sources.
- Restricted MP4/MOV brand interpretation to ISO-BMFF/QuickTime demuxer labels
  so a borrowed `isom`/`qt` tag cannot promote Matroska or WebM evidence.
- Refused transforms whose video width, height, or duration is unknown instead
  of emitting a plan the runtime would reject as forged.
- Quoted the public-readiness secret-scan pattern so Git does not treat PEM
  markers as options, and printed preservation claims as readable phrases
  instead of debug enum names.
- Stopped container `parse_loose` from substring-matching probe soup, so
  `matroska,webm` stays unknown instead of becoming WebM, and printed unknown
  containers as `unknown (...)` rather than `MATROSKA,WEBM`.
- Load the FFmpeg transform provider only when an adaptation plan needs
  execution; compatible and unsatisfiable paths no longer construct it.
