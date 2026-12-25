import { fileURLToPath } from "node:url";

/** Written as plain files, so the same small server can serve it. */
export default {
  output: "export",
  distDir: "../out/next",
  basePath: "/test/bundlers/out/next",
  turbopack: { root: fileURLToPath(new URL("..", import.meta.url)) },
};
