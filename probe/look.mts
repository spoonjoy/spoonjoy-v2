import { mkdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { chromium, devices } from "@playwright/test";

const [check, shots, want] = process.argv.slice(2);
const { findFirstRunIssues } = await import(pathToFileURL(resolve(check)).href);
mkdirSync(shots, { recursive: true });
const browser = await chromium.launch();
let found = 0, seen = 0, broken = 0;
for (const path of ["/", "/recipes", "/search", "/cookbooks"]) {
  const page = await (await browser.newContext({ ...devices["Pixel 7"], serviceWorkers: "block", baseURL: "http://localhost:5199" })).newPage();
  const answer = await page.goto(path, { waitUntil: "networkidle" });
  // What Chrome does by itself once a site can be installed. Nothing on the page is pressed.
  await page.waitForTimeout(3000);
  await page.evaluate(() => window.dispatchEvent(Object.assign(new Event("beforeinstallprompt", { cancelable: true }), { prompt: () => Promise.resolve(), userChoice: Promise.resolve({ outcome: "dismissed" }) })));
  await page.waitForTimeout(1500);
  const card = await page.getByRole("heading", { name: "Install Spoonjoy" }).count();
  const issues = (await page.evaluate(findFirstRunIssues, { nothingPressed: true })).filter((i: { rule: string }) => i.rule === "opens-unasked");
  // The same card in Spanish, and parked past the edge.
  const read = async () => (await page.evaluate(findFirstRunIssues, { nothingPressed: true })).filter((i: { rule: string }) => i.rule === "opens-unasked").map((i: { element: string }) => i.element);
  const words = await page.evaluate(() => { const b = document.querySelector("[data-ouro=install-prompt] [data-ouro-part=dismiss]"); if (b) b.textContent = "Ahora no"; return b?.textContent; });
  console.log(`  - dismiss reads ${words}: ${JSON.stringify(await read())}`);
  await page.screenshot({ path: `${shots}/${path.slice(1) || "home"}.png` });
  console.log(`- ${path} (${answer?.status()}, now ${new URL(page.url()).pathname}): install card ${card ? "shown" : "not shown"}; opens-unasked ${issues.length ? "FOUND " + JSON.stringify(issues) : "found nothing"}`);
  await page.evaluate(() => { const c = document.querySelector<HTMLElement>("[data-ouro=install-prompt]"); if (c) { c.style.left = "110vw"; c.style.right = "auto"; } });
  console.log(`  - parked at 110vw: ${JSON.stringify(await read())}`);
  seen += card; found += issues.length; broken += answer?.status() === 200 ? 0 : 1;
}
await browser.close();
const right = broken === 0 && (want === "found" ? found > 0 && seen > 0 : found === 0);
console.log(`\n**${right ? "As expected" : "NOT as expected"}:** wanted ${want}, card shown on ${seen} pages, ${found} issues, ${broken} pages that did not load.`);
process.exit(right ? 0 : 1);
