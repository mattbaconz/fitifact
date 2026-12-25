/**
 * Writes dist/. It needs what `npm --prefix ../../web run build:wasm` makes, and web/node_modules
 * for the HEIC decoder: this package and fitifact.com run the same engine and the same decoder.
 */
import { readFileSync } from "node:fs";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import ts from "typescript";
import { HEIC_LICENSE, HEIC_NOTICE, notices } from "../../scripts/notices.mjs";

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const PAGE = ["index", "auto", "react-dropzone"];

// The page tells the worker where the engine is. Its loader must not name a file that a site's
// bundler would then look for a second time.
const ENGINE_ADDRESS = /new URL\((['"])fitifact_wasm_bg\.wasm\1, import\.meta\.url\)/;
const addressFromThePage = {
  name: "engine-address-from-the-page",
  transform(code, id) {
    if (!id.endsWith("fitifact_wasm.js")) return null;
    if (!ENGINE_ADDRESS.test(code)) throw new Error("fitifact_wasm.js names its engine in a new way");
    return code.replace(ENGINE_ADDRESS, "undefined");
  },
};

// The HEIC decoder asks whether it runs in Node. Answered here, because webpack answers yes to half
// of the questions and then leaves the rest of that code to fail in the browser.
const NOT_NODE = Object.fromEntries(["__filename", "__dirname", "process", "define"].map((name) => [name, "undefined"]));

async function bundle(names, output) {
  const build = await rolldown({
    input: Object.fromEntries(names.map((name) => [name, at(`src/${name}.ts`)])),
    external: ["react", "react-dropzone"],
    platform: "browser",
    transform: { define: NOT_NODE },
    plugins: [addressFromThePage],
    resolve: { extensionAlias: { ".js": [".ts", ".js"] } },
  });
  await build.write({ dir: at("dist"), format: "esm", ...output });
  await build.close();
}

await rm(at("dist"), { recursive: true, force: true });
await Promise.all([
  bundle(PAGE, { chunkFileNames: "[name].js" }),
  // One file per worker, so there is nothing else for a site to find and serve.
  bundle(["photo-worker"], { codeSplitting: false }),
  bundle(["heic-worker"], { codeSplitting: false, banner: HEIC_NOTICE }),
  cp(at("../../web/src/wasm/fitifact_wasm_bg.wasm"), at("dist/fitifact_wasm_bg.wasm")),
  cp(at("../../LICENSE"), at("dist/LICENSE")),
  cp(HEIC_LICENSE, at("dist/LICENSE-libheif")),
]);
await writeFile(
  at("dist/THIRD_PARTY_NOTICES.md"),
  notices({
    heic: "heic-worker.js",
    heicChanges: "Its checks for Node.js are compiled out of the JavaScript around it.",
    engine: "fitifact_wasm_bg.wasm and photo-worker.js",
    rebuild: "packages/fitifact",
    others: [fileSelector()],
  }),
);

for (const name of [...PAGE, "fitted"]) {
  const { outputText, diagnostics } = ts.transpileDeclaration(await readFile(at(`src/${name}.ts`), "utf8"), {
    fileName: `${name}.ts`,
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  });
  if (diagnostics?.length) throw new Error(ts.formatDiagnostics(diagnostics, ts.createCompilerHost({})));
  await writeFile(at(`dist/${name}.d.ts`), outputText);
}

function fileSelector() {
  const folder = at("node_modules/file-selector");
  const name = `file-selector ${JSON.parse(readFileSync(join(folder, "package.json"), "utf8")).version}`;
  return {
    title: "Drop zone, in react-dropzone.js",
    text: `${name}, under its license at the end of this file.`,
    name,
    license: join(folder, "LICENSE"),
  };
}
