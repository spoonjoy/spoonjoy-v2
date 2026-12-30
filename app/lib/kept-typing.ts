/**
 * Keeps what a person typed and hasn't sent, and puts it back when they open the page again.
 *
 * It lives in this browser's local storage, by account and page, until it is sent or thrown away (Cancel, a closed
 * dialog, going to another page), or for a week. Passwords and codes are never kept, nor is anything under
 * `data-keep-typing="off"`. Fields in POST forms are kept; others only under `data-keep-typing="on"`.
 */

import { newBrowserId } from "~/lib/browser-id";
import { TYPING_STORAGE_PREFIX as PREFIX } from "~/lib/client-storage-schema";

const OWNER_KEY = `${PREFIX}owner`;
/** Set for a moment to tell the other tabs that the server took some text. */
const TAKEN_KEY = `${PREFIX}taken`;
const KEEP_FOR_MS = 7 * 24 * 60 * 60_000;
const VERSION = 2;
const KEEP_ATTRIBUTE = "data-keep-typing";
/** On a part of the page that can move or go, such as a recipe step: its id, so its text never lands in another. */
const PART_ATTRIBUTE = "data-typing-part";
const SETTLE_AFTER_MS = 1000;
/** How long a send may take to start, while the page's code for it arrives. */
const START_WITHIN_MS = 10_000;
const FIELDS = "input, textarea, select";
const INPUT_TYPES = new Set(["text", "url", "email", "tel", "number", "date", "time", "datetime-local"]);
/** Hidden inputs that say what a form is about, so a note for Monday never comes back in Tuesday's form. */
const SUBJECT = /^(intent|date|for|week|\w+Id)$/;

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

interface Kept {
  /** What the page showed when this was typed, or was sent since: it only replaces one of these. */
  from: string[];
  text: string;
  /** The same in each tab the text came back in, so that one tab can say it was sent. */
  id: string;
  /** When it was last edited. The newest edit is the one kept. */
  at: number;
}

interface Typed extends Kept {
  path: string;
  key: string;
  /** The edit this tab's copy came back from, or 0 when it was typed here. */
  base: number;
  /** On its way to the server, so not in storage: a page closed now must not offer to send it twice. */
  sent: boolean;
  lastSent?: string | undefined;
  /** Text that is finished with while the page still shows it. It isn't kept again until it is changed. */
  done?: string | undefined;
}

let account: string | null = null;
/** Whose typing this page last held, signed out or not. */
let lastAccount: string | null = null;
let routerBusy = false;
const fields = new Map<Field, Typed>();
const states = new Map<string, Typed>();
/** Sent, and the router hasn't finished with it: whether it has been busy since. */
const waiting = new Map<Typed, boolean>();
/** Fields tracked since the page loaded, so one drawn again isn't taken for one the server filled in. */
const seen = new Set<string>();

/** What each text box started with. Ouro's text box empties the browser's own record of it once it is drawn. */
const starts = new WeakMap<HTMLTextAreaElement, string>();

/** What was typed in text boxes before React took the page over: it writes the saved text back over that. */
const early = new Map<HTMLTextAreaElement, string>();
let stopNotingEarly = () => {};

/** Call just before React takes the page over. */
export function noteEarlyTyping(): void {
  const note = (event: Event) => { if (event.target instanceof HTMLTextAreaElement) early.set(event.target, event.target.value); };
  for (const box of document.querySelectorAll("textarea")) if (box.value !== box.defaultValue) early.set(box, box.value);
  document.addEventListener("input", note, true);
  stopNotingEarly = () => document.removeEventListener("input", note, true);
}

function putEarlyBack(): void {
  stopNotingEarly();
  for (const [box, text] of early) if (box.isConnected && box.value !== text) type(box, text);
  early.clear();
}

const nameIn = ({ path, key }: Pick<Typed, "path" | "key">) => `${path} ${key}`;

const pageKey = (path: string) => `${PREFIX}user:${encodeURIComponent(account ?? "")}:${path}`;

/** Runs a storage call that may be refused (private mode, a full disk). */
function storing<T>(call: () => T): T | undefined {
  try {
    return call();
  } catch {
    return undefined;
  }
}

function readPage(path: string): Record<string, Kept> | undefined {
  return storing(() => (account === null ? undefined : keptIn(path, localStorage.getItem(pageKey(path)))));
}

function keptIn(path: string, saved: string | null): Record<string, Kept> | undefined {
  if (saved === null) return undefined;
  const { v, kept } = JSON.parse(saved) as { v?: number; kept: Record<string, Kept> };
  return isTrusted(path, v) ? kept : undefined;
}

/**
 * Version 1 took a saved description for typing in an empty box: put back, it would undo a later save. A tab opened
 * before the update can still write it, so this is asked at each read.
 */
const isTrusted = (path: string, version: number | undefined) => version === VERSION || !/\/edit\/?$/.test(path);

function change(path: string, edit: (kept: Record<string, Kept>) => void): void {
  storing(() => {
    // Another tab signed out or changed account: this one must not write its text back.
    if (account === null || localStorage.getItem(OWNER_KEY) !== account) return;
    const kept = readPage(path) ?? {};
    edit(kept);
    if (Object.keys(kept).length === 0) localStorage.removeItem(pageKey(path));
    else localStorage.setItem(pageKey(path), JSON.stringify({ at: Date.now(), v: VERSION, kept }));
  });
}

const keptAt = ({ path, key }: Pick<Typed, "path" | "key">) => readPage(path)?.[key]?.at;

/** Leaves a newer edit from another tab alone. */
function forget(typed: Pick<Typed, "path" | "key" | "at">): void {
  const at = keptAt(typed);
  if (at !== undefined && at <= typed.at) change(typed.path, (kept) => { delete kept[typed.key]; });
}

function store(typed: Typed): void {
  if (typed.text === typed.done || (keptAt(typed) ?? 0) > typed.at) return;
  const { from, text, id, at } = typed;
  if (text === from[0]) forget(typed);
  else change(typed.path, (kept) => { kept[typed.key] = { from, text, id, at }; });
}

const tracked = () => [...fields.values(), ...states.values()];

/** What a person typed here, which makes it the newest edit. Text that was finished with starts a new draft. */
function edit(typed: Typed, text: string): void {
  if (text === typed.text) return;
  if (typed.done !== undefined) Object.assign(typed, { done: undefined, id: newBrowserId(), base: 0 });
  typed.text = text;
  typed.at = Math.max(Date.now(), typed.at + 1, (keptAt(typed) ?? 0) + 1);
  waiting.delete(typed);
  // Typed again after it was sent: this is new.
  typed.sent = false;
  store(typed);
}

/** Clears what other accounts left in this browser, everything once signed out, and what is over a week old. */
function clearOld(): void {
  storing(() => {
    const own = pageKey("");
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(`${PREFIX}user:`)) continue;
      const { at = 0, v } = storing(() => JSON.parse(localStorage.getItem(key)!) as { at?: number; v?: number }) ?? {};
      if (account === null || !key.startsWith(own) || !isTrusted(key, v) || Date.now() - at > KEEP_FOR_MS) localStorage.removeItem(key);
    }
    if (account === null) localStorage.removeItem(OWNER_KEY);
    else localStorage.setItem(OWNER_KEY, account);
  });
}

function isKept(field: Field): boolean {
  if (field instanceof HTMLInputElement && !INPUT_TYPES.has(field.type)) return false;
  if (/password|one-time-code/.test(field.autocomplete) || field.getAttribute("role") === "combobox") return false;
  const said = field.closest(`[${KEEP_ATTRIBUTE}]`)?.getAttribute(KEEP_ATTRIBUTE);
  return said ? said === "on" : isPost(field.form);
}

const isPost = (form: HTMLFormElement | null) => form?.getAttribute("method")?.toLowerCase() === "post";

const keptFields = () => [...document.querySelectorAll<Field>(FIELDS)].filter(isKept);

/** Names a field so that the same one is found when the page is opened again. */
function keyOf(field: Field, among: Field[]): string {
  const nameOf = (other: Field) => {
    const about = [...(other.form?.elements ?? [])].filter(
      (input): input is HTMLInputElement => input instanceof HTMLInputElement && input.type === "hidden" && SUBJECT.test(input.name),
    );
    return JSON.stringify([
      (other.form?.getAttribute("action") ?? "").split("?")[0],
      other.closest(`[${PART_ATTRIBUTE}]`)?.getAttribute(PART_ATTRIBUTE) ?? "",
      ...about.map((input) => `${input.name}=${input.value}`),
      other.name || other.labels?.[0]?.textContent || other.getAttribute("aria-label") || "",
    ]);
  };
  const name = nameOf(field);
  const same = among.filter((other) => nameOf(other) === name);
  return `${name}#${same.indexOf(field)}`;
}

/** Remembers what text boxes start with, before anybody can type in them. */
function noteStarts(startIn: (box: HTMLTextAreaElement) => string): void {
  for (const box of document.querySelectorAll("textarea")) if (!starts.has(box)) starts.set(box, startIn(box));
}

function startOf(field: Field): string {
  if (field instanceof HTMLTextAreaElement) return starts.get(field)!;
  if (!(field instanceof HTMLSelectElement)) return field.defaultValue;
  const options = [...field.options];
  return (options.find((option) => option.defaultSelected) ?? options[0])?.value ?? "";
}

/** Sets a field as typing would, so React's own state follows. */
function type(field: Field, text: string): void {
  const prototype = Object.getPrototypeOf(field) as Field;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, text);
  field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}

/** A draft that starts here, or carries on from what was kept. */
function draft(path: string, key: string, start: string, kept?: Kept): Typed {
  return { path, key, from: [start], text: start, id: newBrowserId(), at: 0, ...kept, base: kept?.at ?? 0, sent: false };
}

function track(field: Field, typed: Typed): Typed {
  fields.set(field, typed);
  seen.add(nameIn(typed));
  return typed;
}

/** Puts kept text back in the fields the page shows now: a dialog's fields only appear once it opens. */
function putBack(): void {
  // Drawn since: nobody has typed in these yet.
  noteStarts((box) => box.value);
  const path = window.location.pathname;
  const page = readPage(path);
  if (!page) return;
  const shown = keptFields();
  for (const field of shown) {
    if (fields.has(field)) continue;
    const key = keyOf(field, shown);
    const kept = page[key];
    if (!kept) continue;
    const { text } = kept;
    // Saved since, perhaps elsewhere: kept any longer, it would come back over what is saved next.
    if (startOf(field) === text && !seen.has(nameIn({ path, key }))) {
      forget({ path, key, at: kept.at });
      continue;
    }
    // A time that starts at "now" is different each time the form opens.
    const startsAtNow = field.type === "datetime-local";
    if (field.value !== text && !startsAtNow && !kept.from.includes(field.value)) continue;
    // A choice the page no longer offers.
    if (field instanceof HTMLSelectElement && ![...field.options].some((option) => option.value === text)) continue;
    track(field, draft(path, key, text, kept));
    if (field.value !== text) type(field, text);
  }
}

function noteTyping(event: Event): void {
  const field = event.target;
  if (!(field instanceof Element) || !field.matches(FIELDS) || !isKept(field as Field)) return;
  noteField(field as Field);
}

function noteField(field: Field, start = startOf(field)): void {
  const typed = fields.get(field) ?? track(field, draft(window.location.pathname, keyOf(field, keptFields()), start));
  edit(typed, field.value);
}

/** For a field that changes without a typing event, such as a number's + and −, once the page shows the change. */
export function typingChanged(field: Field, start: string): void {
  if (fields.has(field) || field.value !== start) noteField(field, start);
}

const errorShown = () => document.querySelector("[data-route-error]") !== null;

/** Lets go of fields the page no longer shows. One that was drawn again already has its text back. */
function letGo(): void {
  const gone = [...fields].filter(([field]) => !field.isConnected);
  if (gone.length === 0) return;
  for (const [field] of gone) fields.delete(field);
  putBack();
  const live = new Set([...fields.values()].map(nameIn));
  for (const [, typed] of gone) {
    if (live.has(nameIn(typed))) continue;
    // An error page took the form's place: nobody threw the text away.
    if (errorShown() && typed.path === window.location.pathname) store(typed);
    else leave(typed);
  }
}

/** Forgets text whose part of the page is gone. Gone unchanged after it was sent, it was taken. */
function leave(typed: Typed): void {
  if (typed.text === typed.lastSent) take(typed);
  else forget(typed);
}

/** Forgets text the page itself cleared or changed, such as a box emptied once its text was used. */
function forgetReplaced(): void {
  for (const [field, typed] of fields) {
    if (typed.sent || field.value === typed.text) continue;
    // A number written another way: 1.50 becomes 1.5 when its field is left.
    if (field.value !== "" && Number(field.value) === Number(typed.text)) {
      typed.text = field.value;
      store(typed);
      continue;
    }
    fields.delete(field);
    forget(typed);
  }
}

/** Keeps again what was sent without an answer, before a reload the person asked for. */
export function keepSent(): void {
  for (const typed of tracked()) {
    typed.sent = false;
    store(typed);
  }
}

/** Once the server answered: whatever the page still shows as typed wasn't taken, so it is kept again. */
function settle(): void {
  if (routerBusy) return;
  letGo();
  for (const typed of fields.values()) typed.sent = false;
  forgetReplaced();
  keepSent();
}

/** Takes what is being sent out of storage: a form's fields, or everything on the page, with the page's own state. */
export function sendTyping(form?: HTMLFormElement): void {
  const sent = [...[...fields].filter(([field]) => !form || field.form === form).map(([, typed]) => typed), ...states.values()];
  for (const typed of sent) {
    typed.sent = true;
    typed.lastSent = typed.text;
    // The same text sent once more, such as a second "Eggs", is unsent again until it is taken.
    typed.done = undefined;
    waiting.set(typed, false);
    window.setTimeout(() => waiting.delete(typed), START_WITHIN_MS);
    if (!typed.from.includes(typed.text)) typed.from = [...typed.from, typed.text];
    forget(typed);
  }
  // A send that was stopped before it reached the router never makes it busy.
  window.setTimeout(settle, SETTLE_AFTER_MS);
}

/** Lets go of a field whose text was used, such as ingredients once they are read. */
export function typingUsed(field: Field): void {
  const typed = fields.get(field);
  if (typed) finish(typed);
}

function finish(typed: Typed): void {
  typed.done = typed.text;
  forget(typed);
}

/** Finishes with text the server took, here and in the other tabs that show it. */
function take(typed: Typed): void {
  finish(typed);
  const taken: Taken = { page: pageKey(typed.path), key: typed.key, id: typed.id, text: typed.text, at: typed.at, base: typed.base };
  storing(() => {
    localStorage.setItem(TAKEN_KEY, JSON.stringify(taken));
    localStorage.removeItem(TAKEN_KEY);
  });
}

interface Taken {
  page: string;
  key: string;
  id: string;
  text: string;
  at: number;
  base: number;
}

/** The server took what the form with this write token sent, even when the form stays filled in. */
export function typingTaken(token: string): void {
  for (const [field, typed] of fields) {
    const theirs = [...(field.form?.elements ?? [])].some(
      (input) => input instanceof HTMLInputElement && input.type === "hidden" && input.value === token,
    );
    if (theirs && typed.text === typed.lastSent) take(typed);
  }
}

/** The server took this draft from another tab, so this one mustn't bring it back, unless it was changed here since. */
function noteOtherTab({ key, newValue }: StorageEvent): void {
  if (key !== TAKEN_KEY || newValue === null) return;
  const taken = JSON.parse(newValue) as Taken;
  for (const typed of tracked()) {
    if (pageKey(typed.path) !== taken.page || typed.key !== taken.key) continue;
    const olderCopy = typed.id === taken.id && typed.at <= (typed.at === typed.base ? taken.at : taken.base);
    if (olderCopy || typed.text === taken.text) finish(typed);
  }
}

export function setRouterBusy(busy: boolean): void {
  routerBusy = busy;
  if (busy) {
    // The page's code can take over a second to arrive before a send starts, and by then the text was kept again.
    for (const typed of waiting.keys()) {
      waiting.set(typed, true);
      typed.sent = true;
      typed.lastSent = typed.text;
      forget(typed);
    }
    return;
  }
  // Another request ending says nothing about a send that is still to start.
  for (const [typed, started] of waiting) if (started) waiting.delete(typed);
  const answered = tracked().filter(({ sent }) => sent);
  settle();
  // Still on the page once a finished form would have closed: it was refused, so leaving it later doesn't mean it was taken.
  window.setTimeout(() => {
    for (const typed of answered) if (!typed.sent) typed.lastSent = undefined;
  }, SETTLE_AFTER_MS);
}

/** Starts keeping this account's typing. Returns how to stop. */
export function keepTyping(userId: string | null): () => void {
  account = userId;
  clearOld();
  putEarlyBack();
  if (userId !== lastAccount) states.clear();
  if (userId === null) return () => {};
  const othersTyping = lastAccount !== null && lastAccount !== userId;
  lastAccount = userId;

  const onSubmit = (event: Event) => { if (isPost(event.target as HTMLFormElement)) sendTyping(event.target as HTMLFormElement); };
  const onReset = (event: Event) => {
    for (const [field, typed] of fields) {
      if (field.form !== event.target) continue;
      fields.delete(field);
      leave(typed);
    }
  };
  const onHide = () => {
    letGo();
    forgetReplaced();
    // Another tab threw this away, but here it still shows.
    for (const typed of tracked()) if (!typed.sent) store(typed);
  };
  const observer = new MutationObserver(() => {
    letGo();
    putBack();
  });

  // Somebody may have typed already, and these boxes still have the browser's record.
  noteStarts((box) => box.defaultValue);
  putBack();
  // Typed before the page was ready to listen.
  if (!othersTyping) for (const field of keptFields()) if (!fields.has(field) && field.value !== startOf(field)) noteField(field);

  observer.observe(document.body, { childList: true, subtree: true });
  document.addEventListener("input", noteTyping, true);
  document.addEventListener("change", noteTyping, true);
  document.addEventListener("submit", onSubmit, true);
  document.addEventListener("reset", onReset, true);
  document.addEventListener("visibilitychange", onHide);
  window.addEventListener("pagehide", onHide);
  window.addEventListener("storage", noteOtherTab);
  return () => {
    observer.disconnect();
    document.removeEventListener("input", noteTyping, true);
    document.removeEventListener("change", noteTyping, true);
    document.removeEventListener("submit", onSubmit, true);
    document.removeEventListener("reset", onReset, true);
    document.removeEventListener("visibilitychange", onHide);
    window.removeEventListener("pagehide", onHide);
    window.removeEventListener("storage", noteOtherTab);
    // The app's own error page took over: what was sent may not have arrived.
    keepSent();
    fields.clear();
  };
}

const stateKey = (name: string) => `state ${name}`;

/** Gives back what was kept for a part of the page that isn't a field, when the page still starts from the same value. */
export function bringBackState(name: string, start: string, giveBack: (text: string) => void): void {
  const path = window.location.pathname;
  const kept = readPage(path)?.[stateKey(name)];
  if (!kept?.from.includes(start)) return;
  if (!states.has(name)) states.set(name, draft(path, stateKey(name), start, kept));
  giveBack(kept.text);
}

export function noteState(path: string, name: string, start: string, text: string): void {
  const typed = states.get(name) ?? draft(path, stateKey(name), start);
  states.set(name, typed);
  edit(typed, text);
}

/** The part of the page is gone. Its text stays only when the page itself is still open, as behind an error page. */
export function dropState(path: string, name: string): void {
  const typed = states.get(name);
  states.delete(name);
  if (!typed) return;
  if (path === window.location.pathname) store(typed);
  else leave(typed);
}
