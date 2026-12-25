/** Installs the package the way npm would, then builds one small app with every bundler into out/. */
import { exec, execFileSync, execSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { build as vite } from "vite";
import webpack from "webpack";

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const installed = at("node_modules/fitifact");

rmSync(at("out"), { recursive: true, force: true });
rmSync(installed, { recursive: true, force: true });
mkdirSync(installed, { recursive: true });
mkdirSync(at("out"));
// Packing leaves out whatever npm would leave out. Linking the folder would hide a missing file,
// and would give the page a second React.
const { version } = JSON.parse(readFileSync(at("../../package.json"), "utf8"));
execSync("npm pack --silent --pack-destination test/bundlers/out", { cwd: at("../..") });
execFileSync("tar", ["-xzf", `out/fitifact-${version}.tgz`, "-C", "node_modules/fitifact", "--strip-components=1"], {
  cwd: at("."),
});

const page = readFileSync(at("index.html"), "utf8");
mkdirSync(at("out/webpack"));
writeFileSync(at("out/webpack/index.html"), page.replace('type="module" src="/main.js"', 'defer src="main.js"'));

await Promise.all([
  vite({ root: at("."), base: "./", logLevel: "warn", build: { outDir: "out/vite" } }),
  new Promise((resolve, reject) => {
    const config = {
      mode: "production",
      entry: at("main.js"),
      output: { path: at("out/webpack") },
      // It would warn that the engine and the HEIC decoder are large. A page loads them when needed.
      performance: { hints: false },
    };
    webpack(config, (error, stats) => {
      if (error || stats.hasErrors() || stats.hasWarnings()) reject(error ?? new Error(stats.toString("errors-warnings")));
      else resolve();
    });
  }),
  promisify(exec)("npx next build next", { cwd: at("."), env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" } }),
]);
