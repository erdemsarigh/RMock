/**
 * Makes the bundled CLI hard to read before the panel serves it. Vite writes the readable bundle;
 * this rewrites that one file in place. The source under src/ stays readable and is what we maintain.
 *
 * It runs javascript-obfuscator through its command-line tool rather than its Node API: the API
 * trips over reflect-metadata when imported from an ES module. Globals (including the
 * `import … from "node:*"` bindings) are left named so the module keeps working, and console output
 * is kept so the tool still prints its status to the user.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const bin = join(dirname(require.resolve("javascript-obfuscator/package.json")), "bin", "javascript-obfuscator");
const file = new URL("../panel/dist/rmock-tunnel.mjs", import.meta.url).pathname;

const options = {
  target: "node",
  "rename-globals": "false", // keep the top-level import bindings intact, or the module breaks
  "disable-console-output": "false", // the CLI talks to the user through the console
  compact: "true",
  simplify: "true",
  "identifier-names-generator": "mangled",
  "numbers-to-expressions": "true",
  "control-flow-flattening": "true",
  "control-flow-flattening-threshold": "0.6",
  "string-array": "true",
  "string-array-threshold": "0.8",
  "string-array-encoding": "base64",
  "string-array-calls-transform": "true",
  "split-strings": "true",
  "split-strings-chunk-length": "8",
  "transform-object-keys": "true",
  seed: "1", // one input gives one output, so the build is reproducible
};
const args = [bin, file, "--output", file, ...Object.entries(options).flatMap(([k, v]) => [`--${k}`, v])];
const result = spawnSync(process.execPath, args, { stdio: "inherit" });
if (result.status !== 0) process.exit(result.status ?? 1);
