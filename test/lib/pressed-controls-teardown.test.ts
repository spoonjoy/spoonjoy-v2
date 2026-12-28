import { afterAll, expect, it, vi } from "vitest";
import { keepInReach } from "~/lib/pressed-controls";

vi.setConfig({ sequence: { hooks: "list" } });

const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");

it("disconnects a pending page watch after the test file", () => {
  keepInReach([], "lost-request");
  expect(disconnect).not.toHaveBeenCalled();
});

afterAll(() => {
  expect(disconnect).toHaveBeenCalled();
});
