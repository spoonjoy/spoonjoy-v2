// Signing in and signing up on narrow phones, signed out, with text at the usual size and at twice it, as a browser set
// to larger text shows it: nothing runs past the screen's edge, where the page would cut it off (#1488).
import { test, expect } from "./support/journey";
import { waitForHydration } from "./support/navigation";

for (const [path, title] of [["/login", "Sign in"], ["/signup", "Sign up"]] as const) {
  test(`${title} fits narrow phones at a large text size`, async ({ page }, testInfo) => {
    await page.goto(path);
    await waitForHydration(page);
    await expect(page.getByRole("heading", { level: 1, name: title, exact: true })).toBeVisible();
    for (const rootPx of [16, 32]) {
      await page.addStyleTag({ content: `:root { font-size: ${rootPx}px; }` });
      for (const width of [320, 344, 390]) {
        await page.setViewportSize({ width, height: 844 });
        const pastTheEdge = () =>
          page.evaluate(() =>
            [...document.querySelectorAll("main *, footer *")]
              .map((element) => ({ element, box: element.getBoundingClientRect() }))
              .filter(({ box }) => box.width > 2 && box.right > window.innerWidth + 0.5)
              .map(({ element, box }) => `${element.tagName} "${element.textContent!.trim().slice(0, 30)}" ends at ${Math.round(box.right)}`),
          );
        await expect.poll(pastTheEdge, `past the edge at ${width}px, text ${rootPx}px`).toEqual([]);
        await testInfo.attach(`${path.slice(1)}-${width}-text-${rootPx}`, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
      }
    }
  });
}
