/**
 * The license notices for a product that ships Fitifact's engine and HEIC decoder without the rest of
 * fitifact.com: the npm package and the browser extension. Both builds write them out fresh, so the
 * crates and their versions are always the ones that were built.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

const HEIC = join(root, "web/node_modules/libheif-js");
const { version: heicVersion } = JSON.parse(readFileSync(join(HEIC, "package.json"), "utf8"));
const HEIC_SOURCE = `https://github.com/catdad-experiments/libheif-js/tree/${heicVersion}`;
/** Stays in the decoder's file when a bundler makes it smaller, because its license wants a notice. */
export const HEIC_NOTICE = `/*! Contains libheif and libde265, LGPL-3.0-or-later. Source: ${HEIC_SOURCE} */`;
/** Has to ship as LICENSE-libheif, next to the notices. */
export const HEIC_LICENSE = join(HEIC, "libheif-wasm/LICENSE");

/**
 * Names everything that ships besides Fitifact's own code, with each license text that has to come along.
 * `heic` and `engine` name the files that hold those parts, `heicChanges` says what the build does to
 * the decoder, and `rebuild` is the folder to build again after a change to it. Each of `others` is a
 * part that only this product has.
 */
export function notices({ heic, heicChanges, engine, rebuild, others: more }) {
  const target = "wasm32-unknown-unknown";
  const cargo = (...args) => execFileSync("cargo", [...args, "--locked"], { cwd: root, encoding: "utf8", maxBuffer: 1e9 });
  const tree = ["-p", "fitifact-wasm", "--target", target, "-e", "normal,no-proc-macro", "--prefix", "none", "--format", "{p}"];
  const shipped = new Set(cargo("tree", ...tree).split(/\r?\n/).map((line) => line.split(" ").slice(0, 2).join(" ")));
  const crates = JSON.parse(cargo("metadata", "--format-version", "1", "--filter-platform", target)).packages.filter(
    ({ name, version, source }) => source && shipped.has(`${name} v${version}`),
  );

  const apache = [];
  const others = [];
  const texts = [];
  for (const { name, version, license, manifest_path } of crates) {
    // Where a crate offers a choice, Fitifact takes Apache-2.0, which it ships once.
    const isApache = /Apache-2\.0/.test(license) && !license.includes(" AND ");
    (isApache ? apache : others).push(`${name} ${version}`);
    const folder = dirname(manifest_path);
    const files = readdirSync(folder).filter((file) =>
      (isApache ? /^notice/i : /^(licen[sc]e|copying|notice)(?!.*apache)/i).test(file),
    );
    if (!isApache && files.length === 0) throw new Error(`${name} has no text for its license, ${license}`);
    const text = files.map((file) => readFileSync(join(folder, file), "utf8").trim()).join("\n\n");
    if (text) texts.push([`${name} ${version}`, text]);
  }
  if (apache.length === 0 || others.length === 0) throw new Error("cargo no longer names the engine's crates this way");
  texts.push(...more.map(({ name, license }) => [name, readFileSync(license, "utf8")]));

  return `# Third-party notices

Fitifact's own code is under the Apache License 2.0, in [LICENSE](LICENSE). The parts below come from others.

## HEIC decoder, in ${heic}

- libheif-js ${heicVersion}, which holds libheif and libde265 as WebAssembly. That part is unchanged.
  ${heicChanges}
- License: LGPL-3.0-or-later, in [LICENSE-libheif](LICENSE-libheif)
- Source: ${HEIC_SOURCE}, https://github.com/strukturag/libheif and https://github.com/strukturag/libde265
- To use a version you changed, put it in \`web/node_modules/libheif-js\` of https://github.com/mattbaconz/fitifact, then
  run \`npm run build\` in \`${rebuild}\`.

## Engine, in ${engine}

Under the Apache License 2.0, in [LICENSE](LICENSE): the Rust standard library, ${apache.sort().join(", ")}.

Under the licenses at the end of this file: ${others.sort().join(", ")}.
${more.map(({ title, text }) => `\n## ${title}\n\n${text}\n`).join("")}
## License texts
${texts.map(([title, text]) => `\n### ${title}\n\n\`\`\`text\n${text.replaceAll("\r", "").trim()}\n\`\`\`\n`).join("")}`;
}
