/** Serves the built package, the demo, the test pages and the fixtures under a strict security policy. */
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";

const PACKAGE = fileURLToPath(new URL("..", import.meta.url));
const ELSEWHERE = {
  fixtures: fileURLToPath(new URL("../../../fixtures/image", import.meta.url)),
  brand: fileURLToPath(new URL("../../../web/public/brand", import.meta.url)),
};
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
};
// The README asks a site to allow the script, worker and connect sources. The rest is for these pages.
const POLICY = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self'",
  "connect-src 'self'",
  "img-src 'self' blob:",
  "style-src 'self'",
  "form-action 'self'",
].join("; ");

const built = await rolldown({
  input: join(PACKAGE, "test/pages/dropzone.jsx"),
  platform: "browser",
  transform: { define: { "process.env.NODE_ENV": '"development"' } },
});
const { output } = await built.generate({ codeSplitting: false });

createServer(async (request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url, "http://localhost").pathname));
  // Next to the package's own files, because that is where its workers are looked for.
  if (request.url === "/dist/dropzone-page.js") {
    response.writeHead(200, { "Content-Security-Policy": POLICY, "Content-Type": TYPES[".js"] });
    return response.end(output[0].code);
  }
  if (path.endsWith("favicon.ico")) return response.writeHead(204).end();
  const [, first, ...rest] = path.split(/[\\/]/);
  if (first === "") return response.writeHead(302, { Location: "/demo/" }).end();
  const page = /[\\/]$/.test(path) ? "index.html" : "";
  const file = first in ELSEWHERE ? join(ELSEWHERE[first], ...rest) : join(PACKAGE, path, page);
  const found = await stat(file).catch(() => null);
  if (!found?.isFile()) return response.writeHead(404).end();
  let policy = POLICY;
  // Next.js puts scripts and styles of its own inside the page. A strict site gives those a nonce.
  if (path.includes("next")) policy = policy.replaceAll(/(script|style)-src/g, "$& 'unsafe-inline'");
  if (first === "demo") policy += "; font-src 'self'";
  response.writeHead(200, {
    "Content-Security-Policy": policy,
    "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
    "Cache-Control": "no-store",
  });
  createReadStream(file).pipe(response);
}).listen(4174, "127.0.0.1", () => console.log("The demo is at http://127.0.0.1:4174/demo/"));
