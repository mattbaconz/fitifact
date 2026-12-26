# Fitifact for Chrome

Makes a file fit an upload box before the site sees it. Only an output that
passes the same checks again reaches the page, a file that fits is never
touched, and **Use original** hands over the file as it was.

## Photos, on any site

Open Fitifact from the toolbar on a page with an upload box. That switches it on
for this page. Then pick or drop a photo as usual. If the box would refuse it,
the page waits and a card shows what the box asks for, in whose words, and what
Fitifact would change. The light around the photo has the photo's own colors, and
turns mint once the new file has passed its checks.

- The rule comes from the page and from nowhere else: the box's list of file
  types, the words around it, and what the page says when it turns a photo
  down. Fitifact has no list of sites, and makes no rule up. The card quotes the
  words it read, and **Edit** lets you correct them.
- It makes a photo smaller, changes its format, or both. An iPhone's HEIC can be
  picked where only JPEG is taken, and arrives as one. It asks where to crop when
  the shape has to change, and asks before an animation loses its other frames.
- When a page only says that a photo is too large, the card offers a smaller one
  and calls it a guess.
- Where a page says nothing, photos go through as they are. **Set the rule** in
  the popup lets you type what the box takes.

What it doesn't cover:

- A box inside a frame from another site, and a page that asks for a file
  without an upload box on it.
- A pasted photo, and photos that are dropped together with a folder.
- What a page says in the browser's own message window, or only inside a
  component that keeps its content to itself (a shadow root).
- Several photos at once, when the page turns down only one of them. Fitifact
  fits that one, but can't always tell whether the page kept the others. The
  card says when to check.
- The next page. Going to another page, or loading this one again, switches it
  off.
- One limit for each format. When a box takes PNG up to 2 MB and JPEG up to
  5 MB, it keeps every photo under 2 MB.

## Videos, on three sites

Attach a video on Discord, Gmail, or WhatsApp Web. If it's over that
destination's limit, Fitifact holds it, shows what fails and what it would
change, and fits it on your device with the web app's engine and the browser's
WebCodecs encoders (D-047). This works without opening the popup first.

The limits come from the destination profiles bundled at build time
(`web/public/registry.json` and the WASM engine built from `profiles/`). The
popup sets your Discord plan (Free, Nitro Basic, or Nitro), which Fitifact never
detects, and opens a tab where you can fit a video yourself and download it. On
WhatsApp, a file sent as a document passes through.

## What it may do

| Permission | For |
| --- | --- |
| `activeTab`, `scripting` | Run on the page where you open Fitifact, until you leave it |
| `storage` | Remember the Discord plan you declare |
| `discord.com`, `mail.google.com`, `web.whatsapp.com` | Hold a video that is over the limit there |

Nothing is uploaded or sent anywhere. The extension's CSP allows no connection
beyond its own files, and there is no telemetry. A page can't find out that you
have Fitifact until you use it there. Where you do, a few lines of it run among
the page's own code, so that a drop zone that also reads folders gets the photo.

## Build

The extension reuses the web app's dependencies and engine, so build those
first:

```bash
npm ci --prefix web
npm run build:wasm --prefix web
npm ci --prefix apps/extension
npm run build --prefix apps/extension
```

Then open `chrome://extensions`, turn on Developer mode, choose
**Load unpacked**, and pick `apps/extension/dist`. It needs Chrome 130 or newer.

## Test

```bash
npm run test:e2e --prefix apps/extension
```

Playwright loads the unpacked build in Chrome (in Chromium on CI) and opens
pages that stand in for real sites, so nothing reaches those. The suite fails if
any request leaves the extension or these pages. It covers upload boxes made
with react-dropzone, Dropzone, FilePond, and Uppy. `e2e/rules.spec.ts` lists how
upload boxes word their rules and what Fitifact reads in them,
`e2e/handover.spec.ts` checks that each answer reaches the box it was meant for,
and `e2e/look.spec.ts` covers the card on a small window, with less motion, and
what a page can see of it.
Firefox and Safari aren't supported yet.
