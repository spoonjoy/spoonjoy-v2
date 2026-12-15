#!/usr/bin/env node
// Fails a built Storybook in which a chunk would preload the preview's own entry, iframe-*.js.
//
// iframe.html runs that entry with a <script type="module">. When another chunk dynamically imports a
// module that needs code living in the entry, Vite lists the entry among that import's preload
// dependencies, and its preload helper then adds <link rel="modulepreload" href="…/iframe-*.js">
// for a file the page already loaded: the helper only looks for an existing <link>, not a <script>.
// WebKit reports such a link a few seconds after load ("was preloaded using link preload but not
// used"), which the warning policy rejects, so whether a spec fails depends on how long it runs.
// .storybook/main.ts keeps the entry out of every preload list; this check proves the build has none.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ENTRY_SCRIPT = /<script\b[^>]*\btype="module"[^>]*\bsrc="\.\/assets\/(iframe-[^"/]+\.js)"/;
const PRELOAD_LIST = /\bm\.f=\[([^\]]*)\]/g;

/** The preview's entry script in a built Storybook, from its iframe.html. */
export function storybookEntry(dir) {
  const match = ENTRY_SCRIPT.exec(readFileSync(path.join(dir, "iframe.html"), "utf8"));
  if (!match) throw new Error(`${dir}/iframe.html loads no ./assets/iframe-*.js module script`);
  return match[1];
}

/** The chunks under assets/ whose preload lists name the entry. */
export function entryPreloaders(dir) {
  const entry = storybookEntry(dir);
  const assets = path.join(dir, "assets");
  const found = [];
  for (const name of readdirSync(assets).filter((file) => file.endsWith(".js")).sort()) {
    const text = readFileSync(path.join(assets, name), "utf8");
    for (const [, list] of text.matchAll(PRELOAD_LIST)) {
      const deps = [...list.matchAll(/"([^"]+)"/g)].map(([, dep]) => path.posix.basename(dep));
      if (deps.includes(entry)) {
        found.push(name);
        break;
      }
    }
  }
  return { entry, chunks: found };
}

export function main(argv, { log = console.log } = {}) {
  const [dir] = argv;
  if (!dir) {
    log("usage: node scripts/check-storybook-preloads.mjs <built Storybook directory>");
    return 2;
  }
  const { entry, chunks } = entryPreloaders(dir);
  for (const chunk of chunks) log(`${dir}/assets/${chunk} preloads the entry ${entry}, which iframe.html already runs.`);
  const one = chunks.length === 1;
  log(`Storybook preloads: ${chunks.length} chunk${one ? " preloads" : "s preload"} the entry ${entry}.`);
  return chunks.length ? 1 : 0;
}

/* istanbul ignore if -- @preserve CLI boundary delegates to the tested main above. */
if (import.meta.url === pathToFileURL(String(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
