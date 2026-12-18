import { expect, test } from "../ouro-fixtures";
import { openStory } from "./story";

test("a pane header keeps its actions at the end of the row", async ({ page }) => {
  await openStory(page, "layout-paneheader--in-context");
  const title = page.getByRole("heading", { level: 2, name: "Calendar" });
  const action = page.getByRole("button", { name: "New event" });
  const title_ = (await title.boundingBox())!;
  expect((await action.boundingBox())!.x).toBeGreaterThan(title_.x + title_.width);
});
