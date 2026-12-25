import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { HEIC_LICENSE, notices } from "../../scripts/notices.mjs";
import { contentSites, SITES } from "./src/sites";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };
const mediabunny = JSON.parse(
  readFileSync(new URL("../../web/node_modules/mediabunny/package.json", import.meta.url), "utf8"),
) as { version: string };
const hosts = Object.keys(SITES).map((host) => `https://${host}/*`);
const ICONS = ["32x32.png", "64x64.png", "128x128.png"];

// Nothing leaves the extension: no remote code, no requests beyond its own files.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "worker-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors http: https:",
].join("; ");

function manifest(): Plugin {
  return {
    name: "fitifact-manifest",
    generateBundle() {
      const icons: Record<string, string> = {};
      for (const file of ICONS) {
        icons[file.split("x")[0]] = `icons/${file}`;
        this.emitFile({
          type: "asset",
          fileName: `icons/${file}`,
          source: readFileSync(new URL(`../desktop/src-tauri/icons/${file}`, import.meta.url)),
        });
      }
      this.emitFile({
        type: "asset",
        fileName: "manifest.json",
        source: JSON.stringify(
          {
            manifest_version: 3,
            name: "Fitifact",
            version: pkg.version.split("-")[0],
            version_name: pkg.version,
            description:
              "Makes a photo fit the upload box you're looking at, and videos fit Discord, Gmail, and WhatsApp Web. Runs on your device.",
            // The first Chrome where the card's address can change with every session.
            minimum_chrome_version: "130",
            icons,
            action: { default_title: "Fitifact", default_popup: "popup.html", default_icon: icons },
            // A click on Fitifact's button opens that one tab to it. It asks for no other site.
            permissions: ["activeTab", "scripting", "storage"],
            content_scripts: [{ matches: hosts, js: ["content.js"], run_at: "document_start" }],
            // Any page can hold the card, so no page may find out that Fitifact is there before it opens.
            web_accessible_resources: [{ resources: ["panel.html"], matches: ["http://*/*", "https://*/*"], use_dynamic_url: true }],
            content_security_policy: { extension_pages: CSP },
            // On a page with cross-origin isolation, the card can't start its engine without this.
            cross_origin_embedder_policy: { value: "require-corp" },
          },
          null,
          2,
        ),
      });
    },
  };
}

function licenses(): Plugin {
  const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  return {
    name: "fitifact-licenses",
    generateBundle() {
      const files = {
        LICENSE: readFileSync(at("../../LICENSE")),
        "LICENSE-libheif": readFileSync(HEIC_LICENSE),
        "THIRD_PARTY_NOTICES.md": notices({
          heic: "assets/wasm-bundle-*.js",
          heicChanges: "The JavaScript around it is minified.",
          engine: "assets/fitifact_wasm_bg-*.wasm and its JavaScript in assets/fitifact_wasm-*.js",
          rebuild: "apps/extension",
          others: [
            {
              title: "Video tools, in assets/media-*.js",
              text: `Mediabunny ${mediabunny.version}, unchanged, under the Mozilla Public License 2.0 at the end of this file. Its source\nis in https://www.npmjs.com/package/mediabunny/v/${mediabunny.version} and https://github.com/Vanilagy/mediabunny.`,
              name: `Mediabunny ${mediabunny.version}`,
              license: at("../../web/node_modules/mediabunny/LICENSE"),
            },
            {
              title: "Fonts, in assets/geist-*.woff2 and assets/geist-mono-*.woff2",
              text: "Geist Sans and Geist Mono, copyright 2024 The Geist Project Authors, under the SIL Open Font License 1.1 at the\nend of this file. Source: https://github.com/vercel/geist-font.",
              name: "Geist Sans and Geist Mono",
              license: at("../../web/public/brand/GEIST-LICENSE.txt"),
            },
          ],
        }),
      };
      for (const [fileName, source] of Object.entries(files)) this.emitFile({ type: "asset", fileName, source });
    },
  };
}

export default defineConfig(({ mode }) =>
  mode === "content"
    ? {
        // A content script can't be a module: one self-contained file, with the caps baked in.
        define: { __FITIFACT_SITES__: JSON.stringify(contentSites()) },
        build: {
          outDir: "dist",
          emptyOutDir: false,
          copyPublicDir: false,
          target: "es2022",
          lib: { entry: "src/content.ts", formats: ["iife"], name: "fitifactContent", fileName: () => "content.js" },
        },
      }
    : {
        publicDir: false,
        plugins: [manifest(), licenses()],
        define: {
          __FITIFACT_HEIC_APPROVED__: "true",
          __FITIFACT_VERSION__: JSON.stringify(pkg.version),
        },
        build: {
          outDir: "dist",
          emptyOutDir: true,
          target: "es2022",
          // Preloads made by a framed extension page go unused ("cross-world" mismatch); files are local anyway.
          modulePreload: false,
          rollupOptions: { input: { panel: "panel.html", popup: "popup.html" } },
        },
        worker: { format: "es" },
      },
);
