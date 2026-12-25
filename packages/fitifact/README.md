<img src="../../web/public/ft-mark-light.png" alt="Fitifact" width="180">

# Fitifact for upload boxes

**Make the photo fit the form.**

[Quick start](#quick-start) ·
[react-dropzone](#react-dropzone) ·
[Your own code](#your-own-code) ·
[What your site needs](#what-your-site-needs) ·
[Good to know](#good-to-know) ·
[Build it](#build-it)

Your upload takes a JPEG or PNG of up to 2 MB. Someone picks a HEIC photo, or a
5 MB one. Instead of refusing it, Fitifact changes the photo in their browser,
checks it against your rules, and tells them what changed.

![One upload form, twice, given the same photo in iPhone format. Without Fitifact it is refused for being HEIC. With Fitifact it is accepted as a 1.91 MB JPEG, with a line that says what changed and a button to use the original](../../docs/screenshots/upload-box.png)

- **It fits already.** Your form gets the same file, every byte of it.
- **It doesn't fit.** Your form gets a changed copy that was measured against
  your rules.
- **It can't fit.** Your form gets the original, and the visitor reads why.

Nothing is cropped, and an animation is never cut down to one frame. Photos go
nowhere until your form sends them.

> **Not on npm yet.** [Build it](#build-it) from this repository.

## Quick start

```js
import "fitifact/auto";
```

```html
<input type="file" accept="image/jpeg,image/png" data-fitifact data-max-bytes="2000000">
```

That's it. Your `change` handler and your form see one choice: a photo that
fits. Under the box, the visitor reads what changed and can go back to the
original.

| Attribute | Your rule |
| --- | --- |
| `accept` | The formats you take, as always |
| `data-max-bytes` | The largest file, in bytes |
| `data-max-width`, `data-max-height` | The most pixels across and down |

**Style it.** The message is plain text in `.fitifact-status`, and its button is
`.fitifact-undo`. The input has `aria-busy="true"` while a photo is being
changed.

**Sending.** A form waits for its photos when a visitor sends it, or when your
code calls `requestSubmit()`. Nothing can make `form.submit()` wait, or a
`FormData` that you build in a click handler. Read the box on `change` there,
which comes once the photo is ready.

**Take over.** Two events bubble up from the input:

| Event | `event.detail` | `event.preventDefault()` |
| --- | --- | --- |
| `fitifact-plan`, before a photo is changed | `{ file, changes }` | Keeps the original |
| `fitifact-result`, once the box has its files | `{ files }` | Hides the message, so you can show your own |

Each of the `files` has the `file` your form gets, the `original`, the
`changes`, and a `problem` if it couldn't be made to fit.

**No bundler?** Put `dist/` on your site as a folder and load
`<script type="module" src="/fitifact/auto.js"></script>`.

## react-dropzone

```diff
-import { useDropzone } from "react-dropzone";
+import { useDropzone } from "fitifact/react-dropzone";
```

That's the whole change. Your `accept` and `maxSize` say what fits, and
react-dropzone's own checks still have the last word. `maxWidth`, `maxHeight`
and `onPlan` are extra options, and `fitOf(file)` says what was done to a file:

```js
import { fitOf, useDropzone } from "fitifact/react-dropzone";

const zone = useDropzone({
  accept: { "image/jpeg": [], "image/png": [] },
  maxSize: 2_000_000,
  onDrop: ([photo]) => photo && setNote(fitOf(photo)?.changes.join(" ")),
});
```

Tested with react-dropzone 14.4.1 and 20.2.3. Three gaps:

- The `<Dropzone>` component isn't covered. Use the hook.
- With `useFsAccessApi`, the picker lists only your own types. A HEIC photo can
  be dropped there, but not picked.
- With `maxWidth` or `maxHeight`, recent versions report `isDragUnknown` during
  a drag instead of `isDragAccept`.

## Your own code

```js
import { fit, FitError } from "fitifact";

try {
  const { file, changes } = await fit(photo, {
    accept: "image/jpeg,image/png",
    maxBytes: 2_000_000,
    maxWidth: 4000,
  });
  upload(file);
  show(changes); // ["Converted from HEIC to JPEG.", …]
} catch (error) {
  if (!(error instanceof FitError)) throw error;
  show([error.message]); // also written for the visitor
}
```

You also get a `status`, `"unchanged"` or `"fitted"`, and `checks`: one row for
each rule, with what it `needs` and what was measured `before` and `after`.

Two more options. `onPlan(changes)` runs before a photo is changed, and
returning `false` keeps the original. `signal` stops the work.

| `error.code` | What happened |
| --- | --- |
| `cannot-fit` | There is no honest way to meet these rules |
| `too-large` | Over 32 MB or 25 megapixels, the most it can open |
| `animated` | Several pictures in one file, and only one would be left |
| `not-a-photo` | Something else, such as a PDF, in a box that doesn't take it |
| `unreadable` | Damaged, or not on the device yet |
| `declined` | `onPlan` returned `false` |
| `unavailable` | The engine couldn't load. See the next section |
| `failed` | A bug. [Tell us](https://github.com/mattbaconz/fitifact/issues) |

It opens JPEG, PNG, WebP, HEIC, GIF, TIFF, and BMP. It writes JPEG, PNG, and WebP.

## What your site needs

**The files on your own site.** Browsers don't start workers from another site,
so a CDN won't do. Your bundler copies them for you:

| Bundler | Settings |
| --- | --- |
| Vite 8, webpack 5, Next.js 16 | None |
| Vite 7 | None for a build. Its dev server needs the one below |

```js
// vite.config.js. Leave out `include` if you don't use react-dropzone.
export default {
  optimizeDeps: { exclude: ["fitifact"], include: ["react-dropzone"] },
};
```

webpack may warn that two files are large. Those are the engine and the HEIC
decoder, which a page loads only for a photo that needs them.

**A policy that lets them run.** With a strict Content-Security-Policy, allow at
least this:

```text
script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'
```

**Something to download**, measured with gzip:

| Part | When | Size |
| --- | --- | --- |
| `fitifact/auto` | With your page | 10 KB |
| `fitifact/react-dropzone` | With your page, on top of react-dropzone | 12 KB |
| The engine | The first photo to change, or to measure in pixels | 780 KB |
| The HEIC decoder | The first HEIC photo to change | 530 KB |

In Chrome on a laptop, a 12-megapixel JPEG takes about 0.7 seconds and a
12-megapixel HEIC about 1.1.

**A browser from the last few years.** Chrome and Edge 100, Firefox 114 or
Safari 16, going by the features it uses. Only Chrome has been tested.

## Good to know

- **List the formats you take.** `accept="image/*"` includes HEIC, so a HEIC
  photo already fits and stays HEIC.
- **Hidden details.** A photo that stays the same keeps them, such as where it
  was taken. A changed one loses them, and the message says so.
- **Colors.** A changed photo is converted to sRGB. A HEIC photo that only names
  its color space, without a profile, is read as sRGB and can look a little
  dull.
- **Apple's picker.** When your box asks for JPEG, Safari
  [turns HEIC into JPEG itself](https://bugs.webkit.org/show_bug.cgi?id=213347),
  and iPhones are
  [reported to do the same](https://dev.to/heicnow/handling-heic-uploads-from-iphones-in-2026-what-breaks-and-how-to-fix-it-58a2).
  The picker is left alone there. Everywhere else it opens for every photo
  format that Fitifact reads.
- **Shadow DOM.** Automatic mode doesn't see an input inside a shadow root. Call
  `fit()` there.
- **Frameworks that remove the input.** The message sits after the input's
  `label` and would stay behind. Cancel `fitifact-result` and show your own.

**Not tested yet:** Firefox, Safari, any real phone, and a photo straight from an
iPhone. The HEIC photos in the tests and the demo are generated, laid out the way
an iPhone stores them.

## Build it

With Rust and Node installed, from the root of this repository:

```console
npm ci --prefix web
npm run build:wasm --prefix web
npm ci --prefix packages/fitifact
npm run demo --prefix packages/fitifact
```

The last line builds the package and serves the page in the picture at
`http://127.0.0.1:4174/demo/`, under the strict policy above. To use the package
in a site of yours, run `npm pack` in this folder and install the `.tgz`.

To test it, in this folder: `npm test`, then `npm run build:bundlers` and
`npm run test:browser`.

## License

[Apache-2.0](../../LICENSE), except for the HEIC decoder.
[libheif](https://github.com/strukturag/libheif) and
[libde265](https://github.com/strukturag/libde265) are LGPL-3.0, and ship in a
file of their own. The build lists everything that ships, with its license, in
`dist/THIRD_PARTY_NOTICES.md`. Link that from your site's own notices.

HEIC is built on HEVC, a patented format. None of these licenses cover that, so
check what it means for your site.
