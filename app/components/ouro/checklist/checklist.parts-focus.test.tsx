import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { ChecklistItem, ChecklistRoot } from "~/components/ouro/checklist/checklist-parts";
import { act } from "~/lib/ouro/testing/act";
import { pressTab } from "~/lib/ouro/testing/tab";

it("shows keyboard focus when a checklist is built from parts alone", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(() => root.render(<ChecklistRoot label="Steps"><ChecklistItem label="First" checked={false} onCheckedChange={() => {}} /></ChecklistRoot>));
    const control = host.querySelector<HTMLElement>('[role="checkbox"]')!;
    await pressTab();
    expect(document.activeElement).toBe(control);
    expect(getComputedStyle(control).outlineStyle).toBe("solid");
  } finally {
    await act(() => root.unmount());
    host.remove();
  }
});
