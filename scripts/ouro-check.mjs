#!/usr/bin/env node
// The daily Ouro check of a local production build (.github/workflows/ouro-check.yml), instead of a crawl of
// https://spoonjoy.app. It finds the pages, reads the waivers and keeps the issue with Ouro UI's own code for its live
// sites, checked out in .ouro-ui at the release this repository installs.
//
//   node scripts/ouro-check.mjs pages <config file>            prints the served app's pages, and writes the check's config
//   node scripts/ouro-check.mjs report <report.json> <run url>  opens, updates or closes the issue from the check's report
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const SERVED = { url: "http://localhost:8787/" };
/** What the issue is about: its title is "Ouro check: " and this. */
export const SITE = { url: "Spoonjoy's local build", repo: "spoonjoy/spoonjoy-v2" };

/** Fetches one page as Ouro UI's page finder reads it: null when it has none. */
export async function get(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  return response.ok ? { url: response.url, html: await response.text() } : null;
}

/** A seeded row gets a new id each run, so the issue names its route: otherwise each day's findings would all look new. */
export function routeOf(page) {
  return page.replace(SERVED.url.slice(0, -1), "").replace(/^\/(recipes|cookbooks|users)\/[^/]+/, "/$1/:id");
}

/** The findings the check fails on, each on its route. */
export function readFindings(text) {
  return JSON.parse(text).findings.filter((finding) => finding.gated).map((finding) => ({ ...finding, page: routeOf(finding.page) }));
}

export async function main([command, file, run], { liveSites, gh, waiversFile = "ouro-check.json", log = console.log }) {
  if (command === "pages" && file) {
    const pages = await liveSites.findPages(SERVED, { get, others: [] });
    const waivers = existsSync(waiversFile) ? readFileSync(waiversFile, "utf8") : undefined;
    writeFileSync(file, `${JSON.stringify(liveSites.configFor(SERVED, waivers), null, 2)}\n`);
    log(pages.join(" "));
  } else if (command === "report" && run) {
    log(liveSites.report(SITE, readFindings(readFileSync(file, "utf8")), run, gh));
  } else {
    throw new Error("usage: ouro-check.mjs pages <config file> | report <report.json> <run url>");
  }
}

/* istanbul ignore if -- the CLI entry */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2), {
    liveSites: await import(pathToFileURL(resolve(".ouro-ui/scripts/live-sites.mjs")).href),
    gh: (...args) => execFileSync("gh", args, { encoding: "utf8" }),
  });
}
