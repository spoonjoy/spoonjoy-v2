import { afterEach, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { pressOrigin, type PressOrigin } from "~/lib/ouro/press-origin";

const hosts: HTMLElement[] = [];
afterEach(() => hosts.splice(0).forEach((host) => host.remove()));

function button(): { el: HTMLButtonElement; origins: PressOrigin[] } {
  const el = document.body.appendChild(document.createElement("button"));
  el.textContent = "Go";
  hosts.push(el);
  const origins: PressOrigin[] = [];
  el.addEventListener("click", (event) => origins.push(pressOrigin(event)));
  return { el, origins };
}

it("reads a mouse click as a pointer press", async () => {
  const { el, origins } = button();
  await userEvent.click(el);
  expect(origins).toEqual(["pointer"]);
});

it("reads Enter and Space on a focused control as keyboard presses, and the next bare click as assistive technology's", async () => {
  const { el, origins } = button();
  el.focus();
  await userEvent.keyboard("{Enter}");
  await userEvent.keyboard(" ");
  await expect.poll(() => origins).toEqual(["keyboard", "keyboard"]);
  await expect.poll(() => pressOrigin({ detail: 0, target: el })).toBe("assistive-technology");
  el.click();
  expect(origins).toEqual(["keyboard", "keyboard", "assistive-technology"]);
});

it("reads a click with no position and no key down as assistive technology's, and a key down elsewhere as no help", async () => {
  const { el, origins } = button();
  const other = button();
  el.click();
  other.el.focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => other.origins).toEqual(["keyboard"]);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  el.click();
  expect(origins).toEqual(["assistive-technology", "assistive-technology"]);
});

it("ignores other keys", async () => {
  const { el, origins } = button();
  el.focus();
  await userEvent.keyboard("a");
  el.click();
  expect(origins).toEqual(["assistive-technology"]);
});

it("forgets a key that was never released once a pointer presses or focus leaves", async () => {
  const { el, origins } = button();
  const other = button();
  el.focus();
  el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await userEvent.click(other.el);
  el.click();
  el.focus();
  el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  el.blur();
  el.click();
  expect(origins).toEqual(["assistive-technology", "assistive-technology"]);
});

const down = (el: Element, key = "Enter") => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
const stopping = (el: Element, type: string) => el.addEventListener(type, (event) => event.stopPropagation());

it("reads a click on no element, with no key down, as assistive technology's", () => {
  expect(pressOrigin({ detail: 0, target: null })).toBe("assistive-technology");
});

it("does not take a key other than Enter or Space for a press", () => {
  const { el, origins } = button();
  down(el, "a");
  el.click();
  expect(origins).toEqual(["assistive-technology"]);
});

it("sees a key down that the control stops from bubbling", () => {
  const { el, origins } = button();
  stopping(el, "keydown");
  down(el);
  el.click();
  expect(origins).toEqual(["keyboard"]);
});

it("sees a key up that the control stops from bubbling", async () => {
  const { el, origins } = button();
  stopping(el, "keyup");
  down(el);
  el.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
  await expect.poll(() => pressOrigin({ detail: 0, target: el })).toBe("assistive-technology");
  el.click();
  expect(origins).toEqual(["assistive-technology"]);
});

it("ends a key that was never released at a pointer press, even one the control stops and that moves no focus", () => {
  const { el, origins } = button();
  stopping(el, "pointerdown");
  down(el);
  el.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  el.click();
  expect(origins).toEqual(["assistive-technology"]);
});

it("ends a key that was never released when focus leaves, even when the control stops the event", () => {
  const { el, origins } = button();
  stopping(el, "focusout");
  el.focus();
  down(el);
  el.blur();
  el.click();
  expect(origins).toEqual(["assistive-technology"]);
});

it("clears Enter's mark synchronously on keyup, so an immediate virtual click reads as assistive technology's (#6551)", () => {
  const { el, origins } = button();
  el.focus();
  down(el, "Enter");
  el.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
  el.click();
  expect(origins).toEqual(["assistive-technology"]);
});
