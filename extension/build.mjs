// Minimal, dependency-light build for the Augment MV3 extension.
// - Bundles each entry point with esbuild (no bare ESM in the content script).
// - Copies static assets (manifest, side panel HTML/CSS) into dist/.
// Usage:  node build.mjs           (one-shot build)
//         node build.mjs --watch   (rebuild on change)

import * as esbuild from "esbuild";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, watch } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const distDir = join(root, "dist");
const staticDir = join(root, "static");
const watchMode = process.argv.includes("--watch");

// Dev convenience: bake the repo-root .env's NON-SECRET config (provider, base URL, model)
// into the bundle as build-time defaults. The API key is deliberately EXCLUDED so it never
// appears outside .env; the key is entered in the side panel UI at runtime.
function readEnvDefaults() {
  const envPath = join(root, "..", ".env");
  const out = {};
  if (!existsSync(envPath)) return out;
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    if (/^\s*#/.test(line) || !line.includes("=")) continue;
    const idx = line.indexOf("=");
    const key = line.slice(0, idx).trim();
    // Never embed the API key in the bundle — it must live only in .env.
    if (key === "AUGMENT_API_KEY" || !/^AUGMENT_[A-Z_]+$/.test(key)) continue;
    out[key] = line.slice(idx + 1).trim();
  }
  return out;
}
const envDefaults = readEnvDefaults();

/** esbuild config per entry point. Content script must be IIFE (no module imports at runtime). */
const ENTRIES = [
  { entry: "src/background/service-worker.ts", outfile: "dist/service-worker.js", format: "esm" },
  { entry: "src/content/content-script.ts", outfile: "dist/content-script.js", format: "iife" },
  { entry: "src/sidepanel/sidepanel.ts", outfile: "dist/sidepanel.js", format: "iife" },
];

const common = {
  bundle: true,
  target: ["chrome114"],
  platform: "browser",
  sourcemap: true,
  logLevel: "info",
  define: { __AUGMENT_ENV__: JSON.stringify(envDefaults) },
};

function cleanDist() {
  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(distDir, { recursive: true });
}

function copyStatic() {
  if (!existsSync(staticDir)) return;
  for (const name of readdirSync(staticDir)) {
    const src = join(staticDir, name);
    const dest = join(distDir, name);
    cpSync(src, dest, { recursive: statSync(src).isDirectory() });
  }
  console.log("copied static assets");
}

async function run() {
  cleanDist();
  copyStatic();

  if (watchMode) {
    const contexts = await Promise.all(
      ENTRIES.map((e) =>
        esbuild.context({ ...common, entryPoints: [e.entry], outfile: e.outfile, format: e.format })
      )
    );
    await Promise.all(contexts.map((c) => c.watch()));
    watch(staticDir, { recursive: true }, () => copyStatic());
    console.log("watching for changes… (reload the extension in chrome://extensions after edits)");
  } else {
    await Promise.all(
      ENTRIES.map((e) =>
        esbuild.build({ ...common, entryPoints: [e.entry], outfile: e.outfile, format: e.format })
      )
    );
    console.log("build complete → dist/");
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
