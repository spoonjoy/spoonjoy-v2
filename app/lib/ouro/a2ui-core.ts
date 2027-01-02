export const COMPOSED_VERSION = "1";

// Vendored from ourostack/ouro-ui-core v1.18.42: src/composed.mts, src/mcp-app.mts, src/a2ui.mts, src/fluid.mts, dist/composed/ouro-screen.mts, joined into one file by scripts/core-bundle.mts
// with the imports between them taken out. Never edit it: run `node scripts/core-bundle.mts --update <tag>`.

// COMPOSED_VERSION above is the version of Ouro's composed-UI tree. (No comment goes before the first statement:
// shadcn's CLI drops it when web's registry installs this file.)
//
// Ouro's own composed UI: what an agent may put on a person's screen, independent of the format it arrived in. It holds
// the component specs, the action and consent rules for a composed button, the tree every renderer draws, the
// validator for that tree, and what a press sends. Decision: docs/decisions/2026-11-14-composed-ui-own-tree.md.
//
// Formats are adapters at the edge. A2UI (src/a2ui.mts) turns a message stream into this tree, and MCP Apps
// (src/mcp-app.mts) carries a tree, or an A2UI stream, to a host. A renderer draws the tree and nothing else, so adding or
// dropping a format costs one adapter, never a renderer or a catalog.
//
// It imports nothing, so it runs in a browser, a server or a test as it is. Apps vendor it from a release as
// `ouro-composed.mts`, beside each adapter they use.

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type Obj = { [k: string]: Json };

// ---------------------------------------------------------------------------------------------------------------
// The components
// ---------------------------------------------------------------------------------------------------------------

/** A prop's kind: what the validator checks and what the resolver produces. */
export type PropKind =
  | { kind: "string" } // DynamicString
  | { kind: "strings" } // DynamicStringList
  | { kind: "children" } // ChildList
  | { kind: "enum"; values: readonly string[]; default: string }
  | { kind: "boolean"; default: boolean } // DynamicBoolean
  | { kind: "level"; default: number } // integer 1 to 3
  | { kind: "terms" } // [{ term, detail }] or a binding to one
  | { kind: "action" } // ActionButton.action
  | { kind: "input" } // ActionButton.input
  | { kind: "path" }; // DataBinding: where a field writes the person's answer, a JSON pointer

export interface Prop {
  description: string;
  required?: boolean;
  type: PropKind;
}

export interface ComponentSpec {
  /** For an agent: what it is and when to use it. One line. */
  description: string;
  props: Readonly<Record<string, Prop>>;
}

const TONES = ["neutral", "info", "success", "warning", "danger"] as const;

/**
 * Ouro HX's catalog components, named as on web. A component joins only when web and Apple both render it and a
 * conformance case covers it. `ActionButton` joins an app's catalog, with the app's actions.
 */
export const COMPONENTS: Readonly<Record<string, ComponentSpec>> = Object.freeze({
  Card: {
    description: "A raised surface that groups one thing's content; its children stack vertically, as in a vertical Stack. Padding is 24 points and the corner is the theme's xl step, 1.4 times its scaled radius (card.spec.json).",
    props: { children: { description: "What the card holds, top to bottom.", required: true, type: { kind: "children" } } },
  },
  Stack: {
    description: "Lays children out in a column or a row with HX spacing. In a column, children keep their own width from the leading edge, and cards, images, alerts, fields and separators fill it. In a row, children keep their own size, centred on their line.",
    props: {
      children: { description: "What the stack holds, in order.", required: true, type: { kind: "children" } },
      direction: { description: "vertical stacks top to bottom; horizontal lays out a row that wraps.", type: { kind: "enum", values: ["vertical", "horizontal"], default: "vertical" } },
      gap: { description: "Space between children, from HX's spacing scale.", type: { kind: "enum", values: ["none", "small", "medium", "large"], default: "medium" } },
    },
  },
  Heading: {
    description: "A title. Level 1 is a card's or page's title, 2 a section, 3 a subsection. Their base font sizes are 30, 24 and 20 points, in the theme's heading font at semibold; they follow the person's text-size setting (standard/hx/composed-appearance.md).",
    props: {
      text: { description: "The heading's words.", required: true, type: { kind: "string" } },
      level: { description: "1, 2 or 3.", type: { kind: "level", default: 2 } },
    },
  },
  Text: {
    description: "A paragraph of plain text.",
    props: {
      text: { description: "The words, plain text without Markdown.", required: true, type: { kind: "string" } },
      tone: { description: "muted for secondary text such as a byline or a note.", type: { kind: "enum", values: ["default", "muted"], default: "default" } },
    },
  },
  Image: {
    description: "A picture with a description for people who can't see it.",
    props: {
      url: { description: "The image's https URL.", required: true, type: { kind: "string" } },
      description: { description: "What the picture shows, for a screen reader; never \"image of\".", required: true, type: { kind: "string" } },
      aspect: { description: "The frame's shape; the picture fills it.", type: { kind: "enum", values: ["landscape", "square", "portrait", "wide"], default: "landscape" } },
    },
  },
  Badge: {
    description: "A short label for a status or a category, such as \"Vegetarian\". neutral is a solid secondary badge: its fill and words use the theme's secondary and secondary-foreground unchanged in light and dark (badge.spec.json).",
    props: {
      text: { description: "One to three words.", required: true, type: { kind: "string" } },
      tone: { description: "neutral unless the label is a status.", type: { kind: "enum", values: TONES, default: "neutral" } },
    },
  },
  List: {
    description: "A list of short plain-text items, such as ingredients or steps.",
    props: {
      items: { description: "The items, in order.", required: true, type: { kind: "strings" } },
      ordered: { description: "true numbers the items, for steps that happen in order.", type: { kind: "boolean", default: false } },
    },
  },
  DescriptionList: {
    description: "Pairs of a term and its detail, such as \"Time\" and \"25 min\".",
    props: { items: { description: "The pairs, each { term, detail }.", required: true, type: { kind: "terms" } } },
  },
  Separator: {
    description: "A hairline between groups of content.",
    props: {},
  },
  Alert: {
    description: "A message the person should notice: a warning, an error, a success or information.",
    props: {
      title: { description: "One line saying what happened.", required: true, type: { kind: "string" } },
      text: { description: "What to do about it, if anything.", type: { kind: "string" } },
      tone: { description: "How serious it is.", type: { kind: "enum", values: ["info", "success", "warning", "danger"], default: "info" } },
    },
  },
  TextField: {
    description: "A field the person types an answer into. It starts with what the data model holds at value and writes their answer there; bind an ActionButton's input to the same path, and pressing it sends what they typed.",
    props: {
      label: { description: "What the field asks for, in a few words, such as \"Servings\".", required: true, type: { kind: "string" } },
      value: { description: "Where the answer goes, as a JSON pointer into the data model, such as /servings.", required: true, type: { kind: "path" } },
      hint: { description: "One line under the field saying what to enter, when the label isn't enough.", type: { kind: "string" } },
      type: { description: "text for words; number when the answer is a number, which the field writes as one.", type: { kind: "enum", values: ["text", "number"], default: "text" } },
      multiline: { description: "true for a longer answer over several lines, such as a note.", type: { kind: "boolean", default: false } },
    },
  },
  Checkbox: {
    description: "A yes-or-no choice the person ticks. It starts with what the data model holds at value and writes true or false there.",
    props: {
      label: { description: "The choice, said so that ticking it means yes, such as \"Make it vegetarian\".", required: true, type: { kind: "string" } },
      value: { description: "Where the answer goes, as a JSON pointer into the data model, such as /vegetarian.", required: true, type: { kind: "path" } },
      hint: { description: "One line under the choice, when the label isn't enough.", type: { kind: "string" } },
    },
  },
  Select: {
    description: "One choice from a short list. It starts with what the data model holds at value and writes the chosen option there, as text.",
    props: {
      label: { description: "What the person is choosing, in a few words, such as \"Oven\".", required: true, type: { kind: "string" } },
      value: { description: "Where the choice goes, as a JSON pointer into the data model, such as /oven.", required: true, type: { kind: "path" } },
      options: { description: "The choices, in order, as the person reads them.", required: true, type: { kind: "strings" } },
      hint: { description: "One line under the list, when the label isn't enough.", type: { kind: "string" } },
    },
  },
});

/** The components a person answers with: each writes to the data model at its `value`. */
export const INPUT_COMPONENTS: readonly string[] = Object.freeze(["TextField", "Checkbox", "Select"]);

export const ACTION_BUTTON: ComponentSpec = {
  description: "A button for one of the app's declared actions. Its label and what pressing it does come from the action, so you choose only the action, the input you prepared and its emphasis.",
  props: {
    action: { description: "The action's id.", required: true, type: { kind: "action" } },
    input: { description: "The input you prepared, by field name; a value may bind to the data model with {\"@path\"}, and one bound to a field the person fills in is read when they press. Never give input to a person-only action.", type: { kind: "input" } },
    emphasis: { description: "primary for the one main action on a surface; secondary for the rest.", type: { kind: "enum", values: ["primary", "secondary"], default: "secondary" } },
  },
};

/**
 * A button that changes what a surface shows, such as the next step or a look at the ingredients, and asks the app to
 * do nothing: pressing it sends one of the surface's own events to its Fluid program (src/fluid.mts), never an action,
 * so it needs no consent. It joins a catalog with a program (`fluidCatalog`), not HX's components, until Apple's tree
 * view draws it. Decision: docs/decisions/2026-12-14-ouro-fluid.md.
 */
export const VIEW_BUTTON: ComponentSpec = {
  description: "A button that changes what this surface shows, such as the next step or a look at the ingredients; it never asks the app to do anything.",
  props: {
    label: { description: "What pressing it shows, in a few words, such as \"Next step\".", required: true, type: { kind: "string" } },
    event: { description: "The surface's own event it sends, by name.", required: true, type: { kind: "string" } },
    value: { description: "What it sends with the event, such as the name of the item it picks.", type: { kind: "string" } },
    emphasis: { description: "primary for the one main control on a surface; secondary for the rest.", type: { kind: "enum", values: ["primary", "secondary"], default: "secondary" } },
    current: { description: "true when it stands for what the surface shows now, such as the item picked.", type: { kind: "boolean", default: false } },
  },
};

// ---------------------------------------------------------------------------------------------------------------
// The action and consent rules for a composed button
// ---------------------------------------------------------------------------------------------------------------

/** An action's consent class (src/actions.mts). */
export type Consent = "read" | "write" | "consequential" | "person-only";
/** What pressing an action's button does: run it, confirm then run it, or hand the person to the app's own screen. */
export type Press = "run" | "confirm" | "handoff";

export const pressOf = (consent: Consent): Press => (consent === "person-only" ? "handoff" : consent === "consequential" ? "confirm" : "run");

/** The typed refusal every agent door answers a person-only action with (src/actions.mts `refusal`), as JSON. */
export interface Refusal {
  ax: "outcome/1";
  action: string;
  state: "refused";
  summary: string;
  error: { code: "person-only"; exit: number; thing: string; problem: string; fix: null; message: string };
  [k: string]: unknown;
}

/** An action as the catalog carries it, for renderers that have only the catalog. */
export interface CatalogAction {
  consent: Consent;
  press: Press;
  label: string;
  description: string;
  /** For a consequential action: the question its confirm card asks, word for word (`actionText`); the description when absent. */
  confirm?: string;
  input: Record<string, { label: string; kind: "string" | "number" | "integer" | "boolean" | "enum"; optional: boolean; values?: string[]; shownAs?: string }>;
  /** For a person-only action: where the person does it, and the refusal every agent door answers. */
  personOnly?: { how: string; refusal: Refusal };
}

/** What a renderer needs from a catalog, in any format: its id, its components and what each action's button does. */
export interface Catalog {
  catalogId: string;
  components: Record<string, ComponentSpec>;
  actions: Record<string, CatalogAction>;
}

/**
 * The components an agent's catalog may never hold: a dot in a name means a part of an app's own screens
 * (src/screen.mts), which a card could use to pretend to be the app. Whatever takes an agent's catalog checks it.
 */
export function agentCatalogProblems(cat: Pick<Catalog, "components">): TreeProblem[] {
  return Object.keys(cat.components ?? {})
    .filter((name) => name.includes("."))
    .map((name) => ({ path: `/components/${name}`, message: `${name} is a screen part, not for an agent's catalog. Fix: remove it from the agent's catalog.` }));
}

/**
 * HX's components, plus ActionButton when the catalog has actions, plus the app's own `local` components. A catalog
 * can't widen or replace HX's specs: a local component has a name HX doesn't (`localComponentProblems`).
 */
export const componentsFor = (actions: Readonly<Record<string, CatalogAction>>, local: Readonly<Record<string, ComponentSpec>> = {}): Record<string, ComponentSpec> => ({
  ...COMPONENTS,
  ...(Object.keys(actions).length ? { ActionButton: ACTION_BUTTON } : {}),
  ...local,
});

const LOCAL_KINDS = ["string", "strings", "children", "enum", "boolean", "level", "terms"];

/**
 * Why an app's own components can't join its catalog, or an empty list when they can. A local component is data, a
 * name, a line for the agent and typed props; it draws with a renderer the app registers, so it can't hold an action,
 * an input or a data binding, which are what carry consent, and it can't take HX's name.
 */
export function localComponentProblems(local: unknown): string[] {
  if (!isObj(local)) return ["components is an object of { name: spec }."];
  const problems: string[] = [];
  for (const [name, spec] of Object.entries(local)) {
    const at = `component ${name}`;
    if (!/^[A-Z][A-Za-z0-9]*$/.test(name)) problems.push(`${at}: a name starts with a capital letter and holds letters and digits.`);
    if (Object.hasOwn(COMPONENTS, name) || name === "ActionButton" || name === "ViewButton") problems.push(`${at}: ${name} is Ouro HX's. Fix: give your own component another name, such as App${name}.`);
    if (!isObj(spec) || typeof spec.description !== "string" || !spec.description || !isObj(spec.props)) {
      problems.push(`${at}: is { description, props }.`);
      continue;
    }
    for (const [key, prop] of Object.entries(spec.props)) {
      if (!/^[a-z][A-Za-z0-9]*$/.test(key) || key in Object.prototype) {
        problems.push(`${at}: prop ${key} starts with a lower-case letter, holds letters and digits, and isn't a built-in such as constructor or toString.`);
        continue;
      }
      const t = isObj(prop) && isObj(prop.type) ? prop.type : undefined;
      if (!isObj(prop) || typeof prop.description !== "string" || !t || typeof t.kind !== "string") problems.push(`${at}: prop ${key} is { description, type: { kind } }.`);
      else if (!LOCAL_KINDS.includes(t.kind)) problems.push(`${at}: prop ${key} is ${t.kind}; a local component's props are ${LOCAL_KINDS.join(", ")}.`);
      else if (t.kind === "enum" && !(Array.isArray(t.values) && t.values.length > 0 && t.values.every((v) => typeof v === "string") && t.values.includes(t.default as string))) problems.push(`${at}: prop ${key} is an enum with values and a default among them.`);
      else if ((t.kind === "boolean" && typeof t.default !== "boolean") || (t.kind === "level" && ![1, 2, 3].includes(t.default as number))) problems.push(`${at}: prop ${key} needs its default.`);
    }
  }
  return problems;
}

/** Why an agent can't press a button through the screen, whatever the format asked: agents use their own doors. */
export function agentPressProblem(cat: Catalog, name: unknown): { message: string; refusal?: Refusal } {
  const a = typeof name === "string" ? own(cat.actions, name) : undefined;
  if (a?.personOnly) return { message: a.personOnly.refusal.summary, refusal: a.personOnly.refusal };
  if (a) return { message: `${name} is an action, and agents run actions through their own tool (MCP ${name}), not through the person's screen.` };
  return { message: `This catalog has no functions an agent may call${typeof name === "string" ? `, so ${name} is not one` : ""}.` };
}

// ---------------------------------------------------------------------------------------------------------------
// The names a screen reader speaks and voice control listens for
// ---------------------------------------------------------------------------------------------------------------

// ---- Ouro HX's accessible-name rule (standard/hx/accessible-names.md). src/accessible-name.mts is its source, and
// ---- pnpm hx:names copies it into src/actions.mts, src/composed.mts, src/chat-choice.mts and src/ideas.mts byte for byte. Begin.

/** What can be wrong with an accessible name, in the order the rule checks it. */
export type NameProblem = "empty" | "not-one-line" | "no-letter-or-number" | "machine-id" | "visible-words-missing";

/** A machine id found in text: its kind, as Ouro check's `machine-id` rule names it, and the id. */
export interface MachineId {
  kind: "a GUID" | "a hex id" | "a token";
  id: string;
}

// A line break, a tab or another control character: a name is read as one line.
const NAME_BREAK = /[\p{Cc}\p{Zl}\p{Zp}]/u;
// A letter or a number, in any script: something a screen reader reads as a word and a person can say.
const NAME_SAYABLE = /[\p{L}\p{N}]/u;
// Web's machine-id detectors (Ouro check's `machine-id` rule), with \w written out so every kit's regex engine reads them alike.
const NAME_GUID = /(?<![A-Za-z0-9_-])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![A-Za-z0-9_-])/i;
const NAME_HEX = /(?<![A-Za-z0-9_#])(?=[0-9a-f]*[0-9])(?=[0-9a-f]*[a-f])[0-9a-f]{7,}(?![A-Za-z0-9_])/i;
const NAME_TOKEN = /(?<![A-Za-z0-9_+/=-])[A-Za-z0-9+/_-]{20,}={0,2}(?![A-Za-z0-9_+/=-])/g;

/**
 * The first machine id in some text, or null (standard/hx/machine-ids.md): a GUID; a hex run of 7 or more characters
 * with a letter and a digit, such as a commit hash; or a token of 20 or more letters and digits that switches between
 * lowercase, uppercase and digits as a random string does. A colour (`#3b82f6`), a version, a path and a slug with a
 * word in it pass.
 */
export function machineIdIn(text: string): MachineId | null {
  const guid = NAME_GUID.exec(text);
  if (guid) return { kind: "a GUID", id: guid[0] };
  const hex = NAME_HEX.exec(text);
  if (hex) return { kind: "a hex id", id: hex[0] };
  for (const [t] of text.matchAll(NAME_TOKEN)) {
    if (!/[0-9]/.test(t) || !/[a-z]/.test(t) || !/[A-Z]/.test(t)) continue;
    if (t.includes("/") && !/[+=]/.test(t)) continue;
    if (/[-_]/.test(t) && t.split(/[-_]/).some((part) => /^[A-Za-z]{4,}$/.test(part))) continue;
    const kind = (c: string) => (/[0-9]/.test(c) ? 0 : /[a-z]/.test(c) ? 1 : /[A-Z]/.test(c) ? 2 : 3);
    let switches = 0;
    for (let i = 1; i < t.length; i++) if (kind(t.charAt(i)) !== kind(t.charAt(i - 1))) switches++;
    if (switches >= 6 && switches / t.length >= 0.3) return { kind: "a token", id: t };
  }
  return null;
}

/**
 * The words voice control listens for in some text, in order: W3C's label-in-name algorithm (ACT rule 2ee8b8), in the
 * order axe-core runs it, made to give the same words on every kit. A symbol (™, ©, an emoji) becomes a space first, so
 * it never turns into letters. Then the text is put in Unicode's NFKD form and lowercased, with ß read as ss, final ς
 * as σ and dotless ı as i, as axe-core's case folding reads them; words in round brackets are left out, as people don't
 * usually say them; and combining marks are dropped, so an accent, a point or a vowel sign doesn't change a word. A run
 * of letters that have case, and digits, is a word. A letter of a script without case (Chinese, Japanese, Thai, Hebrew,
 * Arabic) is a word by itself, since such a script may not put spaces between words, and anything else (a space, a
 * hyphen, an apostrophe) ends a word.
 */
export function nameWords(text: string): string[] {
  let folded = text.replace(/\p{S}/gu, " ").normalize("NFKD").toLowerCase();
  folded = folded.replace(/\u00df/g, "ss").replace(/\u03c2/g, "\u03c3").replace(/\u0131/g, "i");
  for (let before = ""; before !== folded; ) [before, folded] = [folded, folded.replace(/\([^()]*\)/g, " ")];
  const words: string[] = [];
  let word = "";
  for (const c of folded.replace(/\p{M}/gu, "")) {
    if (/[\p{Lu}\p{Ll}\p{Lt}\p{N}]/u.test(c)) word += c;
    else {
      if (word) words.push(word);
      word = "";
      if (/[\p{Lm}\p{Lo}]/u.test(c)) words.push(c);
    }
  }
  if (word) words.push(word);
  return words;
}

/** Whether `want` appears in `have` as a run of whole words, in its order; nothing to want is always there. */
function nameIncludes(have: readonly string[], want: readonly string[]): boolean {
  for (let i = 0; i + want.length <= have.length; i++) if (want.every((w, j) => have[i + j] === w)) return true;
  return false;
}

/**
 * Every way a name breaks the rule, in order; empty when it is well formed. `visible` is the words the control shows,
 * when it shows any: the name includes them, in their order, so a person using voice control can say what they see.
 * An empty name has only that problem.
 */
export function nameProblems(name: unknown, visible?: string): NameProblem[] {
  if (typeof name !== "string" || name.trim() === "") return ["empty"];
  const problems: NameProblem[] = [];
  if (NAME_BREAK.test(name)) problems.push("not-one-line");
  if (!NAME_SAYABLE.test(name)) problems.push("no-letter-or-number");
  if (machineIdIn(name)) problems.push("machine-id");
  if (visible !== undefined && !nameIncludes(nameWords(name), nameWords(visible))) problems.push("visible-words-missing");
  return problems;
}

/**
 * What is wrong with a name, as sentences a developer reads, each with its fix; undefined when it is well formed. It
 * reads after the name's own field: `label is empty, so a screen reader says only what kind of thing it is. Fix: …`.
 */
export function nameFault(name: unknown, visible?: string): string | undefined {
  const said = nameProblems(name, visible).map((p) => {
    if (p === "empty") return "is empty, so a screen reader says only what kind of thing it is. Fix: the words a person sees on it, or a few words saying what it does.";
    if (p === "not-one-line") return "breaks the line or holds a tab or another control character. Fix: one line of plain words.";
    if (p === "no-letter-or-number") return "holds no letter or number, so a screen reader reads out symbols and a person using voice control has nothing to say. Fix: words, such as \"Close\" for ×.";
    if (p === "machine-id") {
      const found = machineIdIn(String(name));
      return `holds ${found?.kind ?? "a machine id"}, ${JSON.stringify(found?.id ?? "")}, which no person can read or say (standard/hx/machine-ids.md). Fix: the thing's name, a title or plain words; keep the id in code.`;
    }
    return `leaves out ${JSON.stringify(visible)}, the words it shows, so voice control can't find it by what a person sees. Fix: include those words in their order, best at the start.`;
  });
  return said.length ? said.map((s, i) => (i ? `It also ${s}` : s)).join(" ") : undefined;
}

// ---- End of Ouro HX's accessible-name rule.

// ---------------------------------------------------------------------------------------------------------------
// The tree every renderer draws
// ---------------------------------------------------------------------------------------------------------------

/** A value bound to the data model: `{ "@path": "/servings" }`. In a tree, the path is absolute. */
export const isBinding = (v: unknown): v is { "@path": string } => isObj(v) && typeof v["@path"] === "string" && Object.keys(v).length === 1;

/** A pointer segment that would reach an object's prototype instead of the data: never followed or written. */
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const segments = (pointer: string) => pointer.replace(/^\//, "").split("/").map((k) => k.replace(/~1/g, "/").replace(/~0/g, "~"));

/** Whether no segment of a pointer, absolute or relative, names an object's prototype (ouro-ui-core#91). */
export const isSafePointer = (pointer: string): boolean => !segments(pointer).some((k) => UNSAFE_KEYS.has(k));

/** Whether a pointer stays in the data: absolute, and safe. */
export const isDataPointer = (pointer: string): boolean => pointer.startsWith("/") && isSafePointer(pointer);

/** Reads a JSON pointer (RFC 6901). A missing value is undefined, and so is anything the data doesn't itself hold. */
export function getPointer(data: Json, pointer: string): Json | undefined {
  if (pointer === "" || pointer === "/") return data;
  let cur: Json | undefined = data;
  for (const raw of pointer.replace(/^\//, "").split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(cur)) cur = /^\d+$/.test(key) ? cur[Number(key)] : undefined;
    else if (cur && typeof cur === "object") cur = Object.hasOwn(cur, key) ? (cur as Obj)[key] : undefined;
    else return undefined;
    if (cur === undefined) return undefined;
  }
  return cur;
}

/**
 * Writes a JSON pointer, creating objects on the way; null deletes. It returns a copy and leaves `data` as it was. A
 * pointer with a segment that names an object's prototype writes nothing.
 */
export function setPointer(data: Json, pointer: string, value: Json): Json {
  if (pointer === "" || pointer === "/") return value === null ? {} : value;
  const keys = segments(pointer);
  if (keys.some((k) => UNSAFE_KEYS.has(k))) return data;
  const root: Json = data && typeof data === "object" ? structuredClone(data) : {};
  let cur = root as Obj | Json[];
  keys.forEach((k, i) => {
    const last = i === keys.length - 1;
    const container = cur as Obj & Json[];
    const index = Array.isArray(cur) && /^\d+$/.test(k) ? Number(k) : k;
    if (last) {
      if (value === null) {
        if (Array.isArray(cur) && typeof index === "number") cur.splice(index, 1);
        else delete (cur as Obj)[k];
      } else (container as unknown as Record<string | number, Json>)[index] = value;
      return;
    }
    const next = Object.hasOwn(container, index) ? (container as unknown as Record<string | number, Json>)[index] : undefined;
    if (!next || typeof next !== "object") (container as unknown as Record<string | number, Json>)[index] = {};
    cur = (container as unknown as Record<string | number, Json>)[index] as Obj;
  });
  return root;
}

/** A value as text: numbers and booleans as written, null and missing as "", others as JSON (A2UI's conversion too). */
export function asText(v: Json | undefined): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

/** The input fields a confirm sheet has a row for, in order: each prepared one, less a name that stands in for an id. */
function confirmKeys(a: CatalogAction, input: Obj): string[] {
  const names = new Set(Object.entries(a.input).filter(([k, f]) => Object.hasOwn(input, k) && f.shownAs !== undefined && Object.hasOwn(a.input, f.shownAs)).map(([, f]) => f.shownAs!));
  return Object.keys(a.input).filter((k) => Object.hasOwn(input, k) && !names.has(k));
}

/**
 * The rows of a confirm sheet: each prepared input with the person's label. An id shows its name (the app's resolver,
 * else the sibling `shownAs` names, else the value itself), with the id as `raw` when the name replaced it; a name
 * field that stands in for an id has no row of its own. Only an id field (one with `shownAs`) shows a name; every
 * other row shows exactly what will be sent.
 */
function confirmFields(action: string, a: CatalogAction, input: Obj, options: ResolveOptions): { label: string; value: string; raw?: string; bind?: string }[] {
  return confirmKeys(a, input)
    .map((k) => [k, a.input[k]!] as const)
    .map(([k, f]) => {
      // The person's own answer, read when they press (resolveButton): it shows as they wrote it.
      const bound = input[k];
      if (isBinding(bound)) return { label: f.label, value: "", bind: bound["@path"] };
      const raw = asText(input[k]);
      const sibling = f.shownAs !== undefined ? own(input, f.shownAs) : undefined;
      const prepared = typeof sibling === "string" && sibling.trim() !== "" ? sibling.trim() : undefined;
      // Only an id field (one with shownAs) shows a name; every other row shows exactly what will be sent.
      const value = (f.shownAs !== undefined ? (options.label?.({ action, field: k, value: raw, input }) ?? prepared) : undefined) ?? raw;
      return value === raw ? { label: f.label, value } : { label: f.label, value, raw };
    });
}

/** What a resolver is asked to name: one prepared input of a button that confirms. */
export interface LabelContext {
  action: string;
  field: string;
  /** The prepared value, as text: the id. */
  value: string;
  /** Every prepared input of the button. */
  input: Obj;
}

export interface ResolveOptions {
  /**
   * The app's own word for an id, from its own data, such as a recipe's title for `rcp_lemon_orzo`; undefined to leave it
   * to the field's `shownAs`, then to the value itself. It is asked for each id field a confirm sheet shows (one whose
   * catalog input has `shownAs`), and wins over what the agent prepared, since the agent's text is the one thing the
   * person can't check. Every other row shows exactly what will be sent.
   */
  label?: (context: LabelContext) => string | undefined;
}

/**
 * A node of the composed tree: the component, its props with every value resolved and every default filled, and its
 * children. An adapter produces it; every renderer draws exactly it. An ActionButton's label, consent, press, confirm
 * sheet and handoff come from the catalog (`actionButtonProps`), never from the format.
 */
export interface ComposedNode {
  /** The component's id, which a press names as its source. A template's instances share it. */
  id: string;
  component: string;
  props: Obj;
  children: ComposedNode[];
}

/** The props of an ActionButton for an action and the input an agent prepared: everything else comes from the catalog. */
export function actionButtonProps(cat: Catalog, action: string, prepared: Obj, options: ResolveOptions = {}): Obj {
  const a = cat.actions[action]!;
  const input: Obj = a.personOnly ? {} : prepared;
  const props: Obj = { action, label: a.label, consent: a.consent, press: a.press, input };
  if (a.press === "confirm") props.confirm = { title: a.label, description: a.confirm ?? a.description, fields: confirmFields(action, a, input, options) };
  if (a.personOnly) props.handoff = a.personOnly.how;
  return props;
}

/** A problem in a composed tree: a JSON pointer into it, and one sentence; the typed refusal when one applies. */
export interface TreeProblem {
  path: string;
  message: string;
  refusal?: Refusal;
}

/** A JSON object (not null, not an array). The A2UI adapter uses it too, so the modules declare no name twice. */
export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * A catalog entry by a name a sender chose, only when the catalog itself has it: `constructor` or `toString` is never a
 * component, an action or an input field (ouro-ui-core#91).
 */
export const own = <T,>(record: Readonly<Record<string, T>>, key: string): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);
const BUTTON_PROPS = ["action", "label", "consent", "press", "input", "confirm", "handoff", "emphasis", "@label"];
/** The prop holding the words each component shows as its own, which an `@label` naming it must include (WCAG 2.5.3). */
const SHOWN_WORDS: Readonly<Record<string, string>> = Object.freeze({ ActionButton: "label", ViewButton: "label", TextField: "label", Checkbox: "label", Select: "label", Heading: "text", Text: "text", Badge: "text", Alert: "title" });
/** The prop that names each control and picture when no `@label` does: what a screen reader speaks for it. */
const NAMED_BY: Readonly<Record<string, string>> = Object.freeze({ ActionButton: "label", ViewButton: "label", TextField: "label", Checkbox: "label", Select: "label", Image: "description" });

/**
 * A node's names against Ouro HX's accessible-name rule (`name.well-formed`): its `@label`, which includes the words the
 * node shows, so a person using voice control can say what they see; else the prop that names a control or a picture;
 * and each of a Select's options, which a person picks by its name.
 */
function nodeNameProblems(problems: TreeProblem[], component: string, props: Record<string, unknown>, at: string): void {
  const check = (key: string, what: string, value: unknown, visible?: string) => {
    const fault = nameFault(value, visible);
    if (fault) problems.push({ path: `${at}/props/${key}`, message: `${what} ${fault}` });
  };
  const shown = own(SHOWN_WORDS, component);
  const visible = shown === undefined ? undefined : props[shown];
  if (typeof props["@label"] === "string") check("@label", "@label", props["@label"], typeof visible === "string" ? visible : undefined);
  else {
    const key = own(NAMED_BY, component);
    if (key !== undefined && typeof props[key] === "string") check(key, key, props[key]);
  }
  if (component === "Select" && Array.isArray(props.options)) props.options.forEach((o, i) => typeof o === "string" && check(`options/${i}`, `option ${i + 1}`, o));
}

function checkProp(problems: TreeProblem[], key: string, p: Prop, v: unknown, at: string): void {
  const t = p.type;
  const bad = (expected: string) => problems.push({ path: at, message: `${key} is ${expected}, got ${JSON.stringify(v)}.` });
  switch (t.kind) {
    case "string":
      if (typeof v !== "string") bad("text");
      break;
    case "strings":
      if (!Array.isArray(v) || !v.every((s) => typeof s === "string")) bad("a list of text");
      break;
    case "boolean":
      if (typeof v !== "boolean") bad("true or false");
      break;
    case "enum":
      if (typeof v !== "string" || !t.values.includes(v)) bad(`one of ${t.values.join(", ")}`);
      break;
    case "level":
      if (v !== 1 && v !== 2 && v !== 3) bad("1, 2 or 3");
      break;
    case "path":
      if (typeof v !== "string" || !isDataPointer(v)) bad("a JSON pointer into the data model, such as /servings");
      else {
        // The renderer writes the person's answer there (text, a number, true or false), so it is held to the same depth.
        const deep = writeTooNested(v, null, at, at);
        if (deep) problems.push(deep);
      }
      break;
    case "terms":
      if (!Array.isArray(v) || !v.every((it) => isObj(it) && typeof it.term === "string" && typeof it.detail === "string" && Object.keys(it).length === 2)) bad("a list of { term, detail } text");
      break;
    case "children":
    case "action":
    case "input":
      break;
  }
}

/**
 * A confirm sheet's rows against the rows the catalog gives for the prepared input: the same fields, in order, with the
 * catalog's labels, and each row showing what will be sent (its `raw`, or its `value` when it has none) or, for a bound
 * input, the same binding. Only the words shown for an id may differ, since the app's own resolver names it.
 */
function confirmRowProblems(problems: TreeProblem[], id: string, a: CatalogAction, input: Obj, rows: unknown[], at: string): void {
  const expected = confirmFields(id, a, input, {});
  const keys = confirmKeys(a, input);
  const bad = () => problems.push({ path: at, message: `${id}'s confirm sheet shows a row for each prepared input, with its label and the value that will be sent; the catalog's rows are ${JSON.stringify(expected)}.` });
  if (rows.length !== expected.length) return void bad();
  rows.forEach((row, i) => {
    const want = expected[i]!;
    if (!isObj(row) || row.label !== want.label) return void bad();
    if (want.bind !== undefined) {
      if (row.bind !== want.bind || row.raw !== undefined) bad();
    } else if (row.bind !== undefined || typeof row.value !== "string") bad();
    // An id field may show a name, with the id beside it; any other row shows exactly what will be sent.
    else if (a.input[keys[i]!]!.shownAs !== undefined ? (row.raw ?? row.value) !== (want.raw ?? want.value) : row.value !== want.value || row.raw !== undefined) bad();
  });
}

/**
 * How many lists and objects deep a value core's validators read may nest (ouro-ui-core#205). It is counted from the
 * value a validator is given (a stream, a tree or an update), which is one deep when it is a list or an object, and a
 * value that holds itself nests without end. Each validator checks it first, without recursion, so none of its walks
 * that recurse can exhaust the stack. A value written into the data model counts one level more for each segment of
 * its pointer, so nothing a validator accepts leaves the data model deeper either. Every kit refuses past it with the
 * same words once it adopts it (ourostack/ouro-ui-windows#102, ourostack/ouro-ui-android#109,
 * ourostack/ouro-ui-apple#316); its JSON reader must read deeper than this, so that its validator does the refusing.
 */
export const MAX_NESTING = 256;

/**
 * Where a value first nests more than MAX_NESTING lists and objects deep, in the order JSON.stringify writes it, or
 * undefined. `above` is how many lists and objects the value sits inside. The walk keeps its own stack, so a value of
 * any depth gets an answer, and a list or object inside itself is too deep where it first holds itself.
 */
export function tooNestedAt(value: unknown, at = "", above = 0): string | undefined {
  const open = new Set<object>();
  const stack: { node: Record<string, unknown>; keys: string[]; next: number; at: string }[] = [];
  const enter = (v: unknown, p: string): string | undefined => {
    if (typeof v !== "object" || v === null) return undefined;
    if (above + stack.length >= MAX_NESTING || open.has(v)) return p;
    open.add(v);
    stack.push({ node: v as Record<string, unknown>, keys: Object.keys(v), next: 0, at: p });
    return undefined;
  };
  let found = enter(value, at);
  while (found === undefined && stack.length) {
    const top = stack[stack.length - 1]!;
    const key = top.keys[top.next++];
    if (key === undefined) {
      open.delete(top.node);
      stack.pop();
    } else found = enter(top.node[key], `${top.at}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`);
  }
  return found;
}

/** The problem every validator gives where a value nests past MAX_NESTING, in the words every kit shares. */
export const tooNested = (path: string): TreeProblem => ({ path, message: `This value is more than ${MAX_NESTING} lists and objects deep; nest less.` });

/**
 * The problem with writing `value` at `pointer` when it would leave the data model nested past MAX_NESTING, or undefined.
 * setPointer puts the value inside one list or object per segment, making each the data lacks, even to delete. A
 * pointer that alone goes past the limit is refused at `pointerAt`; otherwise the value is, where it first goes past.
 */
export function writeTooNested(pointer: string, value: unknown, pointerAt: string, valueAt: string): TreeProblem | undefined {
  const depth = pointer === "" || pointer === "/" ? 0 : segments(pointer).length;
  if (depth > MAX_NESTING) return { path: pointerAt, message: `This pointer goes more than ${MAX_NESTING} lists and objects deep; nest less.` };
  const at = tooNestedAt(value, valueAt, depth);
  return at === undefined ? undefined : tooNested(at);
}

/**
 * Every problem in a composed tree against a catalog: each component is the catalog's, each prop is resolved and of its
 * kind, each name is well formed (Ouro HX's accessible-name rule), and each ActionButton is exactly what the catalog
 * says its action's button is, so no adapter and no sender can relabel a button or loosen its consent. A tree nested
 * past MAX_NESTING has that one problem. An empty list means it renders.
 */
export function validateTree(cat: Catalog, node: unknown, path = ""): TreeProblem[] {
  // Checked first, without recursion, so the walk below can't exhaust the stack.
  const nested = tooNestedAt(node, path);
  if (nested !== undefined) return [tooNested(nested)];
  const problems: TreeProblem[] = [];
  const visit = (n: unknown, at: string): void => {
    if (!isObj(n) || typeof n.id !== "string" || typeof n.component !== "string" || !isObj(n.props) || !Array.isArray(n.children)) {
      problems.push({ path: at, message: "A node is { id, component, props, children }." });
      return;
    }
    const spec = own(cat.components, n.component);
    if (!spec) {
      problems.push({ path: `${at}/component`, message: `${JSON.stringify(n.component)} is not in this catalog; use one of ${Object.keys(cat.components).join(", ")}.` });
      return;
    }
    const props = n.props;
    const allowed = n.component === "ActionButton" ? BUTTON_PROPS : [...Object.keys(spec.props).filter((k) => spec.props[k]!.type.kind !== "children"), "@label"];
    for (const key of Object.keys(props)) if (!allowed.includes(key)) problems.push({ path: `${at}/props/${key}`, message: `${n.component} has no ${key}.` });
    if (props["@label"] !== undefined && typeof props["@label"] !== "string") problems.push({ path: `${at}/props/@label`, message: "@label is text." });
    for (const [key, p] of Object.entries(spec.props)) {
      if (p.type.kind === "children" || p.type.kind === "action" || p.type.kind === "input") continue;
      const v = props[key];
      if (v === undefined) {
        if (p.required) problems.push({ path: `${at}/props/${key}`, message: `${n.component} needs ${key}: ${p.description}` });
        continue;
      }
      checkProp(problems, key, p, v, `${at}/props/${key}`);
    }
    nodeNameProblems(problems, n.component, props, at);
    if (n.component === "ActionButton") {
      const id = props.action;
      const a = typeof id === "string" ? own(cat.actions, id) : undefined;
      if (!a || typeof id !== "string") problems.push({ path: `${at}/props/action`, message: `${JSON.stringify(id)} is not one of the app's actions: ${Object.keys(cat.actions).join(", ")}.` });
      else {
        const input = props.input;
        // A field the input only inherits is in no row and passes no check here, yet the app's handler reads it like
        // its own (ouro-ui-core#90); a value JSON drops or changes reaches the app as something else.
        const notJson = isObj(input) ? nonJsonAt(input, `${at}/props/input`, new Set()) : undefined;
        if (!isObj(input)) problems.push({ path: `${at}/props/input`, message: "input is an object of field values." });
        else if (a.personOnly && Object.keys(input).length) problems.push({ path: `${at}/props/input`, message: a.personOnly.refusal.summary, refusal: a.personOnly.refusal });
        else if (notJson !== undefined) problems.push({ path: notJson, message: "input is JSON: text, finite numbers, true, false, null, lists and plain objects, so no field reaches the app unchecked." });
        else {
          for (const [k, v] of Object.entries(input)) {
            // A field the catalog doesn't carry would be sent without a row on the confirm sheet.
            if (own(a.input, k) === undefined) problems.push({ path: `${at}/props/input/${k}`, message: `${id} has no input ${k}; its fields are ${Object.keys(a.input).join(", ") || "none"}.` });
            if (isObj(v) && "@path" in v && !(isBinding(v) && isDataPointer(v["@path"]))) problems.push({ path: `${at}/props/input/${k}`, message: `${k} is a value, or {"@path": "/..."} bound to the data model.` });
          }
          const expected = actionButtonProps(cat, id, input as Obj);
          for (const key of ["label", "consent", "press", "handoff"]) {
            if (JSON.stringify(props[key]) !== JSON.stringify(expected[key])) problems.push({ path: `${at}/props/${key}`, message: `${id}'s ${key} is the catalog's ${JSON.stringify(expected[key] ?? null)}, never the sender's.` });
          }
          if (a.press === "confirm") {
            const c = props.confirm;
            if (!isObj(c) || c.title !== a.label || c.description !== (a.confirm ?? a.description) || !Array.isArray(c.fields)) problems.push({ path: `${at}/props/confirm`, message: `${id} confirms, with the catalog's title and description and a row per prepared input.` });
            else confirmRowProblems(problems, id, a, input as Obj, c.fields, `${at}/props/confirm/fields`);
          } else if (props.confirm !== undefined) problems.push({ path: `${at}/props/confirm`, message: `${id} doesn't confirm; only a consequential action does.` });
        }
      }
    }
    if (spec.props.children === undefined && n.children.length) problems.push({ path: `${at}/children`, message: `${n.component} has no children.` });
    n.children.forEach((c, i) => visit(c, `${at}/children/${i}`));
  };
  visit(node, path);
  return problems;
}

/**
 * How a person's press reached a button: a pointer, the keyboard or assistive technology. The action model's
 * PRESS_ORIGINS (src/actions.mts), copied, since this file imports nothing. It is for the press's record, never for
 * what runs, and it is a hint, not proof that a person pressed: a program can send any of them.
 */
export const PRESS_ORIGINS = Object.freeze(["pointer", "keyboard", "assistive-technology"] as const);
export type PressOrigin = (typeof PRESS_ORIGINS)[number];

/** What a press asks the app to do, in any format: the action, the prepared input, and that the person pressed it. */
export interface PersonPress {
  action: string;
  input: Obj;
  consent: Consent;
  /** The button's label, as the person read it. */
  label: string;
  by: "person";
  confirmed?: true;
  /** How the press that sends it arrived, when the renderer knows: for the app's record of the call. For a consequential action that is the press that confirmed it, not the one that opened its confirm sheet. */
  origin?: PressOrigin;
}

/**
 * A button as it stands when the person presses it: each input bound to the data model (`{"@path"}`) replaced by what
 * `data` holds there now (null when nothing), and each bound row of its confirm sheet showing that value. A renderer
 * calls it with its current data before it shows the confirm sheet or presses.
 */
export function resolveButton(button: ComposedNode, data: Json): ComposedNode {
  const p = button.props;
  if (!isObj(p.input) || !Object.values(p.input).some(isBinding)) return button;
  const input: Obj = Object.fromEntries(Object.entries(p.input).map(([k, v]) => [k, isBinding(v) ? (getPointer(data, v["@path"]) ?? null) : v]));
  const props: Obj = { ...p, input };
  if (isObj(p.confirm) && Array.isArray(p.confirm.fields)) {
    const fields = p.confirm.fields.map((row) => (isObj(row) && typeof row.bind === "string" ? { label: row.label as Json, value: asText(getPointer(data, row.bind)) } : row));
    props.confirm = { ...p.confirm, fields };
  }
  return { ...button, props };
}

/**
 * What pressing a composed button asks the app to do (after confirming, for a consequential one). A person-only button
 * never asks: it hands the person to the app's own screen. An adapter wraps it in its format's message. With `data`,
 * an input bound to a field the person filled in is read from it (resolveButton). With `origin`, the press says how it
 * arrived; every origin sends the same action and input. A confirmed press passes the origin of the press on the confirm
 * sheet's button.
 */
export function personPress(button: ComposedNode, confirmed?: boolean, data?: Json, origin?: PressOrigin): PersonPress {
  const p = (data === undefined ? button : resolveButton(button, data)).props;
  if (p.press === "handoff") throw new Error(`${String(p.action)} is person-only; its button hands the person to the app, so it sends no action.`);
  if (p.press === "confirm" && confirmed !== true) throw new Error(`${String(p.action)} is consequential; send its action only after the person confirms.`);
  if (origin !== undefined && !(PRESS_ORIGINS as readonly unknown[]).includes(origin)) throw new Error(`${String(p.action)}: origin ${JSON.stringify(origin)} is not how a press arrives. Fix: one of ${PRESS_ORIGINS.join(", ")}, or leave it out.`);
  return { action: p.action as string, input: p.input as Obj, consent: p.consent as Consent, label: p.label as string, by: "person", ...(p.press === "confirm" ? { confirmed: true as const } : {}), ...(origin === undefined ? {} : { origin }) };
}

// ---------------------------------------------------------------------------------------------------------------
// Updating a tree a renderer already draws
// ---------------------------------------------------------------------------------------------------------------

/**
 * A change to a tree a renderer already draws, so an agent sends what changed instead of the whole tree (A2UI's
 * `updateComponents` and `updateDataModel`). Each of `nodes` replaces the tree's one node with its id, children and all.
 * Each of `data` sets the value at its JSON pointer in the data model, and null deletes it (`setPointer`); `/` is the
 * whole data model. Nodes apply in order, each to the tree the ones before it left, then data, in order.
 */
export interface TreeUpdate {
  nodes?: ComposedNode[];
  data?: { path: string; value: Json }[];
}

/**
 * Every problem in an update that needs no tree: its shape, each node against the catalog (`validateTree`, at
 * `/nodes/<i>`) and each data path, which is absolute and never names an object's prototype (`isDataPointer`). An update
 * nested past MAX_NESTING has that one problem, and so does a write that would leave the data model nested past it. A
 * sender checks this; `applyTreeUpdate` checks it too, then the ids and the tree it gives.
 */
export function treeUpdateProblems(cat: Catalog, update: unknown): TreeProblem[] {
  const catalogProblems = agentCatalogProblems(cat);
  if (catalogProblems.length) return catalogProblems;
  const shape = "An update is { nodes?, data? }: nodes replace the tree's nodes by id, and data sets values by JSON pointer.";
  if (!isObj(update)) return [{ path: "", message: shape }];
  // Checked first, without recursion, so the walks below can't exhaust the stack.
  const nested = tooNestedAt(update);
  if (nested !== undefined) return [tooNested(nested)];
  const notJson = nonJsonAt(update, "", new Set());
  if (notJson !== undefined) return [{ path: notJson, message: "An update is JSON: text, finite numbers, true, false, null, lists and objects." }];
  const problems: TreeProblem[] = [];
  for (const key of Object.keys(update)) if (key !== "nodes" && key !== "data") problems.push({ path: `/${key}`, message: `An update has no ${key}. ${shape}` });
  const { nodes, data } = update;
  if (nodes !== undefined) {
    if (!Array.isArray(nodes)) problems.push({ path: "/nodes", message: "nodes is a list of nodes, each replacing the tree's node with its id." });
    else nodes.forEach((n, i) => problems.push(...validateTree(cat, n, `/nodes/${i}`)));
  }
  if (data !== undefined) {
    if (!Array.isArray(data)) problems.push({ path: "/data", message: "data is a list of { path, value }, each setting the data model at a JSON pointer." });
    else
      data.forEach((d, i) => {
        if (!isObj(d) || !("value" in d) || d.value === undefined || Object.keys(d).some((k) => k !== "path" && k !== "value")) problems.push({ path: `/data/${i}`, message: "A data entry is { path, value }: value is JSON, and null deletes." });
        else if (typeof d.path !== "string" || !isDataPointer(d.path)) problems.push({ path: `/data/${i}/path`, message: "path is a JSON pointer into the data model, such as /servings, and never names __proto__, constructor or prototype." });
        else {
          const deep = writeTooNested(d.path, d.value, `/data/${i}/path`, `/data/${i}/value`);
          if (deep) problems.push(deep);
        }
      });
  }
  return problems;
}

/** Where a value first stops being JSON (as JSON.stringify would lose or change it), or undefined when it is JSON. */
function nonJsonAt(v: unknown, at: string, seen: Set<object>): string | undefined {
  if (v === null || typeof v === "string" || typeof v === "boolean") return undefined;
  if (typeof v === "number") return Number.isFinite(v) ? undefined : at;
  if (typeof v !== "object" || seen.has(v) || (!Array.isArray(v) && Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null)) return at;
  seen.add(v);
  const entries: [string, unknown][] = Array.isArray(v) ? Array.from(v, (x, i) => [String(i), x]) : Object.entries(v);
  for (const [k, x] of entries) {
    const found = nonJsonAt(x, `${at}/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`, seen);
    if (found !== undefined) return found;
  }
  seen.delete(v);
  return undefined;
}

/** Why setting `pointer` in `data` would not give JSON: a list is written only at an index from 0 to its length. */
function listIndexProblem(data: Json, pointer: string): string | undefined {
  let cur: Json | undefined = data;
  for (const k of segments(pointer)) {
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(k) || Number(k) > cur.length) return `${pointer} names ${JSON.stringify(k)} in a list of ${cur.length}; in a list, a segment is an index from 0 to ${cur.length}.`;
      cur = cur[Number(k)];
    } else if (isObj(cur)) cur = Object.hasOwn(cur, k) ? cur[k] : undefined;
    else return undefined;
  }
  return undefined;
}

const countId = (n: ComposedNode, id: string): number => (n.id === id ? 1 : 0) + n.children.reduce((sum, c) => sum + countId(c, id), 0);
const replaceNode = (n: ComposedNode, by: ComposedNode): ComposedNode => (n.id === by.id ? by : { ...n, children: n.children.map((c) => replaceNode(c, by)) });

/**
 * A tree and its data model after an update (`TreeUpdate`), or every problem and no change: never a tree partly
 * updated. A node's id must name exactly one node of the tree: an id the tree lacks is a problem, never ignored, and so
 * is one a template's instances share (replace the node that holds them). The result passes `validateTree`, so an
 * update can't relabel a button or loosen its consent any more than a whole tree can. Problem paths point into the
 * update, or into the tree when the tree given is itself invalid. It changes neither input, and the result shares no
 * object with them.
 */
export function applyTreeUpdate(cat: Catalog, tree: ComposedNode, data: Json | undefined, update: unknown): { tree: ComposedNode; data: Json | undefined } | { problems: TreeProblem[] } {
  const shape = treeUpdateProblems(cat, update);
  if (shape.length) return { problems: shape };
  const given = validateTree(cat, tree);
  if (given.length) return { problems: given };
  const u = update as TreeUpdate;
  const problems: TreeProblem[] = [];
  let next = structuredClone(tree);
  (u.nodes ?? []).forEach((n, i) => {
    const found = countId(next, n.id);
    if (found === 0) problems.push({ path: `/nodes/${i}/id`, message: `${JSON.stringify(n.id)} is not in the tree; replace a node it has, or the node that should hold this one.` });
    else if (found > 1) problems.push({ path: `/nodes/${i}/id`, message: `${JSON.stringify(n.id)} names ${found} nodes, a template's instances; replace the node that holds them, by its own id.` });
    else next = replaceNode(next, structuredClone(n));
  });
  let model: Json | undefined = data === undefined ? undefined : structuredClone(data);
  (u.data ?? []).forEach((d, i) => {
    const base: Json = model ?? {};
    const index = listIndexProblem(base, d.path);
    if (index) return void problems.push({ path: `/data/${i}/path`, message: index });
    const written = setPointer(base, d.path, structuredClone(d.value));
    if (!isObj(written)) return void problems.push({ path: `/data/${i}/value`, message: "The data model is an object; set / only to an object." });
    model = written;
  });
  if (problems.length) return { problems };
  const invalid = validateTree(cat, next);
  return invalid.length ? { problems: invalid } : { tree: next, data: model };
}

export const MCP_APP_MIME = "text/html;profile=mcp-app";

// MCP_APP_MIME above is MCP Apps' content type for an HTML view (SEP-1865). (No comment goes before the first
// statement: shadcn's CLI drops it when web's registry installs this file.)
//
// The MCP Apps adapter for Ouro's composed UI (src/composed.mts): the `ui://` resource a server lists for its HX view,
// the tool `_meta` that links a tool to it, and a tool result that carries Ouro's composed tree or an update to it.
// MCP Apps is the transport, not the format: a result may carry the tree itself (`structuredContent.ouro`, here), an
// update to the tree the view already draws (`structuredContent.ouro.update`, here) or an A2UI stream
// (`structuredContent.a2ui`, a2ui.mts's `mcpAppToolResult`), and web's view draws each. Decisions:
// docs/decisions/2026-11-14-composed-ui-own-tree.md, docs/decisions/2026-11-18-composed-tree-updates.md.
//
// It imports only composed.mts. Apps vendor it from a release as `ouro-mcp-app.mts`, beside `ouro-composed.mts`.

/** The `ui://` resource a server lists and serves for its HX view (the HTML web's `mcp-app` kit builds). */
export function mcpAppResource(args: { uri: string; name: string; description?: string; html: string }) {
  if (!args.uri.startsWith("ui://")) throw new Error(`MCP Apps resources use ui://, got ${args.uri}. Fix: such as ui://spoonjoy/hx.`);
  return {
    listing: { uri: args.uri, name: args.name, ...(args.description ? { description: args.description } : {}), mimeType: MCP_APP_MIME },
    contents: { uri: args.uri, mimeType: MCP_APP_MIME, text: args.html },
  };
}

/** The `_meta` that links a tool to the view, so hosts render its results with HX. */
export const mcpAppToolMeta = (uri: string) => ({ ui: { resourceUri: uri } });

/**
 * A tool result carrying Ouro's composed tree: `content` is the text an agent and a text-only host read, and
 * `structuredContent.ouro` the tree the view draws, with `data`, the data model its fields start from, when it has one. Throws, with the problems, when the tree doesn't validate against the
 * catalog or the data nests past MAX_NESTING; the view validates the tree again against the catalog it was built with.
 */
export function mcpAppTreeResult(args: { text: string; catalog: Catalog; tree: ComposedNode; data?: Obj }) {
  // The data is held to the depth every write to it is, so applying an update to it can't exhaust the stack (#205).
  const deep = args.data === undefined ? undefined : tooNestedAt(args.data, "/data");
  const problems = [...agentCatalogProblems(args.catalog), ...validateTree(args.catalog, args.tree), ...(deep === undefined ? [] : [tooNested(deep)])];
  if (problems.length) throw new Error(`the composed tree doesn't validate: ${problems.map((p) => `${p.path} ${p.message}`).join("; ")}`);
  return {
    content: [{ type: "text" as const, text: args.text }],
    structuredContent: { ouro: { version: COMPOSED_VERSION, catalogId: args.catalog.catalogId, tree: args.tree as unknown as Json, ...(args.data ? { data: args.data } : {}) } },
  };
}

/**
 * A tool result carrying an update to the tree the view already draws (`TreeUpdate`), in `structuredContent.ouro.update`:
 * the nodes it replaces by id and the data it sets by JSON pointer, so the agent resends only what changed. Throws, with
 * the problems, when the update's shape, a node or a data path doesn't validate; the view applies it with
 * `applyTreeUpdate`, which also checks each id against the tree it draws and validates the tree it gives.
 */
export function mcpAppTreeUpdateResult(args: { text: string; catalog: Catalog; update: TreeUpdate }) {
  const problems = treeUpdateProblems(args.catalog, args.update);
  if (problems.length) throw new Error(`the tree update doesn't validate: ${problems.map((p) => `${p.path} ${p.message}`).join("; ")}`);
  return {
    content: [{ type: "text" as const, text: args.text }],
    structuredContent: { ouro: { version: COMPOSED_VERSION, catalogId: args.catalog.catalogId, update: args.update as unknown as Json } },
  };
}

export const A2UI_VERSION = "1.0";

// A2UI_VERSION above is A2UI's protocol version these catalogs target. (No comment goes before the first statement:
// shadcn's CLI drops it when web's registry installs this file.)
//
// The A2UI v1.0 adapter for Ouro's composed UI (src/composed.mts): it reads an A2UI catalog into Ouro's, validates an A2UI
// message stream, resolves it into Ouro's composed tree, and wraps a press in A2UI's action message. Everything that is
// not A2UI's (the components, the consent rules, the tree) is composed.mts's, so dropping A2UI drops this file and
// nothing else. Decisions: docs/decisions/2026-11-14-composed-ui-own-tree.md, 2026-11-13-a2ui-catalog.md. Guide:
// docs/guides/a2ui.md.
//
// It imports only composed.mts and mcp-app.mts, so it runs in a browser, a server or a test beside them. Apps vendor it
// from a release as `ouro-a2ui.mts`, beside `ouro-composed.mts` and `ouro-mcp-app.mts`; `a2ui-catalog.mts` writes the
// catalogs.

/** Ouro HX's catalog id; an app's catalog, with its actions, takes its own. */
export const HX_CATALOG_ID = "https://ui.ouroboros.bot/a2ui/v1/catalog.json";
/** The catalog-scope extension key that carries what each action's button does. */
export const EXTENSION = "bot_ouroboros_hx";
/** The action-egress extension key on every A2UI `action` a composed button sends. */
export const ACTION_EXTENSION = "bot_ouroboros_action";

// Windows' and Android's kits have the same three limits, with the same words (ourostack/ouro-ui-windows#22 and #25,
// ourostack/ouro-ui-android#17), so they and this adapter refuse the same streams (ouro-ui-core#100). A stream nested
// past MAX_NESTING (composed.mts) is refused before any of them is counted.

/**
 * How many components deep a surface's tree may go. A stream names children by id, so no JSON nesting limit bounds the
 * tree's depth. validateMessages counts it on its walk from root, where it first meets each component, as the kits
 * count; resolveSurface counts it in the tree it resolves, where a child two components share sits under each of them
 * and can go deeper (ouro-ui-core#204). Past it, a stream is refused, so neither a long chain nor a shared child can
 * exhaust the stack.
 */
export const MAX_DEPTH = 24;

/** The problem at the first component past MAX_DEPTH, in the words the kits share. */
const deepAt = (id: string) => `The tree is more than ${MAX_DEPTH} components deep at ${id}; nest less.`;

/**
 * How many nodes one surface may resolve to. A child that components share, or a template over a list, resolves once
 * for each place it appears; a surface past it is refused, so no stream can exhaust memory or hang the screen.
 */
export const MAX_NODES = 5000;

/**
 * How much one surface may copy out of its data model and its messages. Each value a node shows or sends costs one, a
 * text one more per character, a list one more per item, and an object one more per key and per character of the key;
 * each item and each key's value then costs its own. A value bound to the data is copied into every node that shows
 * it, so a template over a long list multiplies it; a surface past it is refused, so no stream can exhaust memory.
 */
export const MAX_SIZE = 1_000_000;

// ---------------------------------------------------------------------------------------------------------------
// Reading a catalog back (renderers and the validator take the JSON, not the action set)
// ---------------------------------------------------------------------------------------------------------------

/** An A2UI catalog read back: Ouro's own catalog (composed.mts). */
export type LoadedCatalog = Catalog;

/** Reads a catalog this file wrote. Its component specs are HX's, or the app's own that the catalog declares and `localComponentProblems` accepts, so a hand-edited catalog can't widen HX's. */
export function loadCatalog(cat: unknown): LoadedCatalog {
  const c = cat as { catalogId?: unknown; components?: Record<string, unknown>; metadata?: { extensions?: Record<string, { actions?: Record<string, CatalogAction>; components?: Record<string, ComponentSpec> }> } };
  if (!c || typeof c.catalogId !== "string" || !c.components) throw new Error("not an A2UI catalog: it has no catalogId or components. Fix: pass a catalog ouro-a2ui wrote.");
  const ext = c.metadata?.extensions?.[EXTENSION];
  const actions = ext?.actions ?? {};
  const local = ext?.components ?? {};
  const bad = localComponentProblems(local);
  if (bad.length) throw new Error(`catalog ${c.catalogId}: ${bad.join(" ")} Fix: regenerate it with ouro-a2ui catalog.`);
  // An action's label names its button and its confirm sheet, and a field's label names its row: each is a well-formed
  // name (Ouro HX's accessible-name rule), as defineAction already holds the declarations a catalog is generated from.
  for (const [id, a] of Object.entries(actions)) {
    const labels: [string, unknown][] = [[`${id}'s label`, a?.label], ...Object.entries(a?.input ?? {}).map(([k, f]): [string, unknown] => [`${id}'s input ${k}'s label`, f?.label])];
    for (const [what, label] of labels) {
      const fault = nameFault(label);
      if (fault) throw new Error(`catalog ${c.catalogId}: ${what} ${fault}`);
    }
  }
  const components: Record<string, ComponentSpec> = {};
  for (const name of Object.keys(c.components)) {
    const spec = name === "ActionButton" ? ACTION_BUTTON : (own(COMPONENTS, name) ?? own(local, name));
    if (!spec) throw new Error(`catalog ${c.catalogId}: component ${name} is not Ouro HX's, and the catalog doesn't declare it as the app's own. Fix: regenerate it with ouro-a2ui catalog.`);
    components[name] = spec;
  }
  return { catalogId: c.catalogId, components, actions };
}

// ---------------------------------------------------------------------------------------------------------------
// The validator
// ---------------------------------------------------------------------------------------------------------------

/** A problem in A2UI's standard validation error format, plus the typed refusal when one applies. */
export interface Problem {
  code: "VALIDATION_FAILED" | "INVALID_FUNCTION_CALL" | "INTEGRITY_ERROR";
  surfaceId?: string;
  functionCallId?: string;
  /** A JSON pointer into the message stream, such as /2/updateComponents/components/0/text. */
  path: string;
  message: string;
  refusal?: Refusal;
}

const IDENT = /^[\p{XID_Start}_][\p{XID_Continue}]*$/u;
const isCall = (v: unknown) => isObj(v) && "@call" in v;
const MESSAGE_KEYS = ["createSurface", "updateComponents", "updateDataModel", "deleteSurface", "callRendererFunction", "agentFunctionResponse"];

/** Why an agent can't press a button through the screen: the message for a `callRendererFunction`. */
export const functionCallProblem = (cat: LoadedCatalog, name: unknown): { message: string; refusal?: Refusal } => agentPressProblem(cat, name);

interface Walk {
  cat: LoadedCatalog;
  problems: Problem[];
  surfaceId: string;
}

function checkDynamic(w: Walk, v: unknown, kind: "string" | "strings" | "boolean" | "value", path: string): void {
  if (isCall(v)) {
    w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path, message: "This catalog has no functions; bind to the data model with {\"@path\"} or give the value." });
    return;
  }
  if (isBinding(v)) return;
  const ok =
    kind === "string" ? typeof v === "string"
    : kind === "boolean" ? typeof v === "boolean"
    : kind === "strings" ? Array.isArray(v) && v.every((s) => typeof s === "string")
    : v !== undefined && !(isObj(v) && Object.keys(v).some((k) => k.startsWith("@")));
  if (!ok) w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path, message: `Expected ${kind === "strings" ? "a list of strings" : kind === "value" ? "a value" : `a ${kind}`} or {"@path"}, got ${JSON.stringify(v)}.` });
}

function checkInput(w: Walk, action: CatalogAction, id: string, input: unknown, path: string): void {
  if (action.personOnly) {
    if (input !== undefined && !(isObj(input) && Object.keys(input).length === 0)) {
      w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path, message: action.personOnly.refusal.summary, refusal: action.personOnly.refusal });
    }
    return;
  }
  if (input !== undefined && !isObj(input)) {
    w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path, message: "input is an object of field values." });
    return;
  }
  const given = (input ?? {}) as Record<string, unknown>;
  for (const [name, v] of Object.entries(given)) {
    const f = own(action.input, name);
    const at = `${path}/${name}`;
    if (!f) {
      w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path: at, message: `${id} has no input ${name}; its fields are ${Object.keys(action.input).join(", ") || "none"}.` });
      continue;
    }
    if (isCall(v)) checkDynamic(w, v, "value", at);
    if (isBinding(v) || isCall(v)) continue;
    const ok = f.kind === "string" ? typeof v === "string" : f.kind === "boolean" ? typeof v === "boolean" : f.kind === "enum" ? typeof v === "string" && (f.values ?? []).includes(v) : typeof v === "number" && (f.kind === "number" || Number.isInteger(v));
    if (!ok) w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path: at, message: `${f.label} is ${f.kind === "enum" ? `one of ${(f.values ?? []).join(", ")}` : f.kind === "integer" ? "an integer" : `a ${f.kind}`}, got ${JSON.stringify(v)}.` });
  }
  for (const [name, f] of Object.entries(action.input)) {
    // `in` would find a required field named constructor or toString on every object (ouro-ui-core#90).
    if (!f.optional && !Object.hasOwn(given, name)) w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path, message: `${id} needs ${name} (${f.label}) prepared before the person can press it.` });
  }
}

/** Every pointer a component names (a binding or a template's path) that would reach an object's prototype. */
function unsafePointers(w: Walk, v: unknown, path: string): void {
  if (Array.isArray(v)) return v.forEach((x, i) => unsafePointers(w, x, `${path}/${i}`));
  if (!isObj(v)) return;
  const pointer = isBinding(v) ? v["@path"] : typeof v.componentId === "string" && typeof v.path === "string" ? v.path : undefined;
  if (pointer !== undefined && !isSafePointer(pointer)) w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path, message: `${JSON.stringify(pointer)} points into the data model, never through __proto__, constructor or prototype.` });
  for (const [k, x] of Object.entries(v)) unsafePointers(w, x, `${path}/${k}`);
}

function checkComponent(w: Walk, comp: unknown, path: string, refs: Map<string, string>, ids: Set<string>): void {
  unsafePointers(w, comp, path);
  if (!isObj(comp)) {
    w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path, message: "A component is an object with id and component." });
    return;
  }
  const { id, component } = comp;
  if (typeof id !== "string" || !IDENT.test(id)) w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path: `${path}/id`, message: `id ${JSON.stringify(id)} is not an identifier: letters, digits and _, not starting with a digit (user_card, not user-card).` });
  else ids.add(id);
  const spec = typeof component === "string" ? own(w.cat.components, component) : undefined;
  if (!spec) {
    w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path: `${path}/component`, message: `${JSON.stringify(component)} is not in this catalog; use one of ${Object.keys(w.cat.components).join(", ")}.` });
    return;
  }
  if ("@catalogId" in comp && comp["@catalogId"] !== w.cat.catalogId) w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path: `${path}/@catalogId`, message: `This renderer has only the catalog ${w.cat.catalogId}.` });
  for (const key of Object.keys(comp)) {
    if (key === "id" || key === "component" || key === "@catalogId" || key === "@metadata" || key === "@accessibility") continue;
    if (!Object.hasOwn(spec.props, key)) w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path: `${path}/${key}`, message: `${component} has no ${key}${Object.keys(spec.props).length ? `; its props are ${Object.keys(spec.props).join(", ")}` : ""}.` });
  }
  if (isObj(comp["@accessibility"])) {
    for (const [k, v] of Object.entries(comp["@accessibility"])) {
      if (k === "label" || k === "description") checkDynamic(w, v, "string", `${path}/@accessibility/${k}`);
      else if (k === "hidden") checkDynamic(w, v, "boolean", `${path}/@accessibility/${k}`);
    }
  }
  for (const [key, p] of Object.entries(spec.props)) {
    const v = comp[key];
    const at = `${path}/${key}`;
    if (v === undefined) {
      if (p.required) w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path: at, message: `${component} needs ${key}: ${p.description}` });
      continue;
    }
    const t = p.type;
    switch (t.kind) {
      case "string":
      case "strings":
      case "boolean":
        checkDynamic(w, v, t.kind, at);
        break;
      case "enum":
        if (typeof v !== "string" || !t.values.includes(v)) w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path: at, message: `${key} is one of ${t.values.join(", ")}, got ${JSON.stringify(v)}.` });
        break;
      case "level":
        if (v !== 1 && v !== 2 && v !== 3) w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path: at, message: `level is 1, 2 or 3, got ${JSON.stringify(v)}.` });
        break;
      case "children":
        if (Array.isArray(v)) v.forEach((c, i) => (typeof c === "string" ? refs.set(c, `${at}/${i}`) : w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path: `${at}/${i}`, message: "A child is a component id." })));
        else if (isObj(v) && typeof v.componentId === "string" && typeof v.path === "string" && Object.keys(v).length === 2) refs.set(v.componentId, `${at}/componentId`);
        else w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path: at, message: "children is a list of component ids, or a template { componentId, path }." });
        break;
      case "terms":
        if (isBinding(v)) break;
        if (!Array.isArray(v)) w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path: at, message: "items is a list of { term, detail }, or {\"@path\"} to one." });
        else
          v.forEach((it, i) => {
            if (!isObj(it) || Object.keys(it).some((k) => k !== "term" && k !== "detail")) w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path: `${at}/${i}`, message: "Each item is { term, detail }." });
            else
              for (const k of ["term", "detail"]) {
                if (it[k] === undefined) w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path: `${at}/${i}/${k}`, message: `Each item needs ${k}.` });
                else checkDynamic(w, it[k], "string", `${at}/${i}/${k}`);
              }
          });
        break;
      case "path":
        if (!isBinding(v)) w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path: at, message: `${key} is {"@path": "/..."}: where the person's answer goes in the data model.` });
        break;
      case "action":
        if (typeof v !== "string" || !own(w.cat.actions, v)) w.problems.push({ code: "VALIDATION_FAILED", surfaceId: w.surfaceId, path: at, message: `${JSON.stringify(v)} is not one of the app's actions: ${Object.keys(w.cat.actions).join(", ")}.` });
        break;
      case "input":
        break;
    }
  }
  if (component === "ActionButton" && typeof comp.action === "string" && own(w.cat.actions, comp.action)) checkInput(w, own(w.cat.actions, comp.action)!, comp.action, comp.input, `${path}/input`);
}

/**
 * Every problem in a stream of A2UI messages against a catalog: the envelope, each component and its props, every
 * child id resolving, one root per surface, no cycles, and the action rules; then, for a stream that has none, every
 * problem the composed tree's validator finds in the tree each surface resolves to, such as a name bound to data that
 * isn't one (Ouro HX's accessible-name rule). An empty list means it renders.
 */
export function validateMessages(catalogJson: unknown, messages: unknown): Problem[] {
  const cat = loadCatalog(catalogJson);
  const problems: Problem[] = [];
  if (!Array.isArray(messages)) return [{ code: "VALIDATION_FAILED", path: "", message: "Send a list of A2UI messages." }];
  // Checked first, without recursion, so no walk below can exhaust the stack (ouro-ui-core#205).
  const nested = tooNestedAt(messages);
  if (nested !== undefined) return [{ code: "VALIDATION_FAILED", ...tooNested(nested) }];
  const surfaces = new Map<string, Map<string, { comp: Record<string, unknown>; path: string }>>();
  messages.forEach((m, i) => {
    const at = `/${i}`;
    if (!isObj(m) || m.version !== A2UI_VERSION) {
      problems.push({ code: "VALIDATION_FAILED", path: `${at}/version`, message: `Every message has "version": "${A2UI_VERSION}".` });
      return;
    }
    const keys = Object.keys(m).filter((k) => k !== "version");
    const key = keys[0];
    if (keys.length !== 1 || !key || !MESSAGE_KEYS.includes(key)) {
      problems.push({ code: "VALIDATION_FAILED", path: at, message: `A message has exactly one of ${MESSAGE_KEYS.join(", ")}.` });
      return;
    }
    const body = m[key];
    if (!isObj(body)) {
      problems.push({ code: "VALIDATION_FAILED", path: `${at}/${key}`, message: `${key} is an object.` });
      return;
    }
    if (key === "callRendererFunction") {
      const call = isObj(body.callFunction) ? body.callFunction["@call"] : undefined;
      const p = functionCallProblem(cat, call);
      problems.push({ code: "INVALID_FUNCTION_CALL", functionCallId: typeof body.functionCallId === "string" ? body.functionCallId : "", path: `${at}/callRendererFunction/callFunction`, message: p.message, ...(p.refusal ? { refusal: p.refusal } : {}) });
      return;
    }
    if (key === "agentFunctionResponse") {
      problems.push({ code: "INVALID_FUNCTION_CALL", path: `${at}/agentFunctionResponse`, message: "This catalog's renderers call no agent functions, so there is nothing to answer." });
      return;
    }
    const surfaceId = body.surfaceId;
    if (typeof surfaceId !== "string" || surfaceId === "") {
      problems.push({ code: "VALIDATION_FAILED", path: `${at}/${key}/surfaceId`, message: "surfaceId is a non-empty string." });
      return;
    }
    const w: Walk = { cat, problems, surfaceId };
    if (key === "createSurface") {
      if (surfaces.has(surfaceId)) problems.push({ code: "INTEGRITY_ERROR", surfaceId, path: `${at}/createSurface/surfaceId`, message: `Surface ${surfaceId} already exists; delete it first or use another id.` });
      if (body.catalogId !== cat.catalogId) problems.push({ code: "VALIDATION_FAILED", surfaceId, path: `${at}/createSurface/catalogId`, message: `catalogId is ${cat.catalogId}.` });
      if ("theme" in body) problems.push({ code: "VALIDATION_FAILED", surfaceId, path: `${at}/createSurface/theme`, message: "A2UI v1.0 has no theme; the app's HX theme styles the surface." });
      if ("dataModel" in body && !isObj(body.dataModel)) problems.push({ code: "VALIDATION_FAILED", surfaceId, path: `${at}/createSurface/dataModel`, message: "dataModel is an object." });
      surfaces.set(surfaceId, new Map());
    } else if (!surfaces.has(surfaceId)) {
      problems.push({ code: "VALIDATION_FAILED", surfaceId, path: `${at}/${key}/surfaceId`, message: `Create surface ${surfaceId} before ${key}.` });
      return;
    }
    if (key === "deleteSurface") {
      surfaces.delete(surfaceId);
      return;
    }
    if (key === "updateDataModel") {
      const pointer = body.path === undefined ? "" : body.path;
      if (typeof pointer !== "string" || (pointer !== "" && !isDataPointer(pointer))) problems.push({ code: "VALIDATION_FAILED", surfaceId, path: `${at}/updateDataModel/path`, message: "path is a JSON pointer starting with /." });
      else if ("value" in body) {
        // The value lands one level deeper for each segment of its pointer, so the data model stays within MAX_NESTING.
        const deep = writeTooNested(pointer, body.value, `${at}/updateDataModel/path`, `${at}/updateDataModel/value`);
        if (deep) problems.push({ code: "VALIDATION_FAILED", surfaceId, ...deep });
      }
      if (!("value" in body)) problems.push({ code: "VALIDATION_FAILED", surfaceId, path: `${at}/updateDataModel/value`, message: "updateDataModel needs value (null deletes)." });
      return;
    }
    const list = body.components;
    if (list === undefined && key === "createSurface") return;
    if (!Array.isArray(list)) {
      problems.push({ code: "VALIDATION_FAILED", surfaceId, path: `${at}/${key}/components`, message: "components is a list." });
      return;
    }
    const byId = surfaces.get(surfaceId)!;
    list.forEach((c, j) => {
      const cpath = `${at}/${key}/components/${j}`;
      const ids = new Set<string>();
      checkComponent(w, c, cpath, new Map(), ids);
      if (isObj(c) && typeof c.id === "string") byId.set(c.id, { comp: c, path: cpath });
    });
  });
  // The tree each surface ends with: every child resolves, one root, no cycles.
  for (const [surfaceId, byId] of surfaces) {
    if (byId.size === 0) continue;
    if (!byId.has("root")) problems.push({ code: "VALIDATION_FAILED", surfaceId, path: "", message: "One component must have id root; it is what the surface shows." });
    for (const { comp, path } of byId.values()) {
      for (const [child, at] of childRefs(comp, path)) {
        if (!byId.has(child)) problems.push({ code: "VALIDATION_FAILED", surfaceId, path: at, message: `No component has id ${child}.` });
        if (child === "root") problems.push({ code: "VALIDATION_FAILED", surfaceId, path: at, message: "root can't be a child." });
      }
    }
    const seen = new Set<string>();
    let deep = false;
    const visit = (id: string, stack: string[]): void => {
      if (stack.includes(id)) {
        problems.push({ code: "VALIDATION_FAILED", surfaceId, path: byId.get(id)!.path, message: `The tree loops: ${[...stack, id].join(" > ")}.` });
        return;
      }
      if (seen.has(id) || !byId.has(id)) return;
      // The first component past MAX_DEPTH is reported, once a surface, and the walk goes no deeper.
      if (stack.length >= MAX_DEPTH) {
        if (!deep) problems.push({ code: "VALIDATION_FAILED", surfaceId, path: byId.get(id)!.path, message: deepAt(id) });
        deep = true;
        return;
      }
      for (const [child] of childRefs(byId.get(id)!.comp, "")) visit(child, [...stack, id]);
      seen.add(id);
    };
    if (byId.has("root")) visit("root", []);
  }
  if (problems.length) return problems;
  // The tree each surface resolves to, with the data as the stream leaves it, passes the composed tree's own validator,
  // so a name bound to the data meets Ouro HX's accessible-name rule (name.well-formed) as a written one does.
  for (const [surfaceId, s] of applyMessages(messages)) {
    const byId = surfaces.get(surfaceId);
    let tree: Resolved | null;
    try {
      tree = resolveSurface(catalogJson, s);
    } catch (e) {
      // A child two components share resolves under each, so the resolved tree can go deeper than the walk above counts.
      if (e instanceof TooDeep) problems.push({ code: "VALIDATION_FAILED", surfaceId, path: byId?.get(e.id)?.path ?? "", message: e.message });
      else if (e instanceof TooBig) problems.push({ code: "VALIDATION_FAILED", surfaceId, path: "", message: `Surface ${surfaceId} ${e.rest}` });
      else throw e;
      continue;
    }
    if (!tree || !byId) continue;
    for (const p of validateTree(cat, tree)) problems.push({ code: "VALIDATION_FAILED", surfaceId, path: streamPath(tree, p.path, byId), message: p.message, ...(p.refusal ? { refusal: p.refusal } : {}) });
  }
  return problems;
}

/** Where a problem in a resolved tree sits in the stream: the component its node came from, then the prop's own key. */
function streamPath(tree: Resolved, treePath: string, byId: Map<string, { path: string }>): string {
  const cut = treePath.indexOf("/props/");
  let node: Resolved | undefined = tree;
  for (const m of (cut < 0 ? treePath : treePath.slice(0, cut)).matchAll(/\/children\/(\d+)/g)) node = node?.children[Number(m[1])];
  const at = node === undefined ? undefined : byId.get(node.id)?.path;
  if (at === undefined) return "";
  return cut < 0 ? at : `${at}/${treePath.slice(cut + "/props/".length).replace(/^@label/, "@accessibility/label")}`;
}

function childRefs(comp: Record<string, unknown>, path: string): [string, string][] {
  const out: [string, string][] = [];
  const v = comp.children;
  if (Array.isArray(v)) v.forEach((c, i) => typeof c === "string" && out.push([c, `${path}/children/${i}`]));
  else if (isObj(v) && typeof v.componentId === "string") out.push([v.componentId, `${path}/children/componentId`]);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The reference resolver: what every renderer must show
// ---------------------------------------------------------------------------------------------------------------

/** A resolved node is a node of Ouro's composed tree (composed.mts); A2UI's sourceComponentId is its id. */
export type Resolved = ComposedNode;

interface Surface {
  catalogId: string;
  components: Map<string, Record<string, unknown>>;
  data: Json;
}

/** Applies a stream to surfaces. Throws on a stream the validator would reject; validate first. */
export function applyMessages(messages: readonly unknown[], surfaces = new Map<string, Surface>()): Map<string, Surface> {
  for (const m of messages as Record<string, Record<string, unknown>>[]) {
    if (m.createSurface) {
      const b = m.createSurface;
      const s: Surface = { catalogId: String(b.catalogId), components: new Map(), data: (b.dataModel as Json) ?? {} };
      for (const c of (b.components as Record<string, unknown>[]) ?? []) s.components.set(String(c.id), c);
      surfaces.set(String(b.surfaceId), s);
    } else if (m.updateComponents) {
      const s = surfaces.get(String(m.updateComponents.surfaceId))!;
      for (const c of m.updateComponents.components as Record<string, unknown>[]) s.components.set(String(c.id), c);
    } else if (m.updateDataModel) {
      const s = surfaces.get(String(m.updateDataModel.surfaceId))!;
      s.data = setPointer(s.data, String(m.updateDataModel.path ?? "/"), m.updateDataModel.value as Json);
    } else if (m.deleteSurface) surfaces.delete(String(m.deleteSurface.surfaceId));
  }
  return surfaces;
}

/** Resolves a pointer in a scope: absolute from the root, relative from the template item's path. */
const scoped = (scope: string, p: string) => (p.startsWith("/") ? p : p === "" ? scope : `${scope}/${p}`);

function resolveValue(data: Json, scope: string, v: unknown): Json | undefined {
  if (isBinding(v)) return getPointer(data, scoped(scope, v["@path"]));
  return v as Json;
}

/** A surface past MAX_NODES or MAX_SIZE; `rest` follows "Surface <id>" in the problem validateMessages reports. */
class TooBig extends Error {
  readonly rest: string;
  constructor(rest: string) {
    super(`A surface ${rest}`);
    this.rest = rest;
  }
}

/** A surface that resolves deeper than MAX_DEPTH; `id` is the first component past it. */
class TooDeep extends Error {
  readonly id: string;
  constructor(id: string) {
    super(deepAt(id));
    this.id = id;
  }
}

/**
 * One surface as every renderer must show it, from a stream validateMessages accepts: it recurses once per level of the
 * tree. Throws, as validateMessages reports, when the surface resolves more than MAX_DEPTH components deep, to more than
 * MAX_NODES nodes or copies more than MAX_SIZE of data, so even a stream nobody validated can't exhaust the stack or
 * memory.
 */
export function resolveSurface(catalogJson: unknown, surface: Surface, options: ResolveOptions = {}): Resolved | null {
  const cat = loadCatalog(catalogJson);
  const root = surface.components.get("root");
  if (!root) return null;
  let nodes = 0;
  let left = MAX_SIZE;
  const spend = (cost: number): void => {
    left -= cost;
    if (left < 0) throw new TooBig(`resolves to more than ${MAX_SIZE} characters of data; show less of it, or fewer list items.`);
  };
  // A value the tree copies, charged before it is copied; the walk stops as soon as the budget runs out.
  const take = <T,>(v: T): T => {
    const todo: unknown[] = [v];
    while (todo.length) {
      const x = todo.pop();
      spend(1);
      if (typeof x === "string") spend(x.length);
      else if (Array.isArray(x)) {
        spend(x.length);
        for (const y of x) todo.push(y);
      } else if (isObj(x)) {
        for (const [k, y] of Object.entries(x)) {
          spend(k.length + 1);
          todo.push(y);
        }
      }
    }
    return v;
  };
  // `depth` counts the node itself, so root is 1 and the first node past MAX_DEPTH is refused before it resolves.
  const node = (comp: Record<string, unknown>, scope: string, depth: number): Resolved => {
    if (depth > MAX_DEPTH) throw new TooDeep(String(comp.id));
    if (++nodes > MAX_NODES) throw new TooBig(`resolves to more than ${MAX_NODES} components; show fewer, or fewer list items.`);
    const name = String(comp.component);
    const spec = cat.components[name]!;
    const props: Obj = {};
    const children: Resolved[] = [];
    for (const [key, p] of Object.entries(spec.props)) {
      const raw = comp[key];
      const t = p.type;
      switch (t.kind) {
        case "string":
          if (raw !== undefined) props[key] = asText(take(resolveValue(surface.data, scope, raw)));
          else if (p.required) props[key] = "";
          break;
        case "strings": {
          const v = take(resolveValue(surface.data, scope, raw));
          props[key] = Array.isArray(v) ? v.map((x) => asText(x)) : [];
          break;
        }
        case "boolean": {
          const v = raw === undefined ? t.default : resolveValue(surface.data, scope, raw);
          props[key] = v === true;
          break;
        }
        case "enum":
          props[key] = typeof raw === "string" ? raw : t.default;
          break;
        case "level":
          props[key] = typeof raw === "number" ? raw : t.default;
          break;
        case "terms": {
          const v = take(resolveValue(surface.data, scope, raw));
          const base = isBinding(raw) ? scoped(scope, raw["@path"]) : scope;
          props[key] = Array.isArray(v)
            ? v.map((it, i) => ({
                term: asText(take(resolveValue(surface.data, isBinding(raw) ? `${base}/${i}` : scope, isObj(it) ? it.term : undefined))),
                detail: asText(take(resolveValue(surface.data, isBinding(raw) ? `${base}/${i}` : scope, isObj(it) ? it.detail : undefined))),
              }))
            : [];
          break;
        }
        case "children": {
          if (Array.isArray(raw)) {
            for (const id of raw) {
              const c = surface.components.get(String(id));
              if (c) children.push(node(c, scope, depth + 1));
            }
          } else if (isObj(raw)) {
            const base = scoped(scope, String(raw.path));
            const list = getPointer(surface.data, base);
            const tpl = surface.components.get(String(raw.componentId));
            if (Array.isArray(list) && tpl) list.forEach((_, i) => children.push(node(tpl, `${base}/${i}`, depth + 1)));
          }
          break;
        }
        case "path":
          props[key] = isBinding(raw) ? absolute(scoped(scope, raw["@path"])) : "";
          break;
        case "action":
        case "input":
          break;
      }
    }
    if (name === "ActionButton") {
      // Bindings stay bindings here; once the tree is whole, live() reads those no field writes and adds the catalog's props.
      const id = String(comp.action);
      // Object.fromEntries keeps a key named __proto__ as a field the validator sees, where assigning it would set the
      // input's prototype (ouro-ui-core#90).
      const given = !cat.actions[id]!.personOnly && isObj(comp.input) ? Object.entries(comp.input) : [];
      const input: Obj = Object.fromEntries(given.map(([k, v]) => [k, isBinding(v) ? { "@path": absolute(scoped(scope, v["@path"])) } : take((v as Json) ?? null)]));
      Object.assign(props, { action: id, input });
    }
    if (isObj(comp["@accessibility"]) && comp["@accessibility"].label !== undefined) props["@label"] = asText(take(resolveValue(surface.data, scope, comp["@accessibility"].label)));
    return { id: String(comp.id), component: name, props, children };
  };
  return live(cat, node(root, "", 1), surface.data, options, take);
}

/** A pointer that starts at the data model's root. */
const absolute = (p: string) => (p.startsWith("/") ? p : `/${p}`);

/**
 * The tree with each button input bound to a path no field writes read from the data now, as before fields existed;
 * one bound to a field the person fills in stays bound, so a press sends their answer (composed.mts resolveButton).
 */
function live(cat: Catalog, tree: Resolved, data: Json, options: ResolveOptions, take: <T>(v: T) => T): Resolved {
  const written = new Set<string>();
  const collect = (n: Resolved): void => {
    if (INPUT_COMPONENTS.includes(n.component) && typeof n.props.value === "string") written.add(n.props.value);
    n.children.forEach(collect);
  };
  collect(tree);
  const fix = (n: Resolved): Resolved => {
    const children = n.children.map(fix);
    if (n.component !== "ActionButton" || !isObj(n.props.input)) return { ...n, children };
    const { action, input: prepared, "@label": label, ...rest } = n.props;
    // A value read from the data is a value: one shaped like a binding is sent as its text, never followed.
    const read = (p: string): Json => {
      const v = take(getPointer(data, p)) ?? null;
      return isBinding(v) ? asText(v) : v;
    };
    const input: Obj = Object.fromEntries(Object.entries(prepared as Obj).map(([k, v]) => [k, isBinding(v) && !written.has(v["@path"]) ? read(v["@path"]) : v]));
    // The catalog's props, computed once per button, so the app's label resolver is asked once per field.
    const props: Obj = { ...rest, ...actionButtonProps(cat, String(action), input, options), ...(label !== undefined ? { "@label": label } : {}) };
    return { ...n, props, children };
  };
  return fix(tree);
}

/** Every surface a stream leaves, resolved; the validator's problems instead when it has any. */
export function resolveMessages(catalogJson: unknown, messages: readonly unknown[], options: ResolveOptions = {}): { surfaces: Record<string, Resolved | null> } | { problems: Problem[] } {
  const problems = validateMessages(catalogJson, messages);
  if (problems.length) return { problems };
  const surfaces: Record<string, Resolved | null> = {};
  for (const [id, s] of applyMessages(messages)) surfaces[id] = resolveSurface(catalogJson, s, options);
  return { surfaces };
}

/**
 * The A2UI `action` message a composed button sends when the person presses it (after confirming, for a
 * consequential one). A person-only button never sends one: it hands the person to the app's own screen. `origin`, how
 * the press arrived, rides in Ouro's extension beside the consent, for the app's record of the call.
 */
export function actionMessage(args: { surfaceId: string; sourceComponentId: string; button: Resolved; timestamp: string; confirmed?: boolean; origin?: PressOrigin }): Obj {
  const press = personPress(args.button, args.confirmed, undefined, args.origin);
  return {
    version: A2UI_VERSION,
    action: {
      name: press.action,
      surfaceId: args.surfaceId,
      sourceComponentId: args.sourceComponentId,
      timestamp: args.timestamp,
      userMessage: press.label,
      context: press.input,
      metadata: { extensions: { [ACTION_EXTENSION]: { consent: press.consent, by: press.by, ...(press.confirmed ? { confirmed: true } : {}), ...(press.origin ? { origin: press.origin } : {}) } } },
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// MCP Apps: a tool result that carries an A2UI stream (src/mcp-app.mts carries Ouro's tree itself)
// ---------------------------------------------------------------------------------------------------------------

/**
 * A tool result carrying A2UI messages: `content` is the text an agent and a text-only host read, and
 * `structuredContent.a2ui` the surface the view renders. Throws, with the problems, when the messages don't validate.
 */
export function mcpAppToolResult(args: { text: string; catalog: unknown; messages: readonly unknown[] }) {
  const problems = validateMessages(args.catalog, args.messages);
  if (problems.length) throw new Error(`the A2UI messages don't validate: ${problems.map((p) => `${p.path} ${p.message}`).join("; ")}`);
  return {
    content: [{ type: "text" as const, text: args.text }],
    structuredContent: { a2ui: { version: A2UI_VERSION, catalogId: loadCatalog(args.catalog).catalogId, messages: args.messages as Json[] } },
  };
}

export const FLUID_VERSION = 1;

// FLUID_VERSION above is the version of Ouro Fluid's program format. (No comment goes before the first statement:
// shadcn's CLI drops it when web's registry installs this file.)
//
// Ouro Fluid: a surface's behaviour as data. A program says what a surface holds (typed state), what it shows (views of
// compact blocks over Ouro's composed components) and what its own controls do (events of steps). Core lowers a
// program to Ouro's composed tree (src/composed.mts) and runs it: the same program checked when an app builds, or a new
// one, or a patch to one, lowered live inside an installed app, with no executable code in either. Decision:
// docs/decisions/2026-12-14-ouro-fluid.md.
//
// What keeps it safe. A program can only show the catalog's components and press the app's declared actions: every
// ActionButton takes its label, consent and confirm sheet from the catalog, and every tree it gives passes
// validateTree. Its own controls are ViewButtons, which change only the surface's state and never reach the app. A
// field writes only the surface's state or a fixed data pointer. Nothing it can't do is skipped quietly: an unknown
// block, modifier, component, state, view, event or action is a problem with its path, and nothing renders.
//
// What keeps state. State lives in a run, plain JSON, keyed by the names the program gives it, never by where a block
// sits: a patch that rearranges the views keeps every value whose name and type it keeps (`carryRun`), a peek records
// where the person was and `back` returns them there, and a timer keeps an absolute end so it runs through a peek, a
// patch and a relaunch.
//
// Every function is pure and takes the time (`now`, integer milliseconds since the epoch) from its caller, so each kit
// replays standard/hx/fluid/cases/ alike. It imports only composed.mts. Apps vendor it from a release as
// `ouro-fluid.mts`, beside `ouro-composed.mts`.

// ---------------------------------------------------------------------------------------------------------------
// The program
// ---------------------------------------------------------------------------------------------------------------

/** A block: exactly one component key (`heading`, `button`, `for` …) and its modifiers. */
export type FluidBlock = { [k: string]: Json };
/** A step of an event: exactly one step key (`next`, `peek` …), and `when`. */
export type FluidStep = { [k: string]: Json };
/** A state cell: one type key and its start. */
export type FluidStateDecl = { text: string | null } | { flag: boolean } | { index: string } | { timer: null };

/**
 * A surface's behaviour: `state` it holds by name, `views` it shows (each a column of blocks), the view it starts on and
 * what each of its own events does (`on`). Ids, views, states and events are names a person never sees.
 */
export interface FluidProgram {
  fluid: 1;
  /** The program's revision, chosen by whoever keeps it; a patch to it names it as its `base`. */
  rev?: string;
  start: string;
  views: { [view: string]: FluidBlock[] };
  state?: { [name: string]: FluidStateDecl };
  on?: { [event: string]: FluidStep[] };
  /** Data the surface reads, each by one of the app's read actions: the host runs it and puts what it gives at the pointer. */
  reads?: { [pointer: string]: FluidRead };
}

/** A read the host runs for a surface: one of the app's actions whose consent is read, and its input. */
export interface FluidRead {
  action: string;
  input?: { [field: string]: Json };
}

/**
 * A live edit to a program: views, states and events by name, replaced or, with null, removed; `blocks` replaces the
 * block with that id wherever it is (or removes it, with null), and a replacement without an id keeps that one.
 */
export interface FluidPatch {
  /** The revision this patch is to: it applies only to a program whose `rev` it is. Required when the program has one. */
  base?: string;
  /** The program's revision after this patch. */
  rev?: string;
  start?: string;
  state?: { [name: string]: FluidStateDecl | null };
  views?: { [view: string]: FluidBlock[] | null };
  on?: { [event: string]: FluidStep[] | null };
  blocks?: { [id: string]: FluidBlock | null };
  reads?: { [pointer: string]: FluidRead | null };
}

/** Where a person is in a surface: a view, and on the view they left for a peek, what they pressed and saw. */
export interface FluidFrame {
  view: string;
  /** The id of the control that opened the next view, which takes focus again on `back`. */
  focus?: string;
  /** The id of the topmost node the person could see, which the renderer brings back into view on `back`. */
  anchor?: string;
}

/**
 * A surface's state, plain JSON so an app can keep it: each state's value by name (text: text or null; flag: true or
 * false; index: a whole number from 0; timer: `{ endsAt }` running, `{ left }` paused, in whole seconds, or null), and
 * the views the person went through, the one they see last.
 */
export interface FluidRun {
  values: { [name: string]: Json };
  stack: FluidFrame[];
}

/**
 * A press of a ViewButton, or of the platform's own back (`$back`: an edge swipe, a sheet's drag, Escape), which leaves
 * a peek exactly as a `back` step does. `from` is the pressed node's id and `anchor` the topmost node the person can see.
 */
export interface FluidPress {
  on: string;
  value?: string | undefined;
  from?: string | undefined;
  anchor?: string | undefined;
}

/** A problem: a JSON pointer into what was given (a program, a patch, a press or a write), and one sentence. */
export type FluidProblem = TreeProblem;

/** The reserved press for a platform's own back gesture or key. */
export const FLUID_BACK = "$back";
/** Most nodes a view may render, so a list can't grow a surface past what a renderer draws smoothly. */
export const FLUID_MAX_NODES = 2000;
/** Most blocks a program may hold, counting every view. */
export const FLUID_MAX_BLOCKS = 1000;
/** Most views a person may peek through before they go back. */
export const FLUID_MAX_STACK = 16;
/** Most bytes a program or a patch may take as UTF-8 JSON, so a host can refuse a large one before parsing deeper. */
export const FLUID_MAX_BYTES = 262144;
/** Most lists and objects deep a program or a patch may nest: under the 128 levels common JSON readers allow by default. */
export const FLUID_MAX_DEPTH = 64;
/** The data model pointer under which a surface's text and flag states are written by its fields: `/@/<name>`. */
export const FLUID_STATE_ROOT = "/@";
/** The id of every render's root node, which holds the view the person is on (its id the view's name). */
export const FLUID_ROOT = "surface";

/** A catalog that also holds ViewButton, the component a program's own controls render as. */
export const fluidCatalog = (cat: Catalog): Catalog => ({ ...cat, components: { ...cat.components, ViewButton: VIEW_BUTTON } });

// ---------------------------------------------------------------------------------------------------------------
// Values: references, text with references in it, and conditions
// ---------------------------------------------------------------------------------------------------------------

type Seg = string | { state: string };
type Ref = { kind: "data"; segs: Seg[] } | { kind: "item"; segs: Seg[] } | { kind: "state"; name: string; prop: string } | { kind: "value" };
type Val = { ref: Ref } | { lit: Json };
type Part = string | { ref: Ref; fmt?: "clock" | "count" };
type Tpl = Part[];
type Cond = { truthy: Ref; not?: true } | { op: "eq" | "has"; a: Val; b: Val } | { op: "not"; c: Cond } | { op: "all" | "any"; cs: Cond[] };

export type FluidStateType = "text" | "flag" | "index" | "timer";
type StateType = FluidStateType;
const STATE_TYPES: readonly StateType[] = ["text", "flag", "index", "timer"];
const STATE_PROPS: Readonly<Record<StateType, readonly string[]>> = { text: [""], flag: [""], index: ["", "n", "count", "first", "last"], timer: ["", "left", "running", "paused", "done"] };
const NAME_SHAPE = /^[a-z][A-Za-z0-9]*$/;
const ID_SHAPE = /^[A-Za-z][A-Za-z0-9_-]*$/;
/** Names a pointer never follows (isSafePointer), so no state, event, view or block may take one. */
const RESERVED = new Set(["constructor", "prototype"]);
const NAME = { test: (name: string) => NAME_SHAPE.test(name) && !RESERVED.has(name) };
const ID = { test: (name: string) => ID_SHAPE.test(name) && !RESERVED.has(name) };

/** Whether a component is Ouro HX's own (or a button), which a program places with a block of its own, never a part. */
const isHxName = (name: string) => Object.hasOwn(COMPONENTS, name) || name === "ActionButton" || name === "ViewButton";
const isRefText = (s: string) => s.startsWith("/") || s.startsWith("@") || s.startsWith(".") || s.startsWith("$");
/** Whether two JSON values are the same: lists item by item, objects key by key in any order. */
function sameJson(a: Json | undefined, b: Json | undefined): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => sameJson(x, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && sameJson(a[k] as Json, b[k] as Json));
}

/** How many bytes text takes as UTF-8, as a host counts it, with no encoder needed (a lone surrogate counts as U+FFFD). */
function utf8Length(text: string): number {
  let n = 0;
  for (const c of text) {
    const cp = c.codePointAt(0)!;
    n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return n;
}

/**
 * What is wrong with a value for one of an action's input fields, or undefined: it is of the field's kind, and never an
 * object holding `@path`, which the composed tree reads as a binding to the data rather than as a value.
 */
function inputFault(field: CatalogAction["input"][string], v: Json): string | undefined {
  if (isObj(v) && Object.hasOwn(v, "@path")) return "is an object holding @path, which the composed tree would read as a binding to the data, not a value. Fix: a reference such as /recipe/id, or a value without @path";
  if (v === null) return "is null. Fix: leave the field out to send nothing";
  const ok = field.kind === "string" ? typeof v === "string" : field.kind === "number" ? typeof v === "number" && Number.isFinite(v) : field.kind === "integer" ? Number.isInteger(v) : field.kind === "boolean" ? typeof v === "boolean" : typeof v === "string" && (field.values ?? []).includes(v);
  if (ok) return undefined;
  return `is ${field.kind === "string" ? "text" : field.kind === "number" ? "a number" : field.kind === "integer" ? "a whole number" : field.kind === "boolean" ? "true or false" : `one of ${(field.values ?? []).join(", ")}`}, got ${JSON.stringify(v)}`;
}

/** What is wrong with a literal value of a part's prop, by the kind its spec gives, or undefined. */
function partLiteralFault(t: PropKind, v: Json): string | undefined {
  if (t.kind === "enum") return typeof v === "string" && t.values.includes(v) ? undefined : `is one of ${t.values.join(", ")}`;
  if (t.kind === "level") return v === 1 || v === 2 || v === 3 ? undefined : "is 1, 2 or 3";
  if (t.kind === "terms") return Array.isArray(v) && v.every((it) => isObj(it) && typeof it.term === "string" && typeof it.detail === "string" && Object.keys(it).length === 2) ? undefined : "is a list of { term, detail } text, or a reference to one";
  if (t.kind === "strings") return "is a list of text, or a reference to one";
  return `is a ${t.kind}, which a part's prop can't be`;
}

const ptrUnescape = (k: string) => k.replace(/~1/g, "/").replace(/~0/g, "~");
const ptrEscape = (k: string) => k.replace(/~/g, "~0").replace(/\//g, "~1");

/** Everything a compile step needs to say what is wrong and where. */
interface Ctx {
  problems: FluidProblem[];
  states: Readonly<Record<string, StateType>>;
  /** Inside a `for`: `./` names its item. */
  item: boolean;
  /** Inside an event: `$value` names the press's value. */
  value: boolean;
}

/** Records a problem and gives nothing, for a parse that can't go on. */
function no(cx: Ctx, path: string, message: string): undefined {
  cx.problems.push({ path, message });
  return undefined;
}

function parseRef(text: string, at: string, cx: Ctx): Ref | undefined {
  const fail = (why: string): undefined => no(cx, at, `${JSON.stringify(text)} ${why}`);
  if (text === "$value") {
    if (!cx.value) return fail("is the value a press sends, which only an event's steps read.");
    return { kind: "value" };
  }
  if (text.startsWith("@")) {
    const [name = "", prop = "", ...rest] = text.slice(1).split(".");
    const type = own(cx.states, name);
    if (!type) return fail(`names no state of this program; its states are ${Object.keys(cx.states).join(", ") || "none"}.`);
    if (rest.length || !STATE_PROPS[type].includes(prop)) return fail(`reads ${type} state ${name}${prop ? ` as .${prop}` : ""}; a ${type} reads as @${name}${STATE_PROPS[type].filter(Boolean).map((p) => `, @${name}.${p}`).join("")}.`);
    return { kind: "state", name, prop };
  }
  const item = text === "." || text.startsWith("./");
  if (item && !cx.item) return fail("names a list's item, which only a for block's each, where, sort and key read.");
  if (!item && !text.startsWith("/")) return fail("is not a reference: /data/pointer, @state, ./item or $value.");
  const pointer = item ? text.slice(1) : text;
  if (!isSafePointer(pointer)) return fail("names __proto__, constructor or prototype, which no pointer may follow.");
  const raw = pointer === "" || pointer === "/" ? [] : pointer.slice(1).split("/");
  const segs: Seg[] = [];
  for (const r of raw) {
    if (r.startsWith("@")) {
      const name = r.slice(1);
      const type = own(cx.states, name);
      if (!type || type === "timer") return fail(`puts ${r} in a pointer; a pointer segment is a text, flag or index state by name.`);
      segs.push({ state: name });
    } else segs.push(ptrUnescape(r));
  }
  return { kind: item ? "item" : "data", segs };
}

function parseVal(v: Json | undefined, at: string, cx: Ctx): Val | undefined {
  if (v === undefined) return undefined;
  if (typeof v === "string" && isRefText(v)) {
    const ref = parseRef(v, at, cx);
    return ref ? { ref } : undefined;
  }
  return { lit: v };
}

/** A list read from a reference: text that isn't a reference would be one word, never a list, so it is refused here. */
function parseSource(v: string, at: string, cx: Ctx): Val | undefined {
  // A state is text, a flag, an index or a timer, and a press's value is text: neither is ever a list.
  if (!isRefText(v) || v.startsWith("@") || v.startsWith("$")) return no(cx, at, `${JSON.stringify(v)} is not a reference to a list. Fix: a pointer such as /recipe/steps, an item's ./steps, or a written-out list.`);
  return parseVal(v, at, cx);
}

function parseTpl(v: Json | undefined, at: string, cx: Ctx): Tpl | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "string") return no(cx, at, `is text, with {@state} or {/data} where a value goes; got ${JSON.stringify(v)}.`);
  const parts: Part[] = [];
  let lit = "";
  for (let i = 0; i < v.length; i++) {
    const c = v[i]!;
    if ((c === "{" || c === "}") && v[i + 1] === c) {
      lit += c;
      i++;
    } else if (c === "}") return no(cx, at, `has a } with no {; write }} for one.`);
    else if (c === "{") {
      const end = v.indexOf("}", i);
      if (end < 0) return no(cx, at, `has a { with no }; write {{ for one.`);
      const [refText = "", fmt, ...more] = v.slice(i + 1, end).trim().split("|").map((s) => s.trim());
      if (more.length || (fmt !== undefined && fmt !== "clock" && fmt !== "count")) return no(cx, at, `formats {${v.slice(i + 1, end)}} with ${fmt}; a value formats only as |clock (seconds as 4:05) or |count (a list's length).`);
      const ref = parseRef(refText, at, cx);
      if (!ref) return undefined;
      if (lit) parts.push(lit);
      lit = "";
      parts.push(fmt ? { ref, fmt } : { ref });
      i = end;
    } else lit += c;
  }
  if (lit) parts.push(lit);
  return parts;
}

function parseCond(v: Json | undefined, at: string, cx: Ctx): Cond | undefined {
  if (v === undefined) return undefined;
  if (typeof v === "string") {
    const not = v.startsWith("!");
    const ref = parseRef(not ? v.slice(1) : v, at, cx);
    return ref ? (not ? { truthy: ref, not: true } : { truthy: ref }) : undefined;
  }
  const keys = isObj(v) ? Object.keys(v) : [];
  const op = keys[0];
  if (!isObj(v) || keys.length !== 1 || !["eq", "has", "not", "all", "any"].includes(op!)) return no(cx, at, `is a condition: "@state", "!@state", or one of {eq: [a, b]}, {has: [a, b]}, {not: c}, {all: [...]}, {any: [...]}.`);
  const arg = v[op!] as Json;
  if (op === "not") {
    const c = parseCond(arg, `${at}/not`, cx);
    return c ? { op: "not", c } : undefined;
  }
  if (op === "all" || op === "any") {
    if (!Array.isArray(arg) || !arg.length) return no(cx, `${at}/${op}`, `is a list of conditions.`);
    const cs = arg.map((c, i) => parseCond(c, `${at}/${op}/${i}`, cx));
    return cs.every((c) => c) ? { op, cs: cs as Cond[] } : undefined;
  }
  if (!Array.isArray(arg) || arg.length !== 2) return no(cx, `${at}/${op}`, `is a pair of values, [a, b].`);
  const a = parseVal(arg[0], `${at}/${op}/0`, cx);
  const b = parseVal(arg[1], `${at}/${op}/1`, cx);
  return a && b ? { op: op as "eq" | "has", a, b } : undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------------------------------------------

export type FluidBlockKind = "card" | "column" | "row" | "heading" | "text" | "badge" | "image" | "list" | "terms" | "separator" | "alert" | "field" | "check" | "choose" | "button" | "action" | "part" | "for";

/**
 * Each block: the component it renders as (a part names the app's own; a for renders its items), its modifiers beyond
 * id, when and label, and the ones it needs. Public, so a host can build its admission check from it, as
 * standard/hx/fluid/program.schema.json is built.
 */
export const FLUID_BLOCKS: Readonly<Record<FluidBlockKind, { component?: string; mods: readonly string[]; needs?: readonly string[] }>> = {
  card: { component: "Card", mods: [] },
  column: { component: "Stack", mods: ["gap"] },
  row: { component: "Stack", mods: ["gap"] },
  heading: { component: "Heading", mods: ["level"] },
  text: { component: "Text", mods: ["muted"] },
  badge: { component: "Badge", mods: ["tone"] },
  image: { component: "Image", mods: ["alt", "aspect"], needs: ["alt"] },
  list: { component: "List", mods: ["item", "ordered"] },
  terms: { component: "DescriptionList", mods: [] },
  separator: { component: "Separator", mods: [] },
  alert: { component: "Alert", mods: ["detail", "tone"] },
  field: { component: "TextField", mods: ["bind", "hint", "number", "multiline"], needs: ["bind"] },
  check: { component: "Checkbox", mods: ["bind", "hint"], needs: ["bind"] },
  choose: { component: "Select", mods: ["bind", "options", "hint"], needs: ["bind", "options"] },
  button: { component: "ViewButton", mods: ["on", "with", "primary", "current"], needs: ["on"] },
  action: { component: "ActionButton", mods: ["input", "primary"] },
  part: { mods: ["props", "children"] },
  for: { mods: ["each", "where", "sort", "key", "take", "empty"], needs: ["each"] },
};
/** The modifiers every block takes. */
export const FLUID_BLOCK_MODS: readonly string[] = ["id", "when", "label"];
/** A modifier whose literal value is a component prop as it is, checked against the catalog's spec. */
const LITERAL_PROPS: Readonly<Record<string, string>> = { gap: "gap", level: "level", tone: "tone", aspect: "aspect", ordered: "ordered", multiline: "multiline" };

interface CBlock {
  kind: FluidBlockKind;
  at: string;
  id?: string | undefined;
  when?: Cond | undefined;
  label?: Tpl | undefined;
  props: Obj;
  text?: Tpl | undefined;
  url?: Val | undefined;
  children?: CBlock[] | undefined;
  empty?: CBlock[] | undefined;
  source?: Val | undefined;
  where?: Cond | undefined;
  sort?: Val | undefined;
  key?: Val | undefined;
  take?: number | undefined;
  items?: Tpl[] | undefined;
  itemTpl?: Tpl | undefined;
  terms?: [Tpl, Tpl][] | undefined;
  detail?: Tpl | undefined;
  hint?: Tpl | undefined;
  alt?: Tpl | undefined;
  bind?: string | undefined;
  on?: string | undefined;
  with?: Val | undefined;
  current?: Cond | undefined;
  action?: string | undefined;
  input?: [string, Val][] | undefined;
  part?: string | undefined;
  partProps?: [string, PartProp][] | undefined;
}

/** A host part's prop: text with references, a value or reference, or a condition, by the kind its spec gives. */
type PartProp = { tpl: Tpl } | { val: Val } | { cond: Cond } | { tpls: Tpl[] };

interface BlockCtx extends Ctx {
  cat: Catalog;
  events: ReadonlySet<string>;
  ids: Map<string, string>;
  count: { blocks: number };
}

/** An action's input as a program gives it: each field the action takes, each literal of its kind, each reference parsed. */
function parseInput(cx: Ctx, at: string, action: string, a: CatalogAction, input: Obj): [string, Val][] {
  const out: [string, Val][] = [];
  for (const [k, v] of Object.entries(input)) {
    const here = `${at}/${ptrEscape(k)}`;
    const field = own(a.input, k);
    if (field === undefined) {
      cx.problems.push({ path: here, message: `${action} has no input ${k}; its fields are ${Object.keys(a.input).join(", ") || "none"}.` });
      continue;
    }
    const val = parseVal(v, here, cx);
    const fault = val && "lit" in val ? inputFault(field, val.lit) : undefined;
    if (fault) cx.problems.push({ path: here, message: `${action}'s ${k} ${fault}.` });
    else if (val) out.push([k, val]);
  }
  return out;
}

function compileBlocks(v: Json | undefined, at: string, cx: BlockCtx): CBlock[] {
  if (!Array.isArray(v)) {
    cx.problems.push({ path: at, message: "is a list of blocks." });
    return [];
  }
  return v.map((b, i) => compileBlock(b, `${at}/${i}`, cx)).filter((b): b is CBlock => b !== undefined);
}

function compileBlock(b: Json, at: string, cx: BlockCtx): CBlock | undefined {
  if (++cx.count.blocks === FLUID_MAX_BLOCKS + 1) cx.problems.push({ path: at, message: `A program holds at most ${FLUID_MAX_BLOCKS} blocks; this is one more.` });
  if (!isObj(b)) return no(cx, at, `A block is an object with one of ${Object.keys(FLUID_BLOCKS).join(", ")}.`);
  const kinds = Object.keys(b).filter((k) => Object.hasOwn(FLUID_BLOCKS, k)) as FluidBlockKind[];
  if (kinds.length !== 1) return no(cx, at, kinds.length ? `has ${kinds.join(" and ")}; a block is one of them.` : `names no block; a block has one of ${Object.keys(FLUID_BLOCKS).join(", ")}.`);
  const kind = kinds[0]!;
  const def = FLUID_BLOCKS[kind];
  const component = kind === "part" ? (typeof b.part === "string" ? b.part : undefined) : def.component;
  if (kind === "part" && (component === undefined || isHxName(component))) return no(cx, `${at}/part`, `part names one of the app's own components in its catalog (${Object.keys(cx.cat.components).filter((n) => !isHxName(n)).join(", ") || "none"}); Ouro HX's are blocks of their own.`);
  if (component && !own(cx.cat.components, component)) return no(cx, `${at}/${kind}`, `renders as ${component}, which this catalog doesn't hold, so nothing would draw it.`);
  for (const key of Object.keys(b)) if (key !== kind && !FLUID_BLOCK_MODS.includes(key) && !def.mods.includes(key)) cx.problems.push({ path: `${at}/${key}`, message: `${kind} has no ${key}; it takes ${[...FLUID_BLOCK_MODS, ...def.mods].join(", ")}.` });
  for (const need of def.needs ?? []) if (b[need] === undefined) cx.problems.push({ path: `${at}/${need}`, message: `${kind} needs ${need}.` });
  const out: CBlock = { kind, at, props: {} };
  if (b.id !== undefined) {
    if (typeof b.id !== "string" || !ID.test(b.id)) cx.problems.push({ path: `${at}/id`, message: "An id starts with a letter and holds letters, digits, - and _, and is never constructor or prototype." });
    else if (cx.ids.has(b.id)) cx.problems.push({ path: `${at}/id`, message: `${b.id} is also the id at ${cx.ids.get(b.id)}; an id names one block or view.` });
    else {
      cx.ids.set(b.id, at);
      out.id = b.id;
    }
  }
  out.when = parseCond(b.when, `${at}/when`, cx);
  out.label = parseTpl(b.label, `${at}/label`, cx);
  // Literal props: checked against the catalog's own spec, so a value its renderers don't draw is refused here.
  const spec = component ? own(cx.cat.components, component) : undefined;
  for (const [mod, prop] of Object.entries(LITERAL_PROPS)) {
    if (!def.mods.includes(mod) || b[mod] === undefined) continue;
    const t = spec && own(spec.props, prop)?.type;
    const v = b[mod];
    const ok = t?.kind === "enum" ? typeof v === "string" && t.values.includes(v) : t?.kind === "boolean" ? typeof v === "boolean" : t?.kind === "level" ? v === 1 || v === 2 || v === 3 : false;
    if (!ok) cx.problems.push({ path: `${at}/${mod}`, message: `${mod} is ${t?.kind === "enum" ? `one of ${t.values.join(", ")}` : t?.kind === "level" ? "1, 2 or 3" : "true or false"}.` });
    else out.props[prop] = v as Json;
  }
  const flag = (mod: string) => {
    if (b[mod] !== undefined && typeof b[mod] !== "boolean") cx.problems.push({ path: `${at}/${mod}`, message: `${mod} is true or false.` });
    return b[mod] === true;
  };
  const value = b[kind];
  const here = `${at}/${kind}`;
  switch (kind) {
    case "card":
    case "column":
    case "row":
      if (kind !== "card") out.props.direction = kind === "row" ? "horizontal" : "vertical";
      out.children = compileBlocks(value, here, cx);
      break;
    case "heading":
    case "text":
    case "badge":
    case "alert":
      out.text = parseTpl(value, here, cx);
      if (kind === "text" && flag("muted")) out.props.tone = "muted";
      if (kind === "alert") out.detail = parseTpl(b.detail, `${at}/detail`, cx);
      break;
    case "image":
      if (typeof value !== "string") cx.problems.push({ path: here, message: "image is the picture's https URL, or a reference to one." });
      else out.url = parseVal(value, here, cx);
      out.alt = parseTpl(b.alt, `${at}/alt`, cx);
      break;
    case "list":
      if (typeof value === "string") {
        out.source = parseSource(value, here, cx);
        out.itemTpl = parseTpl(b.item ?? "{.}", `${at}/item`, { ...cx, item: true });
      } else if (Array.isArray(value)) {
        if (b.item !== undefined) cx.problems.push({ path: `${at}/item`, message: "item formats a list read from a reference; this list is written out." });
        out.items = value.map((t, i) => parseTpl(t, `${here}/${i}`, cx) ?? []);
      } else cx.problems.push({ path: here, message: "list is a list of text, or a reference to a list with item saying how each reads." });
      break;
    case "terms":
      if (!Array.isArray(value) || !value.every((p) => Array.isArray(p) && p.length === 2)) cx.problems.push({ path: here, message: "terms is a list of [term, detail] pairs of text." });
      else out.terms = (value as Json[][]).map((p, i) => [parseTpl(p[0], `${here}/${i}/0`, cx) ?? [], parseTpl(p[1], `${here}/${i}/1`, cx) ?? []]);
      break;
    case "separator":
      if (value !== true) cx.problems.push({ path: here, message: "separator is true." });
      break;
    case "field":
    case "check":
    case "choose": {
      out.text = parseTpl(value, here, cx);
      out.hint = parseTpl(b.hint, `${at}/hint`, cx);
      if (kind === "field" && flag("number")) out.props.type = "number";
      const bind = b.bind;
      const wants: StateType = kind === "check" ? "flag" : "text";
      if (typeof bind !== "string") {
        if (bind !== undefined) cx.problems.push({ path: `${at}/bind`, message: "bind is @state or a pointer into the app's data, such as /servings." });
        break;
      }
      if (bind.startsWith("@")) {
        const type = own(cx.states, bind.slice(1));
        if (type !== wants || (kind === "field" && out.props.type === "number")) cx.problems.push({ path: `${at}/bind`, message: `${kind} writes ${kind === "field" && out.props.type === "number" ? "a number, which only a data pointer holds" : `${wants === "flag" ? "true or false" : "text"}`}; ${bind} is ${type ? `a ${type} state` : "no state of this program"}.` });
        else out.bind = `${FLUID_STATE_ROOT}/${bind.slice(1)}`;
      } else if (!isDataPointer(bind) || bind.startsWith(`${FLUID_STATE_ROOT}/`) || bind === FLUID_STATE_ROOT || bind === "/" || bind.split("/").some((s) => s.startsWith("@"))) cx.problems.push({ path: `${at}/bind`, message: `bind is @state or a fixed pointer into the app's data, such as /servings, never under ${FLUID_STATE_ROOT} and never naming __proto__, constructor or prototype.` });
      else out.bind = bind;
      if (kind === "choose") {
        if (typeof b.options === "string") {
          out.source = parseSource(b.options, `${at}/options`, cx);
          out.itemTpl = [{ ref: { kind: "item", segs: [] } }];
        } else if (Array.isArray(b.options)) out.items = b.options.map((t, i) => parseTpl(t, `${at}/options/${i}`, cx) ?? []);
        else if (b.options !== undefined) cx.problems.push({ path: `${at}/options`, message: "options is a list of text, or a reference to one." });
      }
      break;
    }
    case "button":
      out.text = parseTpl(value, here, cx);
      if (typeof b.on !== "string" || !(cx.events.has(b.on) || b.on === FLUID_BACK)) cx.problems.push({ path: `${at}/on`, message: `${JSON.stringify(b.on)} is not one of this program's events: ${[...cx.events].join(", ") || "none"}.` });
      else out.on = b.on;
      out.with = parseVal(b.with, `${at}/with`, cx);
      if (flag("primary")) out.props.emphasis = "primary";
      out.current = parseCond(b.current, `${at}/current`, cx);
      break;
    case "action": {
      const a = typeof value === "string" ? own(cx.cat.actions, value) : undefined;
      if (!a || typeof value !== "string") {
        cx.problems.push({ path: here, message: `${JSON.stringify(value)} is not one of the app's actions: ${Object.keys(cx.cat.actions).join(", ") || "none"}.` });
        break;
      }
      out.action = value;
      if (flag("primary")) out.props.emphasis = "primary";
      const input = b.input ?? {};
      if (!isObj(input)) cx.problems.push({ path: `${at}/input`, message: "input is an object of the action's fields." });
      else if (a.personOnly && Object.keys(input).length) cx.problems.push({ path: `${at}/input`, message: a.personOnly.refusal.summary, refusal: a.personOnly.refusal });
      else {
        out.input = parseInput(cx, `${at}/input`, value, a, input as Obj);
      }
      break;
    }
    case "part": {
      const spec = own(cx.cat.components, component!)!;
      out.part = component!;
      const given = b.props ?? {};
      if (!isObj(given)) {
        cx.problems.push({ path: `${at}/props`, message: "props is an object of the part's props." });
        break;
      }
      out.partProps = [];
      for (const [key, p] of Object.entries(spec.props)) {
        const v = own(given, key) as Json | undefined;
        const where = `${at}/props/${ptrEscape(key)}`;
        if (p.type.kind === "children") continue;
        if (v === undefined) {
          if (p.required) cx.problems.push({ path: where, message: `${component} needs ${key}: ${p.description}` });
          continue;
        }
        const t = p.type;
        if (t.kind === "string") {
          const tpl = parseTpl(v, where, cx);
          if (tpl) out.partProps.push([key, { tpl }]);
        } else if (t.kind === "boolean") {
          if (typeof v === "boolean") out.partProps.push([key, { val: { lit: v } }]);
          else {
            const cond = parseCond(v, where, cx);
            if (cond) out.partProps.push([key, { cond }]);
          }
        } else if ((t.kind === "strings" || t.kind === "terms") && typeof v === "string") {
          const val = parseSource(v, where, cx);
          if (val) out.partProps.push([key, { val }]);
        } else if (t.kind === "strings" && Array.isArray(v)) out.partProps.push([key, { tpls: v.map((x, i) => parseTpl(x, `${where}/${i}`, cx) ?? []) }]);
        else {
          const fault = partLiteralFault(t, v);
          if (fault) cx.problems.push({ path: where, message: `${component}'s ${key} ${fault}; got ${JSON.stringify(v)}.` });
          else out.partProps.push([key, { val: { lit: v } }]);
        }
      }
      for (const key of Object.keys(given)) if (!own(spec.props, key) || spec.props[key]!.type.kind === "children") cx.problems.push({ path: `${at}/props/${ptrEscape(key)}`, message: `${component} has no prop ${key}${spec.props[key]?.type.kind === "children" ? "; its children are the part's children" : ""}.` });
      const holds = Object.values(spec.props).some((p) => p.type.kind === "children");
      if (b.children !== undefined) {
        if (!holds) cx.problems.push({ path: `${at}/children`, message: `${component} has no children.` });
        else out.children = compileBlocks(b.children, `${at}/children`, cx);
      }
      break;
    }
    case "for": {
      if (typeof value !== "string") cx.problems.push({ path: here, message: "for is a reference to a list." });
      else out.source = parseSource(value, here, cx);
      const inner: BlockCtx = { ...cx, item: true };
      out.where = parseCond(b.where, `${at}/where`, inner);
      out.sort = parseVal(b.sort, `${at}/sort`, inner);
      out.key = parseVal(b.key, `${at}/key`, inner);
      if (b.take !== undefined) {
        if (typeof b.take !== "number" || !Number.isInteger(b.take) || b.take < 1) cx.problems.push({ path: `${at}/take`, message: "take is a whole number from 1." });
        else out.take = b.take;
      }
      out.children = compileBlocks(b.each, `${at}/each`, inner);
      if (b.empty !== undefined) out.empty = compileBlocks(b.empty, `${at}/empty`, cx);
      break;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------------------------------------------

type CStep =
  | { op: "set"; name: string; to: Val; when?: Cond }
  | { op: "toggle" | "next" | "prev" | "pause" | "stop"; name: string; when?: Cond }
  | { op: "start"; name: string; seconds?: Val; when?: Cond }
  | { op: "peek" | "go"; view: string; when?: Cond }
  | { op: "back"; when?: Cond };

/** Each step, and what it works on: the kinds of state, a view, or the view the person came from. */
export const FLUID_STEPS: Readonly<Record<string, readonly StateType[] | "view" | "back">> = {
  set: ["text", "flag", "index"],
  toggle: ["flag"],
  next: ["index"],
  prev: ["index"],
  start: ["timer"],
  pause: ["timer"],
  stop: ["timer"],
  peek: "view",
  go: "view",
  back: "back",
};

function compileSteps(v: Json, at: string, cx: Ctx, views: ReadonlySet<string>): CStep[] {
  if (!Array.isArray(v)) {
    cx.problems.push({ path: at, message: "An event is a list of steps." });
    return [];
  }
  const out: CStep[] = [];
  v.forEach((s, i) => {
    const here = `${at}/${i}`;
    const ops = isObj(s) ? Object.keys(s).filter((k) => Object.hasOwn(FLUID_STEPS, k)) : [];
    if (!isObj(s) || ops.length !== 1) return void cx.problems.push({ path: here, message: `A step is an object with one of ${Object.keys(FLUID_STEPS).join(", ")}.` });
    const op = ops[0]!;
    const allowed = op === "set" ? ["to"] : op === "start" ? ["seconds"] : [];
    for (const key of Object.keys(s)) if (key !== op && key !== "when" && !allowed.includes(key)) cx.problems.push({ path: `${here}/${key}`, message: `${op} has no ${key}.` });
    const when = parseCond(s.when, `${here}/when`, cx);
    const target = s[op];
    const kind = FLUID_STEPS[op]!;
    if (kind === "back") {
      if (target !== true) cx.problems.push({ path: `${here}/back`, message: "back is true." });
      return void out.push(when ? { op: "back", when } : { op: "back" });
    }
    if (kind === "view") {
      if (typeof target !== "string" || !views.has(target)) return void cx.problems.push({ path: `${here}/${op}`, message: `${JSON.stringify(target)} is not one of this program's views: ${[...views].join(", ")}.` });
      return void out.push({ op: op as "peek" | "go", view: target, ...(when ? { when } : {}) });
    }
    const type = typeof target === "string" ? own(cx.states, target) : undefined;
    if (typeof target !== "string" || !type || !kind.includes(type)) return void cx.problems.push({ path: `${here}/${op}`, message: `${op} works on ${kind.map((k) => (k === "index" ? "an index" : `a ${k}`)).join(" or ")} state; ${JSON.stringify(target)} is ${type ? (type === "index" ? "an index" : `a ${type}`) : "no state of this program"}.` });
    if (op === "set") {
      if (s.to === undefined) return void cx.problems.push({ path: `${here}/to`, message: "set needs to: a value or a reference." });
      const to = parseVal(s.to, `${here}/to`, cx);
      if (to) out.push({ op, name: target, to, ...(when ? { when } : {}) });
    } else if (op === "start") {
      const seconds = parseVal(s.seconds, `${here}/seconds`, cx);
      out.push({ op, name: target, ...(seconds ? { seconds } : {}), ...(when ? { when } : {}) });
    } else out.push({ op: op as "toggle" | "next" | "prev" | "pause" | "stop", name: target, ...(when ? { when } : {}) });
  });
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Lowering a program
// ---------------------------------------------------------------------------------------------------------------

/** A program lowered and checked against a catalog: what `renderFluid` and `pressFluid` run. Opaque to callers. */
export interface CompiledFluid {
  readonly catalog: Catalog;
  readonly program: FluidProgram;
  readonly states: Readonly<Record<string, StateType>>;
  readonly starts: Readonly<Record<string, Json>>;
  readonly indexes: Readonly<Record<string, Val>>;
  readonly views: Readonly<Record<string, CBlock[]>>;
  readonly events: Readonly<Record<string, CStep[]>>;
  readonly reads: readonly (readonly [string, string, readonly (readonly [string, Val])[]])[];
}

/**
 * Lowers a program against an app's catalog, when the app builds or live, with the same checks: every block, state,
 * reference, event, view and action, each against what the catalog and the program hold. It gives the lowered program,
 * or every problem with its path in the program, and nothing that can run. ViewButton joins the catalog (`fluidCatalog`).
 */
export function compileFluid(cat: Catalog, program: unknown): { fluid: CompiledFluid } | { problems: FluidProblem[] } {
  if (!isObj(cat) || typeof cat.catalogId !== "string" || !isObj(cat.components) || !isObj(cat.actions)) {
    return { problems: [{ path: "/catalog", message: "Expected a loaded catalog. Fix: pass the A2UI catalog JSON through loadCatalog before compileFluid." }] };
  }
  const catalogProblems = agentCatalogProblems(cat);
  if (catalogProblems.length) return { problems: catalogProblems };
  const shape = 'A program is { "fluid": 1, "start": view, "views": { view: [blocks] }, "state"?: { name: { type: start } }, "on"?: { event: [steps] } }.';
  if (!isObj(program)) return { problems: [{ path: "", message: shape }] };
  const deep = tooDeep(program);
  if (deep) return { problems: [deep] };
  const big = tooBig(program);
  if (big) return { problems: [big] };
  const problems: FluidProblem[] = [];
  if (program.rev !== undefined && typeof program.rev !== "string") problems.push({ path: "/rev", message: "rev is text." });
  for (const key of Object.keys(program)) if (!["fluid", "rev", "start", "views", "state", "on", "reads"].includes(key)) problems.push({ path: `/${ptrEscape(key)}`, message: `A program has no ${key}. ${shape}` });
  if (program.fluid !== FLUID_VERSION) problems.push({ path: "/fluid", message: `fluid is ${FLUID_VERSION}, the version of the program format this core reads.` });
  const full = fluidCatalog(cat);
  const states: Record<string, StateType> = {};
  const starts: Record<string, Json> = {};
  const indexSources: Record<string, Json> = {};
  const stateDecls = program.state ?? {};
  if (!isObj(stateDecls)) problems.push({ path: "/state", message: "state is an object of { name: { type: start } }." });
  else
    for (const [name, decl] of Object.entries(stateDecls)) {
      const at = `/state/${ptrEscape(name)}`;
      const types = isObj(decl) ? Object.keys(decl) : [];
      const type = types[0] as StateType | undefined;
      if (!NAME.test(name)) problems.push({ path: at, message: "A state's name starts with a lower-case letter and holds letters and digits, and is never constructor or prototype." });
      else if (!isObj(decl) || types.length !== 1 || !STATE_TYPES.includes(type!)) problems.push({ path: at, message: 'A state is one of {"text": "" or null}, {"flag": false}, {"index": "/a/list"} or {"timer": null}.' });
      else {
        const start = decl[type!] as Json;
        const ok = type === "text" ? typeof start === "string" || start === null : type === "flag" ? typeof start === "boolean" : type === "index" ? typeof start === "string" && isRefText(start) : start === null;
        if (!ok) problems.push({ path: `${at}/${type}`, message: type === "text" ? "A text state starts as text or null." : type === "flag" ? "A flag state starts true or false." : type === "index" ? "An index state names its list, such as /recipe/steps." : "A timer state starts null." });
        else {
          states[name] = type!;
          starts[name] = type === "index" ? 0 : start;
          if (type === "index") indexSources[name] = start;
        }
      }
    }
  const views = isObj(program.views) ? program.views : {};
  if (!isObj(program.views) || !Object.keys(program.views).length) problems.push({ path: "/views", message: "views is an object of at least one { view: [blocks] }." });
  const viewNames = new Set(Object.keys(views));
  if (typeof program.start !== "string" || !viewNames.has(program.start)) problems.push({ path: "/start", message: `start is one of the program's views: ${[...viewNames].join(", ") || "none"}.` });
  const on = program.on ?? {};
  if (!isObj(on)) problems.push({ path: "/on", message: "on is an object of { event: [steps] }." });
  const eventNames = new Set(isObj(on) ? Object.keys(on) : []);
  const base: Ctx = { problems, states, item: false, value: false };
  const indexes: Record<string, Val> = {};
  // An index's list may turn on a text or flag state, never on an index or a timer, so reading one never loops.
  const listStates = Object.fromEntries(Object.entries(states).filter(([, t]) => t === "text" || t === "flag"));
  for (const [name, source] of Object.entries(indexSources)) {
    const v = parseVal(source, `/state/${ptrEscape(name)}/index`, { ...base, states: listStates });
    if (v) indexes[name] = v;
  }
  const ids = new Map<string, string>([[FLUID_ROOT, "the surface's own root"]]);
  for (const v of viewNames) {
    if (ids.has(v)) problems.push({ path: `/views/${ptrEscape(v)}`, message: `${v} is the surface's own root; give the view another name.` });
    if (!ID.test(v)) problems.push({ path: `/views/${ptrEscape(v)}`, message: "A view's name starts with a letter and holds letters, digits, - and _, and is never constructor or prototype." });
    ids.set(v, `/views/${ptrEscape(v)}`);
  }
  const bx: BlockCtx = { ...base, cat: full, events: eventNames, ids, count: { blocks: 0 } };
  const compiled: Record<string, CBlock[]> = {};
  for (const [v, blocks] of Object.entries(views)) compiled[v] = compileBlocks(blocks as Json, `/views/${ptrEscape(v)}`, bx);
  const reads: [string, string, [string, Val][]][] = [];
  const readDecls = program.reads ?? {};
  if (!isObj(readDecls)) problems.push({ path: "/reads", message: "reads is an object of { pointer: { action, input? } }." });
  else
    for (const [pointer, r] of Object.entries(readDecls)) {
      const at = `/reads/${ptrEscape(pointer)}`;
      const a = isObj(r) && typeof r.action === "string" ? own(full.actions, r.action) : undefined;
      if (!isDataPointer(pointer) || pointer === "/" || pointer === FLUID_STATE_ROOT || pointer.startsWith(`${FLUID_STATE_ROOT}/`)) problems.push({ path: at, message: `A read writes at a pointer into the app's data, such as /transcript, never / or under ${FLUID_STATE_ROOT}.` });
      else if (!isObj(r) || Object.keys(r).some((k) => k !== "action" && k !== "input") || (r.input !== undefined && !isObj(r.input))) problems.push({ path: at, message: "A read is { action, input? }." });
      else if (!a) problems.push({ path: `${at}/action`, message: `${JSON.stringify(r.action)} is not one of the app's actions: ${Object.keys(full.actions).join(", ") || "none"}.` });
      else if (a.consent !== "read") problems.push({ path: `${at}/action`, message: `${r.action} is a ${a.consent} action; a surface reads only by an action whose consent is read, and changes nothing by reading.` });
      else {
        reads.push([pointer, r.action as string, parseInput(base, `${at}/input`, r.action as string, a, (r.input ?? {}) as Obj)]);
      }
    }
  const events: Record<string, CStep[]> = {};
  if (isObj(on))
    for (const [e, steps] of Object.entries(on)) {
      if (!NAME.test(e)) problems.push({ path: `/on/${ptrEscape(e)}`, message: "An event's name starts with a lower-case letter and holds letters and digits, and is never constructor or prototype." });
      events[e] = compileSteps(steps as Json, `/on/${ptrEscape(e)}`, { ...base, value: true }, viewNames);
    }
  if (problems.length) return { problems };
  return { fluid: { catalog: full, program: structuredClone(program) as unknown as FluidProgram, states, starts, indexes, views: compiled, events, reads } };
}

/** The problem with a program or a patch nested past FLUID_MAX_DEPTH, where it first does, or undefined. */
function tooDeep(v: unknown): FluidProblem | undefined {
  const at = tooNestedAt(v, "", MAX_NESTING - FLUID_MAX_DEPTH);
  return at === undefined ? undefined : { path: at, message: `This value is more than ${FLUID_MAX_DEPTH} lists and objects deep; a program or a patch nests less.` };
}

/** The problem with a program or a patch over FLUID_MAX_BYTES as UTF-8 JSON, or undefined. */
function tooBig(v: unknown): FluidProblem | undefined {
  const bytes = utf8Length(JSON.stringify(v));
  return bytes > FLUID_MAX_BYTES ? { path: "", message: `This is ${bytes} bytes of JSON; a program or a patch is at most ${FLUID_MAX_BYTES}.` } : undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Running a program
// ---------------------------------------------------------------------------------------------------------------

/** A run at the program's start: every state at its start value, on the start view. */
export function startRun(f: CompiledFluid): FluidRun {
  return { values: structuredClone(f.starts) as { [name: string]: Json }, stack: [{ view: f.program.start }] };
}

interface Scope {
  data: Json;
  run: FluidRun;
  now: number;
  item?: Json;
  value?: Json;
}

const timerLeft = (t: Json | undefined, now: number): number | null => {
  if (!isObj(t)) return null;
  if (typeof t.endsAt === "number") return Math.max(0, Math.ceil((t.endsAt - now) / 1000));
  if (typeof t.left === "number") return t.left;
  return null;
};

function listAt(f: CompiledFluid, name: string, s: Scope): Json[] {
  const src = own(f.indexes, name);
  const list = src ? evalVal(f, src, s) : undefined;
  return Array.isArray(list) ? list : [];
}

/** An index as it reads now: within its list, from 0. */
function indexNow(f: CompiledFluid, name: string, s: Scope): number {
  const count = listAt(f, name, s).length;
  const v = s.run.values[name];
  const n = typeof v === "number" && Number.isInteger(v) ? v : 0;
  return Math.max(0, Math.min(n, count - 1));
}

function stateValue(f: CompiledFluid, name: string, prop: string, s: Scope): Json | undefined {
  const type = f.states[name];
  const v = s.run.values[name];
  if (type === "index") {
    const count = listAt(f, name, s).length;
    const n = indexNow(f, name, s);
    return prop === "n" ? n + 1 : prop === "count" ? count : prop === "first" ? n === 0 : prop === "last" ? n >= count - 1 : n;
  }
  if (type === "timer") {
    const left = timerLeft(v, s.now);
    const paused = isObj(v) && typeof v.left === "number";
    if (prop === "running") return left !== null && left > 0 && !paused;
    if (prop === "paused") return paused;
    if (prop === "done") return left === 0;
    return left;
  }
  return v;
}

function segText(f: CompiledFluid, seg: Seg, s: Scope): string {
  return typeof seg === "string" ? seg : asText(stateValue(f, seg.state, "", s));
}

function evalRef(f: CompiledFluid, r: Ref, s: Scope): Json | undefined {
  if (r.kind === "value") return s.value ?? null;
  if (r.kind === "state") return stateValue(f, r.name, r.prop, s);
  const pointer = r.segs.map((g) => `/${ptrEscape(segText(f, g, s))}`).join("");
  return getPointer(r.kind === "item" ? (s.item ?? null) : s.data, pointer);
}

const evalVal = (f: CompiledFluid, v: Val, s: Scope): Json | undefined => ("lit" in v ? v.lit : evalRef(f, v.ref, s));

const clock = (v: Json | undefined): string => {
  if (typeof v !== "number" || !Number.isFinite(v)) return "";
  const total = Math.max(0, Math.round(v));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = String(total % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};

function evalTpl(f: CompiledFluid, t: Tpl, s: Scope): string {
  return t.map((p) => (typeof p === "string" ? p : p.fmt === "clock" ? clock(evalRef(f, p.ref, s)) : p.fmt === "count" ? String(((v) => (Array.isArray(v) ? v.length : 0))(evalRef(f, p.ref, s))) : asText(evalRef(f, p.ref, s)))).join("");
}

const truthy = (v: Json | undefined): boolean => !(v === undefined || v === null || v === false || v === "" || v === 0 || (Array.isArray(v) && v.length === 0));

function evalCond(f: CompiledFluid, c: Cond, s: Scope): boolean {
  if ("truthy" in c) return truthy(evalRef(f, c.truthy, s)) !== (c.not === true);
  if ("c" in c) return !evalCond(f, c.c, s);
  if ("cs" in c) return c.op === "all" ? c.cs.every((x) => evalCond(f, x, s)) : c.cs.some((x) => evalCond(f, x, s));
  const a = evalVal(f, c.a, s);
  const b = evalVal(f, c.b, s);
  if (c.op === "eq") return sameJson(a ?? null, b ?? null);
  if (Array.isArray(a)) return a.some((x) => sameJson(x, b ?? null));
  return asText(a).toLowerCase().includes(asText(b).toLowerCase());
}

/** Sorts numbers by value, then everything else by its text, code unit by code unit, so every kit sorts alike. */
function compareSort(a: Json | undefined, b: Json | undefined): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "number") return -1;
  if (typeof b === "number") return 1;
  const x = asText(a);
  const y = asText(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

const keyPart = (k: string) => k.replace(/~/g, "~0").replace(/\./g, "~1");

interface RenderCx {
  f: CompiledFluid;
  count: number;
  problems: FluidProblem[];
}

/**
 * The list a for, a list or a choose reads: nothing yet when its reference holds nothing (data still to arrive), and a
 * problem, never an empty list, when it holds something that isn't a list.
 */
function listOf(rx: RenderCx, b: CBlock, s: Scope): Json[] {
  const v = b.source ? evalVal(rx.f, b.source, s) : undefined;
  if (v === undefined || v === null) return [];
  if (Array.isArray(v)) return v;
  rx.problems.push({ path: `${b.at}/${b.kind === "choose" ? "options" : b.kind}`, message: `reads ${JSON.stringify(v).slice(0, 80)}, which is not a list.` });
  return [];
}

function renderBlocks(rx: RenderCx, blocks: readonly CBlock[], s: Scope, parent: string, suffix: string): ComposedNode[] {
  const nodes: ComposedNode[] = [];
  blocks.forEach((b, i) => {
    if (rx.problems.length) return;
    if (b.when && !evalCond(rx.f, b.when, s)) return;
    const id = b.id !== undefined ? `${b.id}${suffix}` : `${parent}.${i}`;
    if (b.kind === "for") {
      const list = listOf(rx, b, s);
      let items = list.map((item, index) => ({ item, index }));
      if (b.where) items = items.filter((it) => evalCond(rx.f, b.where!, { ...s, item: it.item }));
      if (b.sort) items = items.map((it) => ({ ...it, by: evalVal(rx.f, b.sort!, { ...s, item: it.item }) })).sort((x, y) => compareSort(x.by, y.by) || x.index - y.index);
      if (b.take !== undefined) items = items.slice(0, b.take);
      if (!items.length && b.empty) nodes.push(...renderBlocks(rx, b.empty, s, id, suffix));
      const seen = new Map<string, number>();
      for (const it of items) {
        const raw = b.key ? asText(evalVal(rx.f, b.key, { ...s, item: it.item })) : String(it.index);
        const n = seen.get(raw) ?? 0;
        seen.set(raw, n + 1);
        // Escaping leaves a ~ only before 0 or 1, so ~d and a count never meet an escaped key.
        const key = `${keyPart(raw)}${n ? `~d${n}` : ""}`;
        nodes.push(...renderBlocks(rx, b.children ?? [], { ...s, item: it.item }, `${id}.${key}`, `${suffix}.${key}`));
      }
      return;
    }
    if (++rx.count > FLUID_MAX_NODES) return void rx.problems.push({ path: b.at, message: `This view renders more than ${FLUID_MAX_NODES} nodes; show fewer, such as with take.` });
    const node = renderNode(rx, b, s, id, suffix);
    if (node) nodes.push(node);
  });
  return nodes;
}

function renderNode(rx: RenderCx, b: CBlock, s: Scope, id: string, suffix: string): ComposedNode | undefined {
  const f = rx.f;
  const tpl = (t: Tpl | undefined) => (t ? evalTpl(f, t, s) : "");
  const props: Obj = {};
  const component = b.kind === "part" ? b.part! : FLUID_BLOCKS[b.kind].component!;
  let children: ComposedNode[] = [];
  switch (b.kind) {
    case "card":
    case "column":
    case "row":
      if (b.kind !== "card") Object.assign(props, { direction: "vertical", gap: "medium" });
      children = renderBlocks(rx, b.children ?? [], s, id, suffix);
      break;
    case "heading":
      Object.assign(props, { text: tpl(b.text), level: 2 });
      break;
    case "text":
      Object.assign(props, { text: tpl(b.text), tone: "default" });
      break;
    case "badge":
      Object.assign(props, { text: tpl(b.text), tone: "neutral" });
      break;
    case "alert":
      Object.assign(props, { title: tpl(b.text), ...(b.detail ? { text: tpl(b.detail) } : {}), tone: "info" });
      break;
    case "image":
      Object.assign(props, { url: asText(b.url ? evalVal(f, b.url, s) : null), description: tpl(b.alt), aspect: "landscape" });
      break;
    case "list": {
      const items = b.items ? b.items.map(tpl) : listOf(rx, b, s).map((item) => evalTpl(f, b.itemTpl ?? [], { ...s, item }));
      Object.assign(props, { items, ordered: false });
      break;
    }
    case "terms":
      props.items = (b.terms ?? []).map(([t, d]) => ({ term: tpl(t), detail: tpl(d) }));
      break;
    case "separator":
      break;
    case "field":
      Object.assign(props, { label: tpl(b.text), value: b.bind!, ...(b.hint ? { hint: tpl(b.hint) } : {}), type: "text", multiline: false });
      break;
    case "check":
      Object.assign(props, { label: tpl(b.text), value: b.bind!, ...(b.hint ? { hint: tpl(b.hint) } : {}) });
      break;
    case "choose": {
      const options = b.items ? b.items.map(tpl) : listOf(rx, b, s).map((item) => evalTpl(f, b.itemTpl ?? [], { ...s, item }));
      Object.assign(props, { label: tpl(b.text), value: b.bind!, options, ...(b.hint ? { hint: tpl(b.hint) } : {}) });
      break;
    }
    case "button": {
      const value = b.with ? evalVal(f, b.with, s) : undefined;
      Object.assign(props, { label: tpl(b.text), event: b.on!, ...(value === undefined || value === null ? {} : { value: asText(value) }), emphasis: "secondary", current: b.current ? evalCond(f, b.current, s) : false });
      break;
    }
    case "action": {
      const input = resolveInput(f, b.action!, b.input ?? [], s, `${b.at}/input`, rx.problems);
      Object.assign(props, actionButtonProps(f.catalog, b.action!, input), { emphasis: "secondary" });
      break;
    }
    case "part":
      for (const [key, p] of b.partProps ?? []) {
        if ("tpl" in p) props[key] = tpl(p.tpl);
        else if ("cond" in p) props[key] = evalCond(f, p.cond, s);
        else if ("tpls" in p) props[key] = p.tpls.map(tpl);
        else {
          const v = evalVal(f, p.val, s);
          if (v !== undefined) props[key] = v;
        }
      }
      children = renderBlocks(rx, b.children ?? [], s, id, suffix);
      break;
    case "for":
      return undefined;
  }
  Object.assign(props, b.props);
  if (b.label) props["@label"] = tpl(b.label);
  return { id, component, props, children };
}

/**
 * An action's input as it stands: each reference read now, a field whose reference holds nothing left out, and every
 * value checked against its field's kind, so no malformed value reaches the app.
 */
function resolveInput(f: CompiledFluid, action: string, input: readonly (readonly [string, Val])[], s: Scope, at: string, problems: FluidProblem[]): Obj {
  const out: Obj = {};
  const a = f.catalog.actions[action]!;
  for (const [k, v] of input) {
    const got = evalVal(f, v, s);
    if (got === undefined || got === null) continue;
    const fault = inputFault(a.input[k]!, got);
    if (fault) problems.push({ path: `${at}/${ptrEscape(k)}`, message: `${action}'s ${k} ${fault}.` });
    else out[k] = got;
  }
  return out;
}

/** The data model a renderer's fields read and write: the app's data, and the surface's text and flag states under `/@`. */
function modelFor(f: CompiledFluid, data: Json, run: FluidRun): Obj {
  const states: Obj = {};
  for (const [name, type] of Object.entries(f.states)) if (type === "text" || type === "flag") states[name] = run.values[name] ?? f.starts[name] ?? null;
  return { ...(isObj(data) ? (data as Obj) : {}), "@": states };
}

/** A number a value gives: a finite number, or text that reads as one ("60"), else undefined. */
function numberOf(v: Json | undefined): number | undefined {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : undefined;
}

const nowProblem = (now: unknown): FluidProblem[] => (typeof now === "number" && Number.isSafeInteger(now) ? [] : [{ path: "/now", message: "now is whole milliseconds since the epoch." }]);

/**
 * Every problem with a run against its program: it is what startRun, pressFluid and carryRun give, each state's value
 * of its type and the views the program's, at most FLUID_MAX_STACK deep. A run a host kept is checked before it runs, so
 * a malformed one is refused rather than drawn; carryRun mends one from an older program.
 */
export function runProblems(f: CompiledFluid, run: unknown): FluidProblem[] {
  if (!isObj(run) || !isObj(run.values) || !Array.isArray(run.stack) || Object.keys(run).some((k) => k !== "values" && k !== "stack")) return [{ path: "", message: "A run is { values, stack }. Fix: startRun, or carryRun to mend one." }];
  const problems: FluidProblem[] = [];
  const stack = run.stack as unknown[];
  if (stack.length < 1 || stack.length > FLUID_MAX_STACK) problems.push({ path: "/stack", message: `A run's stack holds 1 to ${FLUID_MAX_STACK} views; this one holds ${stack.length}.` });
  stack.forEach((fr, i) => {
    if (!frameFits(f, fr) || Object.keys(fr as object).some((k) => !["view", "focus", "anchor"].includes(k)) || ((fr as Obj).focus !== undefined && typeof (fr as Obj).focus !== "string") || ((fr as Obj).anchor !== undefined && typeof (fr as Obj).anchor !== "string")) problems.push({ path: `/stack/${i}`, message: `A frame is { view, focus?, anchor? }, its view one of this program's: ${Object.keys(f.views).join(", ")}.` });
  });
  const values = run.values as Obj;
  for (const key of Object.keys(values)) if (!Object.hasOwn(f.states, key)) problems.push({ path: `/values/${ptrEscape(key)}`, message: `${key} is no state of this program. Fix: carryRun.` });
  for (const [name, type] of Object.entries(f.states)) {
    const v = values[name];
    if (!valueFits(type, v)) problems.push({ path: `/values/${ptrEscape(name)}`, message: `${name} is ${type === "text" ? "text or null" : type === "flag" ? "true or false" : type === "index" ? "a whole number from 0" : "null, { endsAt } in whole milliseconds, or { left } in whole seconds above 0"}.` });
  }
  return problems;
}

/** Whether a value is one a state of this type holds: text or null, true or false, a whole number from 0, or a timer. */
function valueFits(type: StateType, v: unknown): boolean {
  if (type === "text") return typeof v === "string" || v === null;
  if (type === "flag") return typeof v === "boolean";
  if (type === "index") return Number.isSafeInteger(v) && (v as number) >= 0;
  if (v === null) return true;
  if (!isObj(v) || Object.keys(v).length !== 1) return false;
  // Own keys only: a value with another prototype never passes on a key it inherits.
  if (Object.hasOwn(v, "endsAt")) return Number.isSafeInteger(v.endsAt);
  return Object.hasOwn(v, "left") && Number.isSafeInteger(v.left) && (v.left as number) > 0;
}

/** Whether a frame names one of this program's views: the part of a frame carryRun can keep. */
const frameFits = (f: CompiledFluid, fr: unknown): fr is Obj & { view: string } => isObj(fr) && typeof fr.view === "string" && Object.hasOwn(f.views, fr.view);

/** Every problem with what a call was given: the time, the run, and data no deeper than MAX_NESTING. */
function givenProblems(f: CompiledFluid, data: Json, run: FluidRun, now: number): FluidProblem[] {
  const deep = tooNestedAt(data, "/data");
  return [...nowProblem(now), ...runProblems(f, run).map((p) => ({ ...p, path: `/run${p.path}` })), ...(deep === undefined ? [] : [{ path: deep, message: `The data is more than ${MAX_NESTING} lists and objects deep.` }])];
}

/**
 * What the person sees now: the tree of the view they are on, checked against the catalog (`validateTree`); the data
 * model its fields read and write; and `wakeAt`, the time the tree next changes by itself (a running timer's next
 * second), when it does. Or every problem, and nothing to draw.
 */
export function renderFluid(f: CompiledFluid, data: Json, run: FluidRun, now: number): { tree: ComposedNode; data: Obj; wakeAt?: number } | { problems: FluidProblem[] } {
  const bad = givenProblems(f, data, run, now);
  if (bad.length) return { problems: bad };
  const frame = run.stack.at(-1)!;
  const blocks = f.views[frame.view]!;
  const rx: RenderCx = { f, count: 1, problems: [] };
  const s: Scope = { data, run, now };
  const children = renderBlocks(rx, blocks, s, frame.view, "");
  if (rx.problems.length) return { problems: rx.problems };
  // The root keeps one id while the view changes, so a renderer that applies updates can follow a peek (updateBetween).
  const view: ComposedNode = { id: frame.view, component: "Stack", props: { direction: "vertical", gap: "medium" }, children };
  const tree: ComposedNode = { id: FLUID_ROOT, component: "Stack", props: { direction: "vertical", gap: "medium" }, children: [view] };
  const invalid = validateTree(f.catalog, tree);
  if (invalid.length) return { problems: invalid };
  let wakeAt: number | undefined;
  for (const [name, type] of Object.entries(f.states)) {
    const t = run.values[name];
    if (type !== "timer" || !isObj(t) || typeof t.endsAt !== "number" || t.endsAt <= now) continue;
    const step = (t.endsAt - now) % 1000 || 1000;
    wakeAt = Math.min(wakeAt ?? Infinity, now + step);
  }
  return { tree, data: modelFor(f, data, run), ...(wakeAt === undefined ? {} : { wakeAt }) };
}

/**
 * The reads the host runs for the surface as it stands: for each of the program's `reads`, the pointer it fills, the
 * read action and its input, resolved against the data and the run (so it changes when a state its input reads
 * changes). The surface itself never fetches: the host runs each through its own door for the person, with its own
 * authority, and puts what it gives at the pointer.
 */
export function fluidReads(f: CompiledFluid, data: Json, run: FluidRun, now: number): { reads: { path: string; action: string; input: Obj }[] } | { problems: FluidProblem[] } {
  const bad = givenProblems(f, data, run, now);
  if (bad.length) return { problems: bad };
  const s: Scope = { data, run, now };
  const problems: FluidProblem[] = [];
  const reads = f.reads.map(([path, action, input]) => ({ path, action, input: resolveInput(f, action, input, s, `/reads/${ptrEscape(path)}/input`, problems) }));
  return problems.length ? { problems } : { reads };
}

/**
 * What a press does: runs the event's steps in order, each `when` read as the steps before it left the state, and gives
 * the new run, plus `focus` (the id to move focus to) and `anchor` (the id to bring into view) when the view changed. A
 * press never reaches the app. `$back` is the platform's own back, which leaves a peek as a `back` step does. An event
 * the program lacks is a problem, never ignored.
 */
export function pressFluid(f: CompiledFluid, data: Json, run: FluidRun, press: FluidPress, now: number): { run: FluidRun; focus?: string; anchor?: string } | { problems: FluidProblem[] } {
  const bad = givenProblems(f, data, run, now);
  if (bad.length) return { problems: bad };
  if (!isObj(press) || typeof press.on !== "string") return { problems: [{ path: "/on", message: "A press is { on: event, value?, from?, anchor? }." }] };
  for (const key of ["value", "from", "anchor"] as const) if (press[key] !== undefined && typeof press[key] !== "string") return { problems: [{ path: `/${key}`, message: `${key} is text.` }] };
  const steps: CStep[] | undefined = press.on === FLUID_BACK ? [{ op: "back" }] : own(f.events, press.on);
  if (!steps) return { problems: [{ path: "/on", message: `${JSON.stringify(press.on)} is not one of this program's events: ${Object.keys(f.events).join(", ") || "none"}, or ${FLUID_BACK}.` }] };
  const next: FluidRun = structuredClone(run);
  let focus: string | undefined;
  let anchor: string | undefined;
  // A press changes all or nothing: a step that can't do what it says refuses the whole press, with the step's path.
  const refuse = (i: number, message: string) => ({ problems: [{ path: press.on === FLUID_BACK ? "/on" : `/on/${ptrEscape(press.on)}/${i}`, message }] });
  for (const [i, step] of steps.entries()) {
    const s: Scope = { data, run: next, now, value: press.value ?? null };
    if (step.when && !evalCond(f, step.when, s)) continue;
    const top = next.stack.at(-1)!;
    switch (step.op) {
      case "set": {
        const v = evalVal(f, step.to, s);
        const type = f.states[step.name];
        if (type === "text") next.values[step.name] = v === undefined || v === null ? null : asText(v);
        else if (type === "flag") next.values[step.name] = truthy(v);
        else {
          const n = numberOf(v);
          if (n === undefined || !Number.isInteger(n) || n < 0) return refuse(i, `set ${step.name} takes a whole number from 0; got ${JSON.stringify(v ?? null)}.`);
          next.values[step.name] = Math.max(0, Math.min(n, listAt(f, step.name, s).length - 1));
        }
        break;
      }
      case "toggle":
        next.values[step.name] = next.values[step.name] !== true;
        break;
      case "next":
      case "prev": {
        const count = listAt(f, step.name, s).length;
        next.values[step.name] = Math.max(0, Math.min(indexNow(f, step.name, s) + (step.op === "next" ? 1 : -1), count - 1));
        break;
      }
      case "start": {
        const t = next.values[step.name];
        let endsAt: number;
        if (step.seconds) {
          const given = evalVal(f, step.seconds, s);
          const secs = numberOf(given);
          if (secs === undefined || secs <= 0) return refuse(i, `start ${step.name} takes seconds above 0, as a number or as text such as "60"; got ${JSON.stringify(given ?? null)}.`);
          endsAt = now + Math.round(secs * 1000);
        } else if (isObj(t) && typeof t.left === "number") endsAt = now + t.left * 1000;
        else break;
        // A deadline past what a whole number of milliseconds holds exactly would leave the run malformed.
        if (!Number.isSafeInteger(endsAt)) return refuse(i, `start ${step.name} would end later than a run can hold. Fix: fewer seconds.`);
        next.values[step.name] = { endsAt };
        break;
      }
      case "pause": {
        const left = timerLeft(next.values[step.name], now);
        if (left !== null && left > 0) next.values[step.name] = { left };
        break;
      }
      case "stop":
        next.values[step.name] = null;
        break;
      case "peek":
        if (top.view === step.view) break;
        if (next.stack.length >= FLUID_MAX_STACK) return refuse(i, `peek ${step.view} would go ${FLUID_MAX_STACK + 1} views deep; a person goes back before peeking past ${FLUID_MAX_STACK}.`);
        if (press.from !== undefined) top.focus = press.from;
        else delete top.focus;
        if (press.anchor !== undefined) top.anchor = press.anchor;
        else delete top.anchor;
        next.stack.push({ view: step.view });
        focus = step.view;
        anchor = undefined;
        break;
      case "go":
        if (top.view === step.view) break;
        next.stack[next.stack.length - 1] = { view: step.view };
        focus = step.view;
        anchor = undefined;
        break;
      case "back": {
        if (next.stack.length < 2) break;
        next.stack.pop();
        const back = next.stack.at(-1)!;
        focus = back.focus ?? back.view;
        anchor = back.anchor;
        break;
      }
    }
  }
  return { run: next, ...(focus === undefined ? {} : { focus }), ...(anchor === undefined ? {} : { anchor }) };
}

/**
 * A run after a field wrote `value` at `pointer` in the data model `renderFluid` gave. A write under `/@` sets the text
 * or flag state it names; any other write is the app's data, which the renderer keeps, and leaves the run as it was. A
 * write to a state the program lacks, or of the wrong type, is a problem.
 */
export function writeFluid(f: CompiledFluid, run: FluidRun, pointer: string, value: Json): { run: FluidRun } | { problems: FluidProblem[] } {
  const bad = runProblems(f, run).map((p) => ({ ...p, path: `/run${p.path}` }));
  if (bad.length) return { problems: bad };
  if (pointer !== FLUID_STATE_ROOT && !pointer.startsWith(`${FLUID_STATE_ROOT}/`)) return { run };
  const name = ptrUnescape(pointer.slice(FLUID_STATE_ROOT.length + 1));
  const type = own(f.states, name);
  if (type !== "text" && type !== "flag") return { problems: [{ path: "/pointer", message: `${pointer} is no text or flag state of this program, so no field writes there.` }] };
  if (type === "flag" ? typeof value !== "boolean" : value !== null && typeof value !== "string") return { problems: [{ path: "/value", message: `${name} is ${type === "flag" ? "true or false" : "text or null"}.` }] };
  return { run: { ...structuredClone(run), values: { ...structuredClone(run.values), [name]: value } } };
}

/**
 * A run carried to a new lowering of its program, as a live patch gives: each value whose state keeps its name and
 * type stays, a new state starts at its start value, a removed one goes, and the person stays on each view that is
 * still there (the start view when none is).
 */
export function carryRun(f: CompiledFluid, run: unknown): FluidRun {
  const given = isObj(run) && isObj(run.values) ? run.values : {};
  const values: { [name: string]: Json } = {};
  for (const [name, type] of Object.entries(f.states)) {
    const v = own(given, name);
    values[name] = structuredClone((valueFits(type, v) ? v : f.starts[name]) as Json);
  }
  // Each frame keeps its view, and its focus and anchor only where they are text, so the run it gives is well formed.
  const frames = isObj(run) && Array.isArray(run.stack) ? (run.stack as unknown[]) : [];
  const stack = frames
    .filter((fr) => frameFits(f, fr))
    .slice(-FLUID_MAX_STACK)
    .map((fr) => ({ view: fr.view, ...(typeof fr.focus === "string" ? { focus: fr.focus } : {}), ...(typeof fr.anchor === "string" ? { anchor: fr.anchor } : {}) }));
  return { values, stack: stack.length ? stack : [{ view: f.program.start }] };
}

// ---------------------------------------------------------------------------------------------------------------
// Live edits
// ---------------------------------------------------------------------------------------------------------------

/**
 * A program after a patch (`FluidPatch`), or every problem and no change: views, states and events by name, then each
 * of `blocks` by id. A block id the program lacks is a problem, never ignored. Lower the result with compileFluid,
 * then carry the run over with carryRun.
 */
export function patchFluid(program: FluidProgram, patch: unknown): { program: FluidProgram } | { problems: FluidProblem[] } {
  const shape = "A patch is { base?, rev?, start?, state?, views?, on?, reads?, blocks? }: each by name or id, and null removes.";
  if (!isObj(patch)) return { problems: [{ path: "", message: shape }] };
  const deep = tooDeep(patch);
  if (deep) return { problems: [deep] };
  const big = tooBig(patch);
  if (big) return { problems: [big] };
  const problems: FluidProblem[] = [];
  const next = structuredClone(program) as unknown as Obj & { views: Obj; state?: Obj; on?: Obj; reads?: Obj };
  for (const key of Object.keys(patch)) if (!["base", "rev", "start", "state", "views", "on", "blocks", "reads"].includes(key)) problems.push({ path: `/${ptrEscape(key)}`, message: `A patch has no ${key}. ${shape}` });
  if ((program.rev !== undefined || patch.base !== undefined) && patch.base !== program.rev) problems.push({ path: "/base", message: program.rev === undefined ? `This patch is to ${JSON.stringify(patch.base)}, and the program has no revision, so it was written for another one. Fix: patch the program as it is now, without base.` : `This patch is to ${JSON.stringify(patch.base ?? null)}, and the program is at ${JSON.stringify(program.rev)}; patch the program as it is now.` });
  if (patch.rev !== undefined) {
    if (typeof patch.rev !== "string") problems.push({ path: "/rev", message: "rev is text." });
    else next.rev = patch.rev;
  }
  if (patch.start !== undefined) next.start = patch.start as Json;
  for (const part of ["state", "views", "on", "reads"] as const) {
    const edits = patch[part];
    if (edits === undefined) continue;
    if (!isObj(edits)) {
      problems.push({ path: `/${part}`, message: `${part} is an object by name; null removes one.` });
      continue;
    }
    const target = (isObj(next[part]) ? next[part] : {}) as Obj;
    for (const [name, v] of Object.entries(edits)) {
      if (!isSafePointer(`/${name}`)) problems.push({ path: `/${part}/${ptrEscape(name)}`, message: "A name is never __proto__, constructor or prototype." });
      else if (v === null) delete target[name];
      else target[name] = v as Json;
    }
    next[part] = target;
  }
  const blocks = patch.blocks;
  if (blocks !== undefined) {
    if (!isObj(blocks)) problems.push({ path: "/blocks", message: "blocks is an object of { id: block }; null removes one." });
    else
      for (const [id, block] of Object.entries(blocks)) {
        const found = replaceBlock(next.views, id, block as Json);
        if (!found) problems.push({ path: `/blocks/${ptrEscape(id)}`, message: `${JSON.stringify(id)} is no block's id in the program; replace a block it has, or the block that should hold this one.` });
      }
  }
  return problems.length ? { problems } : { program: next as unknown as FluidProgram };
}

/** Replaces, or with null removes, the block with this id in any view; false when no block has it. */
function replaceBlock(views: Obj, id: string, by: Json): boolean {
  const walk = (list: Json[]): boolean => {
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (!isObj(b)) continue;
      if (b.id === id) {
        if (by === null) list.splice(i, 1);
        else list[i] = isObj(by) && by.id === undefined ? { ...by, id } : by;
        return true;
      }
      for (const v of Object.values(b)) if (Array.isArray(v) && walk(v)) return true;
    }
    return false;
  };
  return Object.values(views).some((v) => Array.isArray(v) && walk(v));
}

// ---------------------------------------------------------------------------------------------------------------
// Sending what changed
// ---------------------------------------------------------------------------------------------------------------

/**
 * The composed update (`TreeUpdate`) that turns one render into the next, for a renderer that applies Ouro's updates
 * (`applyTreeUpdate`) and runs no program itself: each node whose own props or children's ids changed is replaced, and
 * each top-level data key that changed is set, or deleted with null. A key whose new value is null, which an update can't
 * set apart from deleting it, or the empty key, whose pointer names the whole data model, sends the whole data model. Trees with different roots, or an id twice, have no
 * update by id: a problem says to send the next tree whole.
 */
export function updateBetween(prevTree: ComposedNode, prevData: Obj, nextTree: ComposedNode, nextData: Obj): { update: TreeUpdate } | { problems: FluidProblem[] } {
  const twice = (t: ComposedNode, at: string): FluidProblem[] => {
    const seen = new Set<string>();
    const found: FluidProblem[] = [];
    const walk = (n: ComposedNode) => {
      if (seen.has(n.id)) found.push({ path: at, message: `${JSON.stringify(n.id)} names more than one node, so no update can name it. Fix: send the tree whole.` });
      seen.add(n.id);
      n.children.forEach(walk);
    };
    walk(t);
    return found;
  };
  const problems = [...twice(prevTree, "/prevTree"), ...twice(nextTree, "/nextTree")];
  if (prevTree.id !== nextTree.id) problems.push({ path: "/nextTree/id", message: `The trees have different roots, ${JSON.stringify(prevTree.id)} and ${JSON.stringify(nextTree.id)}, so no update turns one into the other. Fix: send the next tree whole.` });
  if (problems.length) return { problems };
  const nodes: ComposedNode[] = [];
  const kids = (n: ComposedNode) => n.children.map((c) => [c.id, c.component] as Json);
  const visit = (a: ComposedNode, b: ComposedNode) => {
    if (a.component !== b.component || !sameJson(a.props, b.props) || !sameJson(kids(a), kids(b))) return void nodes.push(structuredClone(b));
    a.children.forEach((c, i) => visit(c, b.children[i]!));
  };
  visit(prevTree, nextTree);
  const keys = [...new Set([...Object.keys(prevData), ...Object.keys(nextData)])].filter((k) => !sameJson(prevData[k], nextData[k]));
  // An update writes null as deleting, and the pointer of an empty key, "/", as the whole data model: either sends it whole.
  const whole = keys.some((k) => k === "" || (Object.hasOwn(nextData, k) && nextData[k] === null));
  const data = whole ? [{ path: "/", value: structuredClone(nextData) as Json }] : keys.map((k) => ({ path: `/${ptrEscape(k)}`, value: Object.hasOwn(nextData, k) ? structuredClone(nextData[k]!) : null }));
  return { update: { ...(nodes.length ? { nodes } : {}), ...(data.length ? { data } : {}) } };
}

export const SCREEN_VERSION = 0;

// Ouro's screen parts: what an app's own code may put on its own screen, and what each part tells the app a person did.
// SCREEN_VERSION above is 0 while this is a preview: it can change without notice until an app has shipped with it on
// iPhone, Android and the web. Decision: docs/decisions/2026-12-29-screen-components.md.
//
// Every name here has a dot: `Screen.` for Ouro's, `App.` for an app's own. No agent's catalog may hold one
// (`agentCatalogProblems` in composed.mts), so an agent's card can never draw a part of the app around it.
//
// It imports only composed.mts. Apps vendor it from a release as `ouro-screen.mts`, beside `ouro-composed.mts`.

// ---------------------------------------------------------------------------------------------------------------
// The parts
// ---------------------------------------------------------------------------------------------------------------

/** One field an event sends with it. */
export interface ScreenEventField {
  description: string;
  type: "string" | "strings" | "boolean" | "number";
  /** Its text names something on the screen now: "children" for the ids of the part's own children, or one of the part's `strings` props. */
  names?: string;
  /** With `names`, for `strings`: every one of them exactly once, as a new order is. */
  all?: boolean;
}

export interface ScreenEvent {
  description: string;
  /** Every field it sends, all of them each time. Left out, it sends none. */
  value?: Readonly<Record<string, ScreenEventField>>;
}

export interface ScreenPart extends ComponentSpec {
  /** What a person can do to it, by name. Left out, it only shows things. */
  events?: Readonly<Record<string, ScreenEvent>>;
  /** The `string` prop a screen reader speaks for it, unless the node has an `@label`. A part with events, or that covers, has one. */
  namedBy?: string;
  /** While it is in the tree, everything outside it is behind it, as behind a sheet. The last one in the tree is on top. */
  covers?: boolean;
  /** It shows over the whole window, above whatever covers it, so what a person does to it counts there too. */
  floats?: boolean;
  /** What a person does to it, or to anything in it, counts only while it is just as they saw it, as for a confirm question. A node's own `exact` prop asks for the same. */
  exact?: boolean;
  /** Its `string` and `strings` props that say which of its children go in a place of their own, by id. The rest are its content. */
  slots?: readonly string[];
  /** Which of its slots only show things. Nothing a person can use goes in one. */
  showsOnly?: readonly string[];
  /** Which of its slots hold only a `Screen.Button` each, for a place that can draw nothing else, such as the platform's own menu. */
  buttonsOnly?: readonly string[];
  /** Exactly one of its children is its content; every other is in one of its slots. */
  oneContent?: boolean;
  /** The one part its content is made of, by name, or any of several, for a place that can draw nothing else. */
  contentOnly?: string | readonly string[];
  /** Its `string` props that hold a colour of the app's own, as `#` and six hex digits. `fillColors` says what to draw on it. */
  colors?: readonly string[];
  /** Its other `string` props that a screen reader speaks, such as the name of a button the part draws itself. */
  alsoSpoken?: readonly string[];
}

/** Ouro's own screen parts. One joins when web, Apple and Android all draw it; until then it is a preview. */
export const SCREEN_COMPONENTS: Readonly<Record<string, ScreenPart>> = Object.freeze({
  "Screen.Button": {
    description: "A control a person presses to do one thing, such as Add to list or Send.",
    namedBy: "label",
    props: {
      label: { description: "The words on it, which are also its spoken name.", required: true, type: { kind: "string" } },
      description: { description: "What a press does, when the label doesn't say, such as Send both friends a message right away. It is read after the name and never drawn, so a person who only sees the button doesn't get it: what everybody must know goes in words on the screen. Android reads it after \"Double-tap to\", so words that follow that read well everywhere.", type: { kind: "string" } },
      tone: { description: "The colour role, from the theme.", type: { kind: "enum", values: ["primary", "secondary", "destructive", "success", "warning"], default: "primary" } },
      variant: { description: "Visual weight: solid fills with the tone, soft tints, outline draws the edge, plain draws text only.", type: { kind: "enum", values: ["solid", "soft", "outline", "plain"], default: "solid" } },
      size: { description: "Height. Every size keeps a 44-point target on touch.", type: { kind: "enum", values: ["sm", "md", "lg"], default: "md" } },
      disabled: { description: "Can't be pressed, and says so to assistive technology.", type: { kind: "boolean", default: false } },
      busy: { description: "What it started is still running: it keeps its width and can't be pressed again.", type: { kind: "boolean", default: false } },
      exact: { description: "A press counts only if the button hasn't changed since the person pressed it, such as Delete 3 photos.", type: { kind: "boolean", default: false } },
    },
    events: { press: { description: "A person pressed it." } },
  },
  "Screen.TextField": {
    description: "A labelled field for a line of text a person types, such as an email address. The kit shows what they type at once and numbers each edit, so typing never waits for a tree and nothing typed is lost.",
    namedBy: "label",
    props: {
      label: { description: "What the field is for, shown above it and its spoken name. A placeholder is never the name.", required: true, type: { kind: "string" } },
      text: { description: "The text in the field. A field that has just appeared takes it. After that, it takes it only when edit is the number of the person's latest edit, and never while a word is half composed, so an answer to older typing never overwrites newer.", type: { kind: "string" } },
      edit: { description: "The number of the edit that text answers, as text, such as 4: the one its last change sent. A field that has just appeared counts on from it, so its next edit is 5. Left out, it is 0, before anything was typed.", type: { kind: "string" } },
      placeholder: { description: "An example of what to type, shown while the field is empty.", type: { kind: "string" } },
      description: { description: "Supporting words under the label, read after the name.", type: { kind: "string" } },
      error: { description: "What is wrong. The field is invalid while it has one, and its edge turns destructive.", type: { kind: "string" } },
      type: { description: "What kind of text it holds; each sets the keyboard and autofill. It never refuses what a person types, so an email field can take a phone number: only error marks it wrong. password adds a show button.", type: { kind: "enum", values: ["text", "email", "password", "tel", "url", "search"], default: "text" } },
      variant: { description: "outline draws the box; plain draws none, for a field in a frame the app draws.", type: { kind: "enum", values: ["outline", "plain"], default: "outline" } },
      size: { description: "md is 44 points tall; lg is 56 with larger text, for a page's main search.", type: { kind: "enum", values: ["md", "lg"], default: "md" } },
      required: { description: "The field must be filled; the label gets a marker and the name says required.", type: { kind: "boolean", default: false } },
      hideLabel: { description: "Hides the label's words; the field keeps it as its name.", type: { kind: "boolean", default: false } },
      clearable: { description: "Adds a Clear button while there is text.", type: { kind: "boolean", default: false } },
      disabled: { description: "The field and its buttons can't be used.", type: { kind: "boolean", default: false } },
    },
    events: {
      change: {
        description: "What the field says now. It is sent after a pause in the typing, when the field leaves the screen, and before the kit tells the app anything else: another event, the system's back, a link, or going to the back. Before those it is sent whenever the newest tree's edit isn't the latest one, even if it was sent before, because an app that started again has lost it. A half-composed word is finished first.",
        value: {
          text: { description: "All of the text in the field.", type: "string" },
          edit: { description: "The number of the person's latest edit, which goes up with each one.", type: "number" },
        },
      },
      submit: { description: "Return or Enter in the field. It sends no words, because a change goes first." },
    },
  },
  "Screen.OtpField": {
    description: "A labelled field for the six-digit code in a text message or an email. Where the platform can offer the code as it arrives, it does. Edits are numbered as Screen.TextField's are.",
    namedBy: "label",
    props: {
      label: { description: "What the code is, such as Six-digit code. It is the field's spoken name.", required: true, type: { kind: "string" } },
      text: { description: "The digits in the field. It takes them when Screen.TextField would take its text, so an app clears a wrong code by sending empty text with the edit that code had.", type: { kind: "string" } },
      edit: { description: "The number of the edit that text answers, as text, as in Screen.TextField.", type: { kind: "string" } },
      description: { description: "Supporting words under the label, read after the name.", type: { kind: "string" } },
      error: { description: "What is wrong, such as That code has expired. The field is invalid while it has one.", type: { kind: "string" } },
      required: { description: "The code must be filled; the label gets a marker and the name says required.", type: { kind: "boolean", default: false } },
      hideLabel: { description: "Hides the label's words; the field keeps it as its name.", type: { kind: "boolean", default: false } },
      disabled: { description: "The code can't be changed.", type: { kind: "boolean", default: false } },
    },
    events: {
      change: {
        description: "What the field says now. It is sent as Screen.TextField's is, and at once when the last digit is in, so an app can check a full code without a button. One sent again has the same edit: check it once.",
        value: {
          text: { description: "The digits in the field, as 0 to 9.", type: "string" },
          edit: { description: "The number of the person's latest edit, which goes up with each one.", type: "number" },
        },
      },
    },
  },
  "Screen.Item": {
    description: "A row in a list: a title, a line under it, and what goes before, after and under the words.",
    namedBy: "title",
    slots: ["media", "actions"],
    showsOnly: ["media"],
    colors: ["fill"],
    props: {
      title: { description: "What the row is, such as a recipe's name.", required: true, type: { kind: "string" } },
      description: { description: "A short line under the title.", type: { kind: "string" } },
      variant: { description: "plain has no frame, for rows in a group; outline is a bordered box for a row on its own.", type: { kind: "enum", values: ["plain", "outline"], default: "plain" } },
      size: { description: "Space above and below the words.", type: { kind: "enum", values: ["md", "sm"], default: "md" } },
      mediaSize: { description: "icon is a muted tile for a symbol or one emoji, hidden from assistive technology; sm, md and lg are pictures.", type: { kind: "enum", values: ["icon", "sm", "md", "lg"], default: "sm" } },
      fill: { description: "A colour of the app's own behind the row, such as #4eac63, the same in light and dark. The kit draws the words black or white, whichever reads better on it.", type: { kind: "string" } },
      pressable: { description: "Pressing the row opens something. Left out, it only shows things, and its actions can still be pressed.", type: { kind: "boolean", default: false } },
      media: { description: "The id of the child that goes before the words. It only shows something.", type: { kind: "string" } },
      actions: { description: "The ids of the children that go after the words, in order.", type: { kind: "strings" } },
      children: { description: "Its media, its actions and its content. The content goes under the words, in this order; where the others are in the list changes nothing.", type: { kind: "children" } },
    },
    events: { press: { description: "A person pressed the row, not a control in it." } },
  },
  "Screen.ItemGroup": {
    description: "A list of rows, with a label over it, lines between them and what to show while there are none.",
    namedBy: "label",
    alsoSpoken: ["loadingLabel"],
    props: {
      label: { description: "The words over the list, which are also its spoken name. A list that shows none has an @label.", type: { kind: "string" } },
      variant: { description: "divided draws a line between rows; plain draws none; outline puts the whole list in one bordered box.", type: { kind: "enum", values: ["divided", "plain", "outline"], default: "divided" } },
      ordered: { description: "The order matters, so assistive technology says each row's place.", type: { kind: "boolean", default: false } },
      empty: { description: "What to show in place of the list and its label when it has no rows, such as No recipes yet. Left out, a list with no rows shows only its label.", type: { kind: "string" } },
      loading: { description: "The first rows are on their way: with none yet, the outlines of a few show in their place, and never the empty words. Once there are rows, it changes nothing.", type: { kind: "boolean", default: false } },
      loadingLabel: { description: "What assistive technology says for the outlines, when Loading isn't right.", type: { kind: "string" } },
      children: { description: "Its rows, in order. Each child is one row: a Screen.Item, or a part that holds one.", type: { kind: "children" } },
    },
  },
  "Screen.Empty": {
    description: "What a page or a list shows when it has nothing in it: what is empty, what to do about it, and the button that does it.",
    namedBy: "title",
    slots: ["media"],
    showsOnly: ["media"],
    contentOnly: "Screen.Button",
    props: {
      title: { description: "What is empty, as a short heading, such as No recipes yet.", required: true, type: { kind: "string" } },
      description: { description: "What the person can do about it, in a sentence.", type: { kind: "string" } },
      variant: { description: "plain sits open on the page; outline draws a dashed edge around it, for a place that something will fill.", type: { kind: "enum", values: ["plain", "outline"], default: "plain" } },
      align: { description: "center is for a page or a panel; start lines it up with the text around it.", type: { kind: "enum", values: ["center", "start"], default: "center" } },
      media: { description: "The id of the child that goes over the title, such as the app's own art. Assistive technology skips it.", type: { kind: "string" } },
      children: { description: "Its media, and the button that does something about it, usually one.", type: { kind: "children" } },
    },
  },
  "Screen.ConfirmDialog": {
    description: "A question over the screen before something happens, with Cancel and one button that does it. It takes no space where it is in the tree, nor a gap or a line, and stays until a tree leaves it out.",
    namedBy: "title",
    covers: true,
    exact: true,
    alsoSpoken: ["confirmLabel", "cancelLabel"],
    props: {
      title: { description: "The question, such as Delete recipe?", required: true, type: { kind: "string" } },
      description: { description: "A line under it. It is read out when the question opens and again when it changes, so it is also where to say that the action failed.", type: { kind: "string" } },
      confirmLabel: { description: "What the button does, such as Delete, and never OK.", required: true, type: { kind: "string" } },
      cancelLabel: { description: "The other button's words, when Cancel isn't right.", type: { kind: "string" } },
      tone: { description: "The colour role of the button that does it; destructive for what can't be undone.", type: { kind: "enum", values: ["primary", "destructive"], default: "primary" } },
      busy: { description: "What it started is still running: it keeps its width and can't be pressed again. Cancel still works.", type: { kind: "boolean", default: false } },
    },
    events: {
      confirm: { description: "A person said yes. Leave the question out of the next tree, or set busy until it is done." },
      close: { description: "A person said no, with Cancel, Escape or the system's back. It counts even when the question has changed since they saw it." },
    },
  },
  "Screen.Sheet": {
    description: "A panel over the screen for a short task or a choice, such as choosing a cookbook, which a person can drag away. It takes no space where it is in the tree, nor a gap or a line. Leave it out of the tree to close it.",
    namedBy: "title",
    covers: true,
    slots: ["footer"],
    alsoSpoken: ["closeLabel"],
    props: {
      title: { description: "Names the panel for assistive technology and shows at its top.", required: true, type: { kind: "string" } },
      hideTitle: { description: "Hides the title visually; it still names the panel.", type: { kind: "boolean", default: false } },
      description: { description: "A short line under the title, read out when the panel opens.", type: { kind: "string" } },
      closeLabel: { description: "The close button's spoken name, when Close isn't right.", type: { kind: "string" } },
      height: { description: "How much of the window's height it opens to. content fits what it holds, up to the full height; partial opens to about 70% and a drag up takes it to the full height; full opens there. A change to it does nothing while the sheet is open, though a content sheet still grows and shrinks with what it holds.", type: { kind: "enum", values: ["content", "partial", "full"], default: "content" } },
      footer: { description: "The ids of the children in its actions row, in order, the primary one last.", type: { kind: "strings" } },
      children: { description: "Its actions row and its content. The content goes from the top down, laid out as in a vertical Stack, and scrolls when it is taller than the sheet. The title, the close button and the actions row stay in place, except at the accessibility text sizes, where they may scroll too.", type: { kind: "children" } },
    },
    events: {
      close: { description: "A person closed it: dragged it away, or used the close button, Escape, the system's back or a press outside. It has gone from the window, so leave it out of the next tree. It stays closed until this is answered or refused, whatever trees arrive. After that, a tree that still holds it brings it back." },
    },
  },
  "Screen.EmojiPicker": {
    description: "Every emoji the platform has, over the screen, for choosing one. Each platform shows its own picker. It takes no space where it is in the tree, nor a gap or a line. Leave it out of the tree to close it.",
    namedBy: "label",
    covers: true,
    alsoSpoken: ["closeLabel"],
    props: {
      label: { description: "What the emoji is for, such as Add a reaction. It names the picker and is only spoken, so it needs no @label.", required: true, type: { kind: "string" } },
      closeLabel: { description: "The close button's spoken name, when Close isn't right.", type: { kind: "string" } },
      pictures: { description: "A genmoji or a sticker counts too, on a device that has them. Turn it on only when the app can show one to everybody who will see it, whatever they are on.", type: { kind: "boolean", default: false } },
    },
    events: {
      pick: { description: "A person chose an emoji. The picker has gone, so leave it out of the next tree.", value: { emoji: { description: "The one emoji they chose, as text, in the skin tone they chose it in.", type: "string" } } },
      pickPicture: { description: "A person chose a genmoji or a sticker, which only happens with pictures on. The picker has gone, so leave it out of the next tree.", value: { picture: { description: "What they chose, as a data:image/png;base64, address: 192 by 192 pixels in sRGB, 8 bits a channel, with a clear background, the picture in the middle and scaled to fit.", type: "string" }, description: { description: "What the device says it shows, such as A cat in a hat, or no text when it doesn't say.", type: "string" } } },
      close: { description: "It went with nothing chosen, however that happened. Leave it out of the next tree." },
    },
  },
  "Screen.DrawingPad": {
    description: "Paper to draw on with a finger, a pen or a mouse, with pens in a few colours, undo and done. Give it a Sheet at its full height, as its only child. The kit keeps the lines under its id, so use a new id for blank paper. Not everyone can draw, so offer another way to the same end, such as an emoji.",
    namedBy: "label",
    colors: ["paper"],
    alsoSpoken: ["undoLabel", "doneLabel"],
    props: {
      label: { description: "What the drawing is for, such as Draw a reaction. It names the pad and is only spoken, so it needs no @label.", required: true, type: { kind: "string" } },
      paper: { description: "A colour of the app's own for the paper, such as #f4e6d0, the same in light and dark. It isn't in the picture. Left out, it is a light grey.", type: { kind: "string" } },
      undoLabel: { description: "The words on the undo button, when Undo isn't right.", type: { kind: "string" } },
      doneLabel: { description: "The words on the button that finishes, when Done isn't right, such as Send.", type: { kind: "string" } },
      busy: { description: "What was drawn is on its way: it stays on the paper and can't be changed or sent again.", type: { kind: "boolean", default: false } },
    },
    events: {
      done: { description: "A person finished their drawing. Set busy while it is on its way, then leave the pad out of the next tree.", value: { picture: { description: "What they drew, as a data:image/png;base64, address: 192 by 192 pixels in sRGB, 8 bits a channel, with a clear background, the drawing in the middle and scaled to fit.", type: "string" } } },
    },
  },
  "Screen.Toast": {
    description: "A short message over the app that says what just happened, is read out once and goes by itself, with one button at most, such as Undo. It goes in the page itself and takes no space there. In a later tree it does nothing unless it has changed, and then it shows again. Leaving it out takes it away, so when a tab's page is left out, move a live one to the page that is showing.",
    namedBy: "message",
    floats: true,
    exact: true,
    alsoSpoken: ["actionLabel", "closeLabel"],
    props: {
      message: { description: "What happened, in a few words, such as Recipe saved.", required: true, type: { kind: "string" } },
      description: { description: "A second line under the message.", type: { kind: "string" } },
      tone: { description: "The colour role of its icon; secondary has none. A destructive one interrupts a screen reader.", type: { kind: "enum", values: ["primary", "secondary", "destructive", "success", "warning"], default: "secondary" } },
      actionLabel: { description: "The words on its one button, a short verb, such as Undo. With one, it stays until a person dismisses it.", type: { kind: "string" } },
      closeLabel: { description: "The spoken name of the button that dismisses it, when Dismiss isn't right.", type: { kind: "string" } },
    },
    events: {
      action: { description: "A person pressed its button. It has gone, so leave it out of the next tree." },
      close: { description: "It went: a person dismissed it, or its time ran out. Leave it out of the next tree." },
    },
  },
  "Screen.SwipeActions": {
    description: "A row with actions that a swipe shows. The same ones are always in a menu too, so a swipe is never the only way.",
    namedBy: "label",
    slots: ["leading", "trailing"],
    buttonsOnly: ["leading", "trailing"],
    oneContent: true,
    alsoSpoken: ["actionsLabel"],
    props: {
      label: { description: "What the row is, such as a message's subject. It names the row and the button that opens the menu, and is only spoken, so it needs no @label.", required: true, type: { kind: "string" } },
      actionsLabel: { description: "The name of the button that opens the menu, when Actions for and the label isn't right.", type: { kind: "string" } },
      leading: { description: "The ids of the buttons a swipe toward the end shows, in order. A long swipe presses the first, or does nothing while that one is disabled or busy.", type: { kind: "strings" } },
      trailing: { description: "The ids of the buttons a swipe toward the start shows, in order. A long swipe presses the first, or does nothing while that one is disabled or busy.", type: { kind: "strings" } },
      children: { description: "One row, usually a Screen.Item, and the buttons. The menu lists the leading ones first. Of a button, the swipe and the menu use everything but variant and size, and one with no tone is primary, as anywhere. With no buttons there is no menu and nothing to swipe.", type: { kind: "children" } },
    },
  },
  "Screen.Picture": {
    description: "A small picture from the app's own files, such as a sticker or a drawing somebody sent, with an emoji in its place until it is there. It fits the place that holds it, such as a row's media, and anywhere else it is as big as an emoji in the text. For a picture at a web address, use Image.",
    namedBy: "label",
    colors: ["paper"],
    props: {
      label: { description: "What it shows, in words, such as A drawing from Sam. It is only spoken, so it needs no @label.", required: true, type: { kind: "string" } },
      file: { description: "The path the app saved the picture under with its file-write job. It is a small PNG, JPEG or WebP, 1024 pixels a side at most. A new picture needs a new path, because a kit keeps the one it has read.", required: true, type: { kind: "string" } },
      emoji: { description: "The one emoji that shows until the file is there, and whenever the picture can't be shown.", required: true, type: { kind: "string" } },
      paper: { description: "A colour of the app's own behind the picture, such as #f4e6d0, the same in light and dark. Give it to a drawing, whose ink could be the same colour as what is behind. Left out, there is none.", type: { kind: "string" } },
    },
  },
  "Screen.Reaction": {
    description: "One reaction in a Screen.ReactionRing: an emoji or a small picture a person presses to send it, or presses again to take it back.",
    namedBy: "label",
    colors: ["paper"],
    props: {
      label: { description: "What it is, in words, such as Raised hands. It is only spoken, so it needs no @label.", required: true, type: { kind: "string" } },
      emoji: { description: "The one emoji on it. With a picture, it shows until the picture is there, and whenever it can't be shown.", required: true, type: { kind: "string" } },
      picture: { description: "A picture to show instead of the emoji, by the path it was saved under, as in Screen.Picture's file.", type: { kind: "string" } },
      paper: { description: "A colour of the app's own behind the picture, as Screen.Picture's paper is.", type: { kind: "string" } },
      mine: { description: "The person has reacted this way, so a press takes it back.", type: { kind: "boolean", default: false } },
      disabled: { description: "Can't be pressed, and says so to assistive technology.", type: { kind: "boolean", default: false } },
    },
    events: { press: { description: "A person pressed it. The ring shuts by itself." } },
  },
  "Screen.ReactionRing": {
    description: "A round button that opens a ring of reactions over the page. It opens and shuts by itself, and the app hears only what a person chose.",
    namedBy: "label",
    slots: ["centre"],
    showsOnly: ["centre"],
    contentOnly: "Screen.Reaction",
    alsoSpoken: ["closeLabel"],
    props: {
      label: { description: "What the button does, such as React. It names the button and the open ring, and is only spoken, so it needs no @label.", required: true, type: { kind: "string" } },
      closeLabel: { description: "The close button's name, when Close isn't right.", type: { kind: "string" } },
      open: { description: "Whether it is open when it first shows. After that a person opens and shuts it, and a new tree doesn't.", type: { kind: "boolean", default: false } },
      disabled: { description: "Can't be opened, and says so to assistive technology. An open ring shuts. A reaction pressed just before still counts, unless it is disabled too.", type: { kind: "boolean", default: false } },
      centre: { description: "The id of the child in the middle of the open ring, such as the app's own art. Assistive technology skips it.", type: { kind: "string" } },
      children: { description: "The reactions, clockwise from the top, and what is in the middle.", type: { kind: "children" } },
    },
  },
  "Screen.ReactedBy": {
    description: "Who reacted one way to something: the emoji or a small picture, with their names beside it. It is only shown and can't be pressed; Screen.ReactionRing is for reacting. Put several in a horizontal Stack, which wraps.",
    namedBy: "label",
    colors: ["paper"],
    props: {
      label: { description: "What it says, in words, with the names in the order they show, such as Raised hands from Sam and Priya. It is only spoken, so it needs no @label.", required: true, type: { kind: "string" } },
      emoji: { description: "The one emoji they reacted with. With a picture, it shows until the picture is there, and whenever it can't be shown.", required: true, type: { kind: "string" } },
      names: { description: "Who reacted, as it shows, such as Sam, Priya.", required: true, type: { kind: "string" } },
      picture: { description: "A picture to show instead of the emoji, by the path it was saved under, as in Screen.Picture's file.", type: { kind: "string" } },
      paper: { description: "A colour of the app's own behind the picture, as Screen.Picture's paper is.", type: { kind: "string" } },
      mine: { description: "The person is one of them, so it stands out. Say so in the label and the names too.", type: { kind: "boolean", default: false } },
    },
  },
  "Screen.Page": {
    description: "A whole screen: a bar with its title, under it what it holds, which scrolls and can be refreshed, and a footer that stays at the bottom. It is the root of its tree, a tab's page, or one of a Screen.TwoPages.",
    namedBy: "title",
    slots: ["footer"],
    colors: ["fill"],
    alsoSpoken: ["refreshLabel", "refreshingLabel", "moreLabel", "loadingMoreLabel"],
    props: {
      title: { description: "The page's name, in the bar.", required: true, type: { kind: "string" } },
      hideTitle: { description: "The page has no bar, such as a step of an app's first run; the title still names it for assistive technology. What it holds may have one level 1 Heading. A page that is refreshable, or has a fill, has its bar.", type: { kind: "boolean", default: false } },
      fill: { description: "A colour of the app's own for the bar, such as #6b3f1d, the same in light and dark. The kit draws what is on it black or white, whichever reads better.", type: { kind: "string" } },
      layout: { description: "inset puts margins around the children and a gap between them; edge has neither, for rows that run from side to side.", type: { kind: "enum", values: ["inset", "edge"], default: "inset" } },
      refreshable: { description: "A person can ask for what's new, by pulling the page down or with the platform's other ways.", type: { kind: "boolean", default: false } },
      refreshing: { description: "What's new is on its way, whoever asked. The page can still be used, and can't be refreshed again.", type: { kind: "boolean", default: false } },
      refreshLabel: { description: "The name of the button or action that refreshes, when Refresh isn't right.", type: { kind: "string" } },
      refreshingLabel: { description: "What assistive technology says while it refreshes, when Refreshing isn't right.", type: { kind: "string" } },
      more: { description: "Whether there is more to add after what it holds. near asks when a person comes near the end, press waits for them to press the button there, as after one that failed, and loading says it is on its way.", type: { kind: "enum", values: ["none", "near", "press", "loading"], default: "none" } },
      moreLabel: { description: "The words on the button at the end, when Show more isn't right.", type: { kind: "string" } },
      loadingMoreLabel: { description: "What assistive technology says while more is on its way, when Loading more isn't right.", type: { kind: "string" } },
      show: { description: "The id of something in it to bring into view and point out, such as what a notification was about. Leave it out again after shown.", type: { kind: "string" } },
      fadesIn: { description: "It fades in over the page before when it becomes the root in place of one with another id, such as an app's tabs after its first run. Left out, the change is as the platform does it. Only for the root.", type: { kind: "boolean", default: false } },
      footer: { description: "The ids of the children that stay at the bottom while the rest scrolls, from the top down, such as the page's main button and a short line. Each is a Screen.Button or a Text. They sit at the bottom when everything fits too, so nothing above moves them. When they would leave too little room for the rest, as very large text or the keyboard can, they come after it and scroll with it.", type: { kind: "strings" } },
      children: { description: "Its footer, and what it holds, from the top down, laid out as in a vertical Stack. A Heading in it is level 2 or 3, because the title is level 1, unless hideTitle is on.", type: { kind: "children" } },
    },
    events: {
      refresh: { description: "A person asked for what's new." },
      more: { description: "A person came near the end, or pressed the button there. Add what comes next, or say with more that there is none." },
      shown: { description: "The kit is done with what show names: it is in view and marked, or the person scrolled elsewhere first.", value: { part: { description: "The id it was given in show.", type: "string" } } },
    },
  },
  "Screen.TabView": {
    description: "An app's main pages, one at a time, with the platform's own tabs to go between them. It is the root of its tree.",
    namedBy: "label",
    contentOnly: "Screen.Tab",
    alsoSpoken: ["loadingLabel"],
    props: {
      label: { description: "What the tabs are for, such as Main. It is only spoken, so it needs no @label.", required: true, type: { kind: "string" } },
      current: { description: "The id of the tab that is showing.", required: true, type: { kind: "string" } },
      loadingLabel: { description: "What assistive technology says while an empty page waits for the app, when Loading isn't right.", type: { kind: "string" } },
      fadesIn: { description: "It fades in over the page before when it becomes the root in place of one with another id, such as an app's tabs after its first run. Left out, the change is as the platform does it. Only for the root.", type: { kind: "boolean", default: false } },
      children: { description: "Its two to five tabs, in order.", type: { kind: "children" } },
    },
    events: { select: { description: "A person chose another tab. The kit has shown it already.", value: { tab: { description: "The id of the tab they chose.", type: "string", names: "children" } } } },
  },
  "Screen.Tab": {
    description: "One of an app's main pages in a Screen.TabView: a symbol over a short word, and the page it shows.",
    namedBy: "label",
    contentOnly: ["Screen.Page", "Screen.TwoPages"],
    props: {
      label: { description: "The word under the symbol, which is also its spoken name. One short word, such as Feed.", required: true, type: { kind: "string" } },
      icon: { description: "What the symbol means. Each platform draws its own for it.", type: { kind: "enum", values: ["home", "search", "chat", "people", "person", "settings", "list", "calendar", "heart", "bell", "target", "add", "book", "photo", "map", "cart"], default: "list" } },
      children: { description: "Its page, or a Screen.TwoPages. Only the current tab needs one: leave it out of the others to send less.", type: { kind: "children" } },
    },
  },
  "Screen.TwoPages": {
    description: "Two pages, side by side or above and below a fold where there is room for both, and the main one alone where there isn't. The device decides, and the app isn't told. It is the root of its tree, or what a tab shows.",
    contentOnly: "Screen.Page",
    props: {
      main: { description: "The id of the page that shows when there is room for one. A screen reader and the keyboard reach it first.", required: true, type: { kind: "string" } },
      top: { description: "The id of the page that goes above a fold, when it isn't the first. Name the page a person is writing on, so the keyboard covers the other one.", type: { kind: "string" } },
      fadesIn: { description: "It fades in over the page before when it becomes the root in place of one with another id, such as an app's tabs after its first run. Left out, the change is as the platform does it. Only for the root.", type: { kind: "boolean", default: false } },
      children: { description: "Its two pages. The first is at the start of a wide window, and on top when top is left out.", type: { kind: "children" } },
    },
  },
});

/** Why an app's own screen parts can't join its screens, or an empty list when they can. */
export function screenPartProblems(parts: unknown): string[] {
  if (!isObj(parts)) return ["parts is an object of { name: spec }."];
  const problems: string[] = [];
  for (const [name, spec] of Object.entries(parts)) {
    const at = `component ${name}`;
    if (!/^App\.[A-Z][A-Za-z0-9]*$/.test(name)) problems.push(`${at}: a screen part of your own is named App. and then a capital letter, letters and digits, such as App.Wheel.`);
    // The same rules an app's own card components follow, for everything but the name.
    problems.push(...localComponentProblems({ AppPart: spec }).map((p) => p.replace("component AppPart", at)));
    if (!isObj(spec) || !isObj(spec.props)) continue;
    // A misspelt `covers` or `exact` would switch a safeguard off without a word.
    const unknown = (o: Record<string, unknown>, known: string[], where: string): void => {
      for (const k of Object.keys(o)) if (!known.includes(k)) problems.push(`${where} has no ${k}; it holds ${known.join(", ")}.`);
    };
    unknown(spec, ["description", "props", "events", "namedBy", "covers", "exact", "slots", "showsOnly", "buttonsOnly", "oneContent", "contentOnly", "colors", "alsoSpoken"], at);
    for (const key of ["disabled", "exact"]) {
      const prop = own(spec.props, key);
      const type = isObj(prop) && isObj(prop.type) ? prop.type : undefined;
      if (prop !== undefined && !(type?.kind === "boolean" && type.default === false)) problems.push(`${at}: prop ${key} is a boolean that is false when left out, because an event's check reads it.`);
    }
    const props = spec.props;
    const kindOf = (key: unknown): unknown => {
      const prop = typeof key === "string" ? own(props, key) : undefined;
      return isObj(prop) && isObj(prop.type) ? prop.type.kind : undefined;
    };
    for (const flag of ["covers", "exact", "oneContent"]) if (spec[flag] !== undefined && typeof spec[flag] !== "boolean") problems.push(`${at}: ${flag} is true or false.`);
    if (spec.namedBy !== undefined && kindOf(spec.namedBy) !== "string") problems.push(`${at}: namedBy is one of its string props.`);
    if (spec.namedBy === undefined && spec.covers === true) problems.push(`${at}: it covers the screen, so namedBy says which prop a screen reader speaks.`);
    if (spec.slots !== undefined && !(Array.isArray(spec.slots) && spec.slots.every((s) => ["string", "strings"].includes(kindOf(s) as string)) && new Set(spec.slots).size === spec.slots.length && kindOf("children") === "children")) problems.push(`${at}: slots lists its string and strings props that name its children, each once, and it has a children prop.`);
    if (Array.isArray(spec.slots) && spec.namedBy !== undefined && spec.slots.includes(spec.namedBy)) problems.push(`${at}: ${spec.namedBy} can't be both a slot and namedBy, or a screen reader would speak a child's id.`);
    for (const kind of ["showsOnly", "buttonsOnly"]) {
      const some = spec[kind];
      if (some !== undefined && !(Array.isArray(some) && Array.isArray(spec.slots) && some.every((s) => (spec.slots as unknown[]).includes(s)))) problems.push(`${at}: ${kind} lists some of its slots.`);
    }
    if (Array.isArray(spec.showsOnly) && Array.isArray(spec.buttonsOnly) && spec.showsOnly.some((s) => (spec.buttonsOnly as unknown[]).includes(s))) problems.push(`${at}: a slot is in showsOnly or buttonsOnly, not both.`);
    if (spec.oneContent === true && !Array.isArray(spec.slots)) problems.push(`${at}: oneContent is for a part with slots.`);
    if (spec.contentOnly !== undefined) {
      const only = spec.contentOnly;
      const names: unknown[] = Array.isArray(only) ? only : [only];
      const known = names.length > 0 && names.every((name) => typeof name === "string" && (own(SCREEN_COMPONENTS, name) ?? own(parts, name)) !== undefined);
      if (!known || kindOf("children") !== "children") problems.push(`${at}: contentOnly is the name of a screen part, or a list of them, core's or the app's own, such as Screen.Button, and it has a children prop.`);
    }
    if (spec.colors !== undefined && !(Array.isArray(spec.colors) && spec.colors.every((s) => kindOf(s) === "string" && s !== spec.namedBy && !(Array.isArray(spec.slots) && spec.slots.includes(s))))) problems.push(`${at}: colors lists string props that are neither namedBy nor a slot.`);
    if (spec.alsoSpoken !== undefined && !(Array.isArray(spec.alsoSpoken) && spec.alsoSpoken.every((s) => kindOf(s) === "string" && s !== spec.namedBy && !(Array.isArray(spec.slots) && spec.slots.includes(s))))) problems.push(`${at}: alsoSpoken lists string props that are neither namedBy nor a slot.`);
    if (spec.events === undefined) continue;
    if (!isObj(spec.events)) {
      problems.push(`${at}: events is an object of { name: { description, value? } }.`);
      continue;
    }
    if (spec.namedBy === undefined && spec.covers !== true && Object.keys(spec.events).length) problems.push(`${at}: a person can use it, so namedBy says which prop a screen reader speaks.`);
    for (const [event, e] of Object.entries(spec.events)) {
      const there = `${at}: event ${event}`;
      if (isObj(e)) unknown(e, ["description", "value"], there);
      if (!/^[a-z][a-zA-Z]*$/.test(event) || event in Object.prototype) problems.push(`${there} starts with a lower-case letter, holds letters, and isn't a built-in such as constructor or toString.`);
      if (!isObj(e) || typeof e.description !== "string" || !e.description) problems.push(`${there} is { description, value? }.`);
      else if (e.value !== undefined && (!isObj(e.value) || !Object.keys(e.value).length)) problems.push(`${there}'s value is an object of { field: { description, type } }; leave it out when it sends nothing.`);
      else for (const [key, f] of Object.entries(e.value ?? {})) {
        const field = `${there}'s ${key}`;
        if (isObj(f)) unknown(f, ["description", "type", "names", "all"], field);
        if (!/^[a-z][a-zA-Z]*$/.test(key) || key in Object.prototype) problems.push(`${field} starts with a lower-case letter, holds letters, and isn't a built-in such as constructor or toString.`);
        if (event === "change" && key === "edit" && isObj(f) && f.type !== "number") problems.push(`${field} is a number: a change with an edit is what a person typed.`);
        if (!isObj(f) || typeof f.description !== "string" || !f.description || !["string", "strings", "boolean", "number"].includes(f.type as string)) problems.push(`${field} is { description, type }, and its type is string, strings, boolean or number.`);
        else {
          if (f.names !== undefined && !((f.type === "string" || f.type === "strings") && kindOf(f.names) === (f.names === "children" ? "children" : "strings"))) problems.push(`${field} names children or one of its strings props, and is text or a list of text.`);
          if (f.all !== undefined && (typeof f.all !== "boolean" || (f.all && (f.type !== "strings" || f.names === undefined)))) problems.push(`${field} can say all only for a list of text with names.`);
        }
      }
    }
  }
  return problems;
}

/** What a renderer needs to draw an app's own screens. It isn't a `Catalog`, so nothing that takes an agent's catalog takes it. */
export interface ScreenCatalog {
  screen: typeof SCREEN_VERSION;
  components: Readonly<Record<string, ScreenPart>>;
}

/**
 * HX's components that only show things, Ouro's screen parts, and the app's own `parts`. TextField, Checkbox and Select
 * write to a card's data, which a screen doesn't have. It throws, naming every problem, when a part is wrong.
 */
export function screenCatalog(parts: Readonly<Record<string, ScreenPart>> = {}): ScreenCatalog {
  const problems = screenPartProblems(parts);
  if (problems.length) throw new Error(problems.join(" "));
  const shown = Object.entries(COMPONENTS).filter(([name]) => !INPUT_COMPONENTS.includes(name));
  return { screen: SCREEN_VERSION, components: Object.freeze({ ...Object.fromEntries(shown), ...SCREEN_COMPONENTS, ...parts }) };
}

// ---------------------------------------------------------------------------------------------------------------
// The tree
// ---------------------------------------------------------------------------------------------------------------

/** The id of the first node from here down that has events, or undefined. */
function firstUsable(catalog: ScreenCatalog, node: unknown): string | undefined {
  if (!isNode(node)) return undefined;
  if (Object.keys(own(catalog.components, node.component)?.events ?? {}).length) return node.id;
  for (const c of node.children) {
    const found = firstUsable(catalog, c);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Whether the node with this id is here and always drawn: outside what shows over the page, a swipe's buttons and what a ring opens. */
function scrollsWith(catalog: ScreenCatalog, node: unknown, id: string): boolean {
  if (!isNode(node)) return false;
  const part = own(catalog.components, node.component);
  if (part?.covers || part?.floats) return false;
  if (node.id === id) return true;
  if (node.component === "Screen.ReactionRing") return false;
  const hidden = (part?.buttonsOnly ?? []).flatMap((slot) => own(node.props, slot));
  return node.children.some((c) => isNode(c) && !hidden.includes(c.id) && scrollsWith(catalog, c, id));
}

/**
 * Every problem in a screen's tree: what `validateTree` finds, an id used twice, and a part without a well-formed name.
 * An empty list means it renders.
 */
export function screenTreeProblems(catalog: ScreenCatalog, tree: unknown): TreeProblem[] {
  // A screen has no actions: a press goes to the app's own code as an event.
  const problems = validateTree({ catalogId: "screen", components: catalog.components, actions: {} }, tree);
  // validateTree has said so; the walk below would exhaust the stack.
  if (tooNestedAt(tree) !== undefined) return problems;
  const seen = new Set<string>();
  /** The level 1 heading of each page that hides its title, by the page's place. */
  const headed = new Set<string>();
  // `bare` is the place of the page n is in, if that hides its title, or null inside something that covers such a page.
  const visit = (n: unknown, at: string, parent?: string, bare?: string | null): void => {
    // validateTree has said what is wrong with one that isn't a node.
    if (!isObj(n) || typeof n.id !== "string" || typeof n.component !== "string" || !isObj(n.props) || !Array.isArray(n.children)) return;
    if (seen.has(n.id)) problems.push({ path: `${at}/id`, message: `${JSON.stringify(n.id)} is another node's id. Fix: give each its own, and never one that meant something else.` });
    seen.add(n.id);
    const part = own(catalog.components, n.component);
    // It fills the window and scrolls, so inside anything else it would have no height.
    if (n.component === "Screen.Page" && at !== "" && parent !== "Screen.Tab" && parent !== "Screen.TwoPages") problems.push({ path: `${at}/component`, message: "Screen.Page is a whole screen, so it holds the others. Fix: make it the root, a tab's page, or one of a Screen.TwoPages." });
    if (n.component === "Screen.TwoPages" && at !== "" && parent !== "Screen.Tab") problems.push({ path: `${at}/component`, message: "Screen.TwoPages fills the window, so it holds the others. Fix: make it the root, or what a tab shows." });
    if (n.component === "Screen.TabView" && at !== "") problems.push({ path: `${at}/component`, message: "Screen.TabView is an app's whole window, so it holds the others. Fix: make it the root." });
    if (n.component === "Screen.Tab" && parent !== "Screen.TabView") problems.push({ path: `${at}/component`, message: "Screen.Tab is one tab of a Screen.TabView. Fix: put it in one." });
    // It floats over the window, so inside another part it would read as that part's: a row of a list, or part of a question.
    if (n.component === "Screen.Toast" && parent !== "Screen.Page") problems.push({ path: `${at}/component`, message: "Screen.Toast shows over the whole window. Fix: put it in the Screen.Page itself, beside what the page holds." });
    // A tab's page comes as the platform's tabs do it, and one of two pages comes with the other.
    if (at !== "" && ["Screen.Page", "Screen.TwoPages"].includes(n.component) && n.props.fadesIn === true) problems.push({ path: `${at}/props/fadesIn`, message: "fadesIn is for a screen's root, which takes the place of the page before. Fix: set it on the root, or leave it out." });
    const show = n.component === "Screen.Page" ? own(n.props, "show") : undefined;
    if (typeof show === "string" && !n.children.some((c) => scrollsWith(catalog, c, show))) problems.push({ path: `${at}/props/show`, message: `show names ${JSON.stringify(show)}, which isn't something this page always shows. Fix: name something in it, outside any sheet, question, toast, swipe or ring, or leave it out.` });
    if (n.component === "Screen.TabView") problems.push(...tabProblems(n.children, n.props.current, at));
    if (n.component === "Screen.TwoPages") problems.push(...twoPagesProblems(n.children, n.props, at));
    if (n.component === "Screen.Tab" && n.children.length > 1) problems.push({ path: `${at}/children`, message: `Screen.Tab shows one page, and this has ${n.children.length}. Fix: give it one, or put two in a Screen.TwoPages.` });
    if (n.component === "Screen.Page") {
      bare = n.props.hideTitle === true ? at : undefined;
      // The bar holds the refresh button, which is the only way to refresh without touch on some platforms.
      if (bare !== undefined) for (const [key, why] of [["refreshable", "the refresh button is in the bar"], ["fill", "fill colours the bar"]] as const) {
        if (own(n.props, key) !== undefined && n.props[key] !== false) problems.push({ path: `${at}/props/${key}`, message: `hideTitle leaves out the bar, and ${why}. Fix: leave out one of them.` });
      }
      const footer = own(n.props, "footer");
      if (Array.isArray(footer)) for (const c of n.children) {
        if (isObj(c) && footer.includes(c.id) && c.component !== "Screen.Button" && c.component !== "Text") problems.push({ path: `${at}/props/footer`, message: `footer holds buttons and short lines, and ${JSON.stringify(c.id)} is a ${c.component}. Fix: make it a Screen.Button or a Text, or leave it out here.` });
      }
    }
    if (bare !== undefined && part?.covers) bare = null;
    if (n.component === "Heading" && n.props.level === 1 && isObj(tree) && ["Screen.Page", "Screen.TabView", "Screen.TwoPages"].includes(tree.component as string)) {
      if (bare === null) problems.push({ path: `${at}/props/level`, message: "What covers the page has a title of its own. Fix: use level 2 or 3." });
      else if (bare === undefined) problems.push({ path: `${at}/props/level`, message: "The page's title is its one level 1 heading. Fix: use level 2 or 3." });
      else if (headed.has(bare)) problems.push({ path: `${at}/props/level`, message: "The page has a level 1 heading already. Fix: use level 2 or 3." });
      else headed.add(bare);
    }
    if (part?.namedBy !== undefined) {
      const words = own(n.props, part.namedBy);
      const label = own(n.props, "@label");
      if (typeof label === "string") {
        // validateTree has checked the label itself. What it can't know is which words this part shows.
        const fault = n.component.startsWith("Screen.") && typeof words === "string" && nameFault(label) === undefined ? nameFault(label, words) : undefined;
        if (fault) problems.push({ path: `${at}/props/@label`, message: `@label ${fault}` });
      } else if (typeof words === "string") {
        const fault = nameFault(words);
        if (fault) problems.push({ path: `${at}/props/${part.namedBy}`, message: `${part.namedBy} ${fault}` });
      } else if (words === undefined && !part.props[part.namedBy]!.required) problems.push({ path: `${at}/props/${part.namedBy}`, message: `${n.component} needs ${part.namedBy} or an @label: a screen reader speaks it.` });
    }
    for (const key of part?.alsoSpoken ?? []) {
      const words = own(n.props, key);
      const fault = typeof words === "string" ? nameFault(words) : undefined;
      if (fault) problems.push({ path: `${at}/props/${key}`, message: `${key} ${fault}` });
    }
    const edit = own(n.props, "edit");
    if (isTyping(part, "change") && typeof edit === "string" && !EDIT.test(edit)) problems.push({ path: `${at}/props/edit`, message: `edit is ${JSON.stringify(edit)}, which isn't the number of an edit. Fix: send back the one its last change had, in digits such as 4, or leave it out.` });
    const code = own(n.props, "text");
    if (n.component === "Screen.OtpField" && typeof code === "string" && !CODE.test(code)) problems.push({ path: `${at}/props/text`, message: `text is ${JSON.stringify(code)}, which isn't a code. Fix: up to six digits, 0 to 9, or empty to clear it.` });
    for (const key of part?.colors ?? []) {
      const color = own(n.props, key);
      if (typeof color === "string" && !HEX.test(color)) problems.push({ path: `${at}/props/${key}`, message: `${key} is ${JSON.stringify(color)}, which isn't a colour. Fix: # and six hex digits, such as #4eac63.` });
    }
    // A child is in one place: a slot that names it, or the part's content.
    const placed = new Set<unknown>();
    const ids = n.children.map((c) => (isObj(c) ? c.id : undefined));
    for (const slot of part?.slots ?? []) {
      const given = own(n.props, slot);
      for (const id of Array.isArray(given) ? given : [given]) {
        // validateTree has said so when it isn't text.
        if (typeof id !== "string") continue;
        if (!ids.includes(id)) problems.push({ path: `${at}/props/${slot}`, message: `${slot} names ${JSON.stringify(id)}, which isn't one of its children. Fix: put it in children, or leave it out here.` });
        else if (placed.has(id)) problems.push({ path: `${at}/props/${slot}`, message: `${slot} names ${JSON.stringify(id)}, which already has a place. Fix: name each child once.` });
        placed.add(id);
        const child = n.children.find((c) => isObj(c) && c.id === id);
        const used = part!.showsOnly?.includes(slot) ? firstUsable(catalog, child) : undefined;
        if (used !== undefined) problems.push({ path: `${at}/props/${slot}`, message: `${slot} only shows things, and ${JSON.stringify(used)} is something a person uses. Fix: put it in another place.` });
        if (part!.buttonsOnly?.includes(slot) && isObj(child) && child.component !== "Screen.Button") problems.push({ path: `${at}/props/${slot}`, message: `${slot} holds only buttons, and ${JSON.stringify(id)} isn't a Screen.Button. Fix: make it one, or put it in another place.` });
      }
    }
    if (part?.oneContent) {
      const rest = ids.filter((id) => !placed.has(id)).length;
      if (rest !== 1) problems.push({ path: `${at}/children`, message: `${n.component} holds one child besides those ${part.slots!.join(" and ")} name, and this has ${rest}. Fix: give it one, and name each of the others in its place.` });
    }
    const only = part?.contentOnly === undefined ? [] : [part.contentOnly].flat();
    if (only.length) for (const [i, c] of n.children.entries()) {
      if (isObj(c) && typeof c.id === "string" && !placed.has(c.id) && !only.includes(c.component as string)) problems.push({ path: `${at}/children/${i}`, message: `${n.component} is made of ${only.join(" or ")}, and ${JSON.stringify(c.id)} isn't one. Fix: make it one${part!.slots?.length ? `, or name it in ${part!.slots.join(" or ")}` : ""}.` });
    }
    // An event names one of these, so each is there once, as a child's id is.
    for (const e of Object.values(part?.events ?? {})) for (const f of Object.values(e.value ?? {})) {
      const list = f.names === undefined || f.names === "children" ? undefined : own(n.props, f.names);
      if (Array.isArray(list) && new Set(list).size !== list.length && !problems.some((p) => p.path === `${at}/props/${f.names}`)) problems.push({ path: `${at}/props/${f.names}`, message: `${f.names} holds the same id twice. Fix: give each its own.` });
    }
    n.children.forEach((c, i) => visit(c, `${at}/children/${i}`, n.component as string, bare));
  };
  visit(tree, "");
  return problems;
}

function tabProblems(tabs: readonly unknown[], current: unknown, at: string): TreeProblem[] {
  const problems: TreeProblem[] = [];
  if (tabs.length < 2 || tabs.length > 5) problems.push({ path: `${at}/children`, message: `Screen.TabView holds two to five tabs, and this has ${tabs.length}. Fix: ${tabs.length < 2 ? "add one, or make the page the root" : "put the others in a page"}.` });
  if (typeof current !== "string") return problems;
  const i = tabs.findIndex((t) => isObj(t) && t.id === current);
  const tab = tabs[i];
  if (!isObj(tab)) problems.push({ path: `${at}/props/current`, message: `current names ${JSON.stringify(current)}, which isn't one of its tabs. Fix: name one of them.` });
  else if (tab.component === "Screen.Tab" && Array.isArray(tab.children) && tab.children.length === 0) problems.push({ path: `${at}/children/${i}/children`, message: `${JSON.stringify(current)} is the tab that is showing, and it has no page. Fix: give it one.` });
  return problems;
}

function twoPagesProblems(pages: readonly unknown[], props: Record<string, unknown>, at: string): TreeProblem[] {
  const problems: TreeProblem[] = [];
  if (pages.length !== 2) problems.push({ path: `${at}/children`, message: `Screen.TwoPages holds two pages, and this has ${pages.length}. Fix: ${pages.length < 2 ? "add one, or use a Screen.Page on its own" : "leave out the others"}.` });
  for (const key of ["main", "top"]) {
    const id = own(props, key);
    if (typeof id === "string" && !pages.some((p) => isObj(p) && p.id === id)) problems.push({ path: `${at}/props/${key}`, message: `${key} names ${JSON.stringify(id)}, which isn't one of its pages. Fix: name one of them.` });
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------
// Two pages
// ---------------------------------------------------------------------------------------------------------------

/** What a Screen.TwoPages has to fill, in points, with no on-screen keyboard up: a keyboard never changes which pages show. */
export interface PagesRoom {
  width: number;
  height: number;
  /**
   * In a tab, how wide a column the tabs take at the start of a window this size, when they have one there. Give the
   * whole window as the room. The column shows when every place starts beside it; otherwise a page is on each side of a
   * fold, and the tabs go in one of those pages. Deciding both at once keeps one from moving the other back and forth.
   */
  tabs?: number;
  /** The fold, when it crosses the room. */
  fold?: {
    /** upright runs up and down, like a book's spine; across runs from side to side, like a laptop's hinge. */
    runs: "upright" | "across";
    /** Where it begins and ends: from the start side for an upright one, which is the right in a right-to-left language, and from the top for one across. The same number twice when it has no width. */
    from: number;
    to: number;
    /** Half folded, as the platform says it, rather than lying flat. */
    bent: boolean;
  };
}

/** Where a page goes, in points from the room's top and its start side. */
export interface PagePlace {
  page: string;
  start: number;
  top: number;
  width: number;
  height: number;
}

/** The narrowest or shortest either of two pages may be. */
const LEAST_PAGE = 260;
/** Nothing is drawn this near the middle of a fold, on either side. */
const FOLD_MARGIN = 24;
/** Two pages fit side by side from here with no upright fold: the width is the one a TabView's tabs move at, and the height leaves out a phone on its side. */
const WIDE = 768;
const TALL = 480;
/** A flat fold across something narrower is a phone's, which lies open all day. */
const FLAT_FOLD_WIDE = 600;

/** The pages of a Screen.TwoPages that show, and where, in the order a person reads them: the main one first. */
export function twoPagesLayout(pages: { first: string; second: string; main: string; top?: string }, room: PagesRoom): PagePlace[] {
  const { width, height, tabs = 0 } = room;
  const places = ((): PagePlace[] => {
    const one = [{ page: pages.main, start: tabs, top: 0, width: width - tabs, height }];
    const upright = room.fold?.runs === "upright";
    const length = upright ? width : height;
    const fold = room.fold && room.fold.from > 0 && room.fold.to < length ? room.fold : undefined;
    if (fold && (upright || fold.bent || width < WIDE)) {
      const middle = (fold.from + fold.to) / 2;
      const before = Math.min(fold.from, middle - FOLD_MARGIN);
      const after = Math.max(fold.to, middle + FOLD_MARGIN);
      if (before < LEAST_PAGE || length - after < LEAST_PAGE) return one;
      if (upright) return [{ page: pages.first, start: 0, top: 0, width: before, height }, { page: pages.second, start: after, top: 0, width: width - after, height }];
      if (!fold.bent && width < FLAT_FOLD_WIDE) return one;
      const upper = pages.top ?? pages.first;
      return [{ page: upper, start: 0, top: 0, width, height: before }, { page: upper === pages.first ? pages.second : pages.first, start: 0, top: after, width, height: height - after }];
    }
    if (width < WIDE || height < TALL) return one;
    const half = (width - tabs) / 2;
    if (half < LEAST_PAGE) return one;
    return [{ page: pages.first, start: tabs, top: 0, width: half, height }, { page: pages.second, start: tabs + half, top: 0, width: half, height }];
  })();
  return places[0]!.page === pages.main ? places : places.reverse();
}

// ---------------------------------------------------------------------------------------------------------------
// A page's footer
// ---------------------------------------------------------------------------------------------------------------

/** What a Screen.Page with a footer has to fill, and how tall its parts are at the person's text size, in points. */
export interface FooterRoom {
  /** The page's own height; in a tab, down to the tabs. */
  height: number;
  /** How much of that the on-screen keyboard covers, from the bottom; 0 when it is away, or floats. */
  keyboard: number;
  /** What the page keeps clear at its top: the bar with the space behind the clock, or that space alone without a bar. */
  top: number;
  /** All it holds but the footer, with its margins and the button for more. */
  content: number;
  /** The footer with its margins, and with the space the home bar needs while the keyboard is away. */
  footer: number;
}

export interface FooterPlace {
  /** The footer stays where it is while the rest scrolls. Otherwise it comes after the rest and scrolls with it. */
  stays: boolean;
  /** Where the footer's top is, from the page's top, before anything is scrolled. */
  from: number;
  /** How far the page scrolls: enough for the last thing to come clear of the footer, and no more. */
  scrolls: number;
}

/**
 * Where a page's footer goes. It stays while at least half of the height the keyboard leaves is free for the rest. The page
 * scrolls equally far either way, so a keyboard that comes or goes never changes how far down somebody can be.
 */
export function pageFooterPlace(room: FooterRoom): FooterPlace {
  const { top, content, footer } = room;
  const height = room.height - room.keyboard;
  const stays = 2 * (height - top - footer) >= height;
  const bottom = height - footer;
  return { stays, from: stays ? bottom : Math.max(bottom, top + content), scrolls: Math.max(0, top + content - bottom) };
}

// ---------------------------------------------------------------------------------------------------------------
// From one page to the next
// ---------------------------------------------------------------------------------------------------------------

/** The roots that are drawn, by id. Each is a whole screen: a page, an app's tabs or two pages. */
export interface ScreenPages {
  /**
   * From the back to the front. During a fade `current` goes to full and each one in front of it goes to clear, both from
   * where they are now, and each one behind it stays as it is. The one at the back is always full.
   */
  pages: readonly string[];
  /** The only one a person can use, and the only one a screen reader or the keyboard finds. */
  current: string;
}

/**
 * The pages to draw once `root` is the newest tree. `showing` is what was drawn until now, left out for an app's first
 * tree. Call it again with the same root when a person turns reduced motion on. Once every page has got to where it was
 * going, the fade is over and only `current` is drawn.
 */
export function screenPages(showing: ScreenPages | undefined, root: ComposedNode, reducedMotion = false): ScreenPages {
  const current = root.id;
  const alone = { pages: [current], current };
  if (!showing || reducedMotion) return alone;
  if (current === showing.current) return showing;
  if (root.props.fadesIn !== true) return alone;
  return { pages: showing.pages.includes(current) ? showing.pages : [...showing.pages, current], current };
}

// ---------------------------------------------------------------------------------------------------------------
// A colour of the app's own
// ---------------------------------------------------------------------------------------------------------------

const HEX = /^#[0-9a-f]{6}$/i;

/** What to draw on a colour of the app's own, each as `#rrggbb` in lower case. */
export interface FillColors {
  /** The colour itself; with more contrast, a shade of it when the words need one. */
  fill: string;
  /** Black or white. */
  words: "#000000" | "#ffffff";
  hover: string;
  pressed: string;
}

/**
 * The words on `fill` and its shades under a pointer and held down. Black or white is always at least 4.58 to 1 on any
 * colour, and the words keep 4.5 on every shade, or 7 with `moreContrast`, for a person who asked their device for it.
 * The contrast is in 64-bit floats and everything else in whole numbers, so a port that does the same gives the same bytes; with 32-bit ones some shades go the other way. It throws when `fill` isn't `#rrggbb`.
 */
export function fillColors(fill: string, moreContrast = false): FillColors {
  if (!HEX.test(fill)) throw new Error(`${JSON.stringify(fill)} isn't # and six hex digits, such as #4eac63.`);
  const given = [1, 3, 5].map((i) => parseInt(fill.slice(i, i + 2), 16));
  const light = (rgb: readonly number[]): number => {
    const [r, g, b] = rgb.map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const white = 1.05 / (light(given) + 0.05) >= (light(given) + 0.05) / 0.05;
  const contrast = (rgb: readonly number[]): number => (white ? 1.05 / (light(rgb) + 0.05) : (light(rgb) + 0.05) / 0.05);
  // `percent` of the way to `end`, rounded half up.
  const toward = (rgb: readonly number[], end: number, percent: number): number[] => rgb.map((c) => Math.floor((c * (100 - percent) + end * percent + 50) / 100));
  const [wordsEnd, farEnd] = white ? [255, 0] : [0, 255];
  const least = moreContrast ? 7 : 4.5;
  let base = given;
  for (let percent = 1; contrast(base) < least; percent++) base = toward(given, farEnd, percent);
  // Toward the words, which shows on black and white too, unless they would stop being readable.
  const end = contrast(toward(base, wordsEnd, 16)) >= least ? wordsEnd : farEnd;
  const hex = (rgb: readonly number[]): string => `#${rgb.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
  return { fill: hex(base), words: white ? "#ffffff" : "#000000", hover: hex(toward(base, end, 8)), pressed: hex(toward(base, end, 16)) };
}

// ---------------------------------------------------------------------------------------------------------------
// The events
// ---------------------------------------------------------------------------------------------------------------

/** What a kit tells the app a person did. */
export interface ScreenEventMessage {
  /** The node's id. */
  id: string;
  event: string;
  value?: Readonly<Record<string, string | readonly string[] | boolean | number>>;
  /** How it arrived, for the app's record only. A program can send any of them, so it proves nothing. */
  origin?: PressOrigin;
}

/** A node's children that are nodes, so a tree nobody checked can't throw. */
const nodesIn = (n: ComposedNode): ComposedNode[] => n.children.filter(isNode);
const isNode = (n: unknown): n is ComposedNode => isObj(n) && typeof n.id === "string" && typeof n.component === "string" && isObj(n.props) && Array.isArray(n.children);

/** The nodes from the root to the one with this id, itself last; empty when it isn't there. */
function pathTo(node: ComposedNode, id: string): ComposedNode[] {
  if (node.id === id) return [node];
  for (const c of nodesIn(node)) {
    const rest = pathTo(c, id);
    if (rest.length) return [node, ...rest];
  }
  return [];
}

/** The covering part on top: the last one in the tree, as the last drawn is above the rest. One in a tab that isn't showing covers nothing. */
function topCover(catalog: ScreenCatalog, node: ComposedNode): ComposedNode | undefined {
  for (const c of nodesIn(node).reverse()) {
    if (node.component === "Screen.TabView" && c.id !== node.props.current) continue;
    const found = topCover(catalog, c);
    if (found) return found;
  }
  return own(catalog.components, node.component)?.covers ? node : undefined;
}

/** Whether two JSON values are the same, whatever order their keys are in. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
}

/** The number of an edit, as a tree holds it. Fifteen digits, which every platform's numbers hold exactly. */
const EDIT = /^(0|[1-9][0-9]{0,14})$/;

/** What a code field holds: some of its six digits, or none. */
const CODE = /^[0-9]{0,6}$/;

/** Whether an event is what a person typed: a `change` that sends the number of its edit. */
const isTyping = (part: ScreenPart | undefined, event: string): boolean => event === "change" && own(own(part?.events ?? {}, event)?.value ?? {}, "edit") !== undefined;

/**
 * Whether two nodes are the same to the person who acted. In a field they type in, `text` may differ when `edit` does
 * too: that is the app answering what they typed just before they pressed.
 */
function sameToThem(catalog: ScreenCatalog, a: ComposedNode, b: ComposedNode): boolean {
  if (a.id !== b.id || a.component !== b.component || a.children.length !== b.children.length) return false;
  const typed = isTyping(own(catalog.components, a.component), "change") && !same(a.props.edit, b.props.edit);
  const props = (n: ComposedNode) => (typed ? { ...n.props, text: null, edit: null } : n.props);
  const others = nodesIn(b);
  return same(props(a), props(b)) && nodesIn(a).every((c, i) => others[i] !== undefined && sameToThem(catalog, c, others[i]));
}

/** Why a field's value is wrong for this node, or undefined. */
function fieldFault(field: ScreenEventField, node: ComposedNode, v: unknown): string | undefined {
  const texts = field.type === "string" ? [v] : v;
  if (field.type === "boolean") return typeof v === "boolean" ? undefined : "is true or false.";
  if (field.type === "number") return typeof v === "number" && Number.isFinite(v) ? undefined : "is a finite number.";
  if (!Array.isArray(texts) || !texts.every((t) => typeof t === "string")) return field.type === "string" ? "is text." : "is a list of text.";
  if (field.names === undefined) return undefined;
  const given = field.names === "children" ? nodesIn(node).map((c) => c.id) : own(node.props, field.names);
  const now = Array.isArray(given) ? given : [];
  const gone = texts.find((t) => !now.includes(t));
  if (gone !== undefined) return `names ${JSON.stringify(gone)}, which isn't there now.`;
  if (field.all && (texts.length !== now.length || new Set(texts).size !== texts.length)) return "holds each one that is there now, once.";
  return undefined;
}

/**
 * Why an event doesn't count, or an empty list when it does. `tree` is the newest one that passed `screenTreeProblems`,
 * read when the event's turn comes, after the app answered the one before. `drawn` is the tree that was on the screen
 * when the person acted, just as the app sent it; often it's the same one. On a page a kit kept for a tab whose page the
 * app has left out since, it's the last tree that held that page. A
 * sheet the kit had closed by then, because the person put it away, is left out of it: they no longer saw it.
 *
 * What is `exact` holds everything inside it: a button in a question counts only while the whole question is as it was.
 * Closing a `Screen.ConfirmDialog` counts even then, because saying no is always safe.
 *
 * What a person typed (a `change` that sends its `edit`) counts in a field that is disabled, covered or changed by now,
 * because they typed it before. For the last one from a field that has gone, pass the last tree that held it as both.
 */
export function screenEventProblems(catalog: ScreenCatalog, tree: ComposedNode, event: unknown, drawn: ComposedNode): TreeProblem[] {
  const no = (path: string, message: string): TreeProblem[] => [{ path, message }];
  for (const t of [tree, drawn]) if (!isNode(t) || tooNestedAt(t) !== undefined) return no("", "The newest screen and the one the person acted on are both trees that passed their check.");
  if (!isObj(event) || typeof event.id !== "string" || typeof event.event !== "string") return no("", "An event is { id, event, value?, origin? }.");
  const extra = Object.keys(event).find((k) => !["id", "event", "value", "origin"].includes(k));
  if (extra !== undefined) return no(`/${extra}`, `An event has no ${extra}.`);
  if (event.origin !== undefined && !(PRESS_ORIGINS as readonly unknown[]).includes(event.origin)) return no("/origin", `origin is one of ${PRESS_ORIGINS.join(", ")}.`);
  const path = pathTo(tree, event.id);
  const node = path.at(-1);
  if (!node) return no("/id", `${JSON.stringify(event.id)} is no longer on the screen.`);
  const part = own(catalog.components, node.component);
  const declared = own(part?.events ?? {}, event.event);
  if (!declared) return no("/event", `${node.component} has no event ${JSON.stringify(event.event)}.`);
  const fields = declared.value ?? {};

  if (!isTyping(part, event.event)) {
    if (node.props.disabled === true) return no("/id", `${JSON.stringify(event.id)} is disabled.`);
    if (node.component === "Screen.Button" && node.props.busy === true) return no("/id", `${JSON.stringify(event.id)} is busy.`);
    if (node.component === "Screen.ConfirmDialog" && event.event === "confirm" && node.props.busy === true) return no("/id", `${JSON.stringify(event.id)} is busy.`);
    if (node.component === "Screen.DrawingPad" && event.event === "done" && node.props.busy === true) return no("/id", `${JSON.stringify(event.id)} is busy.`);
    if (node.component === "Screen.Toast" && event.event === "action" && node.props.actionLabel === undefined) return no("/id", `${JSON.stringify(event.id)} has no button.`);
    if (node.component === "Screen.EmojiPicker" && event.event === "pickPicture" && node.props.pictures !== true) return no("/id", `${JSON.stringify(event.id)} doesn't take pictures.`);
    if (node.component === "Screen.Item" && node.props.pressable !== true) return no("/id", `${JSON.stringify(event.id)} isn't pressable.`);
    if (node.component === "Screen.Page" && event.event === "refresh" && node.props.refreshable !== true) return no("/id", `${JSON.stringify(event.id)} isn't refreshable.`);
    if (node.component === "Screen.Page" && event.event === "refresh" && node.props.refreshing === true) return no("/id", `${JSON.stringify(event.id)} is refreshing.`);
    if (node.component === "Screen.Page" && event.event === "more" && node.props.more === "loading") return no("/id", `${JSON.stringify(event.id)} is loading more.`);
    if (node.component === "Screen.Page" && event.event === "more" && node.props.more !== "near" && node.props.more !== "press") return no("/id", `${JSON.stringify(event.id)} has no more to load.`);
    const cover = topCover(catalog, tree);
    // Tabs that were free when the person chose one stay chosen, though a sheet has opened on the page they left.
    const wasFree = node.component === "Screen.TabView" && topCover(catalog, drawn) === undefined;
    // The kit reports it; nobody pressed anything. Refused, the app would keep asking for what the person has seen.
    const reports = node.component === "Screen.Page" && event.event === "shown";
    if (cover && !path.includes(cover) && !wasFree && !part!.floats && !reports) return no("/id", `${JSON.stringify(event.id)} is behind ${JSON.stringify(cover.id)}.`);
    const isExact = (n: ComposedNode): boolean => own(catalog.components, n.component)?.exact === true || n.props.exact === true;
    const before = pathTo(drawn, event.id);
    if (before.at(-1)?.component !== node.component) return no("/id", `${JSON.stringify(event.id)} wasn't on the screen the person acted on.`);
    // The outermost one, in either tree: it holds any other.
    const now = path.find(isExact);
    const then = before.find(isExact);
    // Saying no is safe whatever the question has become, and a no that did nothing would leave the person stuck in it.
    const saidNo = node.component === "Screen.ConfirmDialog" && event.event === "close";
    if (!saidNo && (now || then) && !(now && then && sameToThem(catalog, now, then))) return no("/id", `${JSON.stringify((now ?? then)!.id)} changed after the person acted.`);
  }

  const value = event.value === undefined ? {} : event.value;
  if (!isObj(value)) return no("/value", "value is an object of the event's fields.");
  const stray = Object.keys(value).find((k) => own(fields, k) === undefined);
  if (stray !== undefined) return no(`/value/${stray}`, `${event.event} has no ${stray}.`);
  for (const [key, field] of Object.entries(fields)) {
    const fault = fieldFault(field, node, own(value, key));
    if (fault) return no(`/value/${key}`, `${key} ${fault}`);
  }
  // A late one must not put away what the app has asked for since.
  if (node.component === "Screen.Page" && event.event === "shown" && value.part !== node.props.show) return no("/value/part", `part names ${JSON.stringify(value.part)}, which isn't what show names now.`);
  if (isTyping(part, event.event) && !EDIT.test(String(value.edit))) return no("/value/edit", "edit is a whole number from 0, of up to 15 digits.");
  if (node.component === "Screen.OtpField" && !CODE.test(value.text as string)) return no("/value/text", "text is up to six digits, 0 to 9.");
  return [];
}
