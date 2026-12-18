import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { FieldControl, FieldLabel, FieldRoot } from "~/components/ouro/field/field-parts";
import { act } from "~/lib/ouro/testing/act";
import { pressTab } from "~/lib/ouro/testing/tab";

it("shows keyboard focus when a field is built from parts alone", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(() => root.render(<FieldRoot name="email"><FieldLabel>Email</FieldLabel><FieldControl /></FieldRoot>));
    const control = host.querySelector("input")!;
    await pressTab();
    expect(document.activeElement).toBe(control);
    expect(getComputedStyle(control).outlineStyle).toBe("solid");
  } finally {
    await act(() => root.unmount());
    host.remove();
  }
});
