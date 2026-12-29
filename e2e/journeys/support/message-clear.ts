// Checks that a message leaves the part of the page a person needs next in reach.
import type { Locator, Page } from "@playwright/test";
import { expect } from "./journey";

/** The message has stopped moving, all of it shows, and none of it is over this part of the page. */
export async function expectClear(message: Locator, part: Locator) {
  await expect(message).toBeInViewport({ ratio: 1 });
  await expect
    .poll(async () => {
      const moving = await message.evaluateAll((elements) => elements.some((element) => element.getAnimations().some((animation) => animation.playState === "running")));
      if (moving) return "still moving";
      const [over, under] = [await message.boundingBox(), await part.boundingBox()];
      if (!over || !under) return "not on the page";
      const apart = over.y + over.height <= under.y || under.y + under.height <= over.y || over.x + over.width <= under.x || under.x + under.width <= over.x;
      return apart ? "clear" : "covered";
    })
    .toBe("clear");
}

/** Presses the middle of the button where it is. A locator's click would first scroll the button clear of what covers it. */
export async function pressInPlace(page: Page, button: Locator, isMobile: boolean) {
  const box = (await button.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await (isMobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
}
