import { createContext, forwardRef, useContext, useEffect, useState, type ComponentPropsWithRef, type FormEvent, type ReactNode } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Field } from "~/components/ouro/field/field";
import { FieldControl } from "~/components/ouro/field/field-parts";
import { Form, type FormErrors, type FormErrorSummary } from "~/components/ouro/form/form";
import { formErrors } from "~/lib/ouro/form-answer";
import { Select } from "~/components/ouro/select/select";
import { TextArea } from "~/components/ouro/text-field/text-area";
import { TextField } from "~/components/ouro/text-field/text-field";
import { act } from "~/lib/ouro/testing/act";
import { watchAnnouncements } from "~/lib/ouro/testing/announcements";
import { pressTab } from "~/lib/ouro/testing/tab";
import { FormErrorsContext, useField, type ErrorMessages } from "~/lib/ouro/use-field";

const roots: Root[] = [];
let mounted: Element[] = [];

async function render(node: ReactNode) {
  const host = document.createElement("div");
  host.style.padding = "24px";
  host.style.maxWidth = "420px";
  document.body.append(host);
  mounted.push(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(node));
  return {
    host,
    rerender: (next: ReactNode) => act(async () => root.render(next)),
    get form() {
      return host.querySelector<HTMLFormElement>("form")!;
    },
    input(name: string) {
      return host.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
    },
  };
}

/** The ids an element's `aria-describedby` lists. */
const describedBy = (element: Element) => (element.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
/** The text of the elements an element's `aria-describedby` names. */
const description = (element: Element) => describedBy(element).map((id) => element.ownerDocument.getElementById(id)?.textContent ?? "");

/**
 * Waits until a field's message has finished fading out and left the form. The message keeps
 * its space while it fades, so what is below it moves up when it goes; a click that presses
 * before the move and releases after it lands on two elements and clicks neither.
 */
const messageGone = (form: Element) =>
  expect.poll(() => form.querySelector('[aria-invalid="true"]') === null && form.querySelector("[data-ending-style]") === null).toBe(true);

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  for (const node of mounted) node.remove();
  mounted = [];
  await page.viewport(414, 896);
});

/**
 * A page with a React Router style action: submitting sends the form (here, a promise that
 * resolves on the next task) and the action's errors come back as a prop.
 */
function ActionPage({ result, onSent, errorSummary }: { result: FormErrors | undefined; onSent?: (data: FormData) => void; errorSummary?: FormErrorSummary }) {
  // A new object for each accepted answer, bound inside the complete errors value.
  const [answer, setAnswer] = useState<{ errors: FormErrors | undefined }>();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    onSent?.(data);
    setTimeout(() => setAnswer({ errors: result && { ...result } }));
  };
  return (
    <Form method="post" errors={formErrors(answer, answer?.errors)} onSubmit={submit} errorSummary={errorSummary}>
      <TextField label="Name" name="name" defaultValue="Ari" />
      <TextField label="Email" name="email" type="email" description="We never share it." defaultValue="ari@example.com" />
      <TextArea label="Bio" name="bio" />
      <button type="submit">Save</button>
    </Form>
  );
}

describe("Form", () => {
  it("renders a form that passes action and method through", async () => {
    const { form } = await render(
      <Form action="/recipes/new" method="post" className="mt-4">
        <TextField label="Name" name="name" />
      </Form>,
    );
    expect(form.getAttribute("action")).toBe("/recipes/new");
    expect(form.getAttribute("method")).toBe("post");
    expect(form.getAttribute("data-ouro")).toBe("form");
    expect(getComputedStyle(form).marginTop).toBe("16px");
  });

  it("renders a router's form through render, so its submit handling runs", async () => {
    const routerSubmit = vi.fn();
    // A stand-in for React Router's <Form>: its own submit handler runs after the one it is given.
    const RouterForm = forwardRef<HTMLFormElement, ComponentPropsWithRef<"form">>(function RouterForm({ onSubmit, ...props }, ref) {
      return (
        <form
          {...props}
          ref={ref}
          data-router=""
          onSubmit={(event) => {
            onSubmit?.(event);
            if (event.defaultPrevented) return;
            event.preventDefault();
            routerSubmit(new FormData(event.currentTarget).get("name"));
          }}
        />
      );
    });
    const { form } = await render(
      <Form render={<RouterForm />} method="post">
        <TextField label="Name" name="name" required />
        <button type="submit">Save</button>
      </Form>,
    );
    expect(form.hasAttribute("data-router")).toBe(true);
    expect(form.getAttribute("method")).toBe("post");
    // An empty required field stops the submit before the router sees it.
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    expect(routerSubmit).not.toHaveBeenCalled();
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "Pasta");
    await messageGone(form);
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    expect(routerSubmit).toHaveBeenCalledWith("Pasta");
  });

  it("validates with the browser's constraints and focuses the first invalid control", async () => {
    const submitted = vi.fn((event: FormEvent) => event.preventDefault());
    const { input } = await render(
      <Form onSubmit={submitted}>
        <TextField label="Name" name="name" />
        <TextField label="Email" name="email" type="email" required />
        <TextField label="Phone" name="phone" type="tel" required />
        <button type="submit">Save</button>
      </Form>,
    );
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    expect(submitted).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input("email"));
    expect(input("email").getAttribute("aria-invalid")).toBe("true");
    await expect.poll(() => description(input("email")).join(" ")).toContain(input("email").validationMessage);
  });

  it("shows each error on the field with that name, linked and marked invalid", async () => {
    const { input } = await render(
      <Form errors={{ email: "That email is taken.", bio: ["Too long.", "No links."] }}>
        <TextField label="Name" name="name" />
        <TextField label="Email" name="email" description="We never share it." />
        <TextArea label="Bio" name="bio" />
      </Form>,
    );
    expect(input("name").getAttribute("aria-invalid")).toBe("false");
    expect(input("email").getAttribute("aria-invalid")).toBe("true");
    expect(description(input("email"))).toEqual(["We never share it.", "That email is taken."]);
    expect(input("bio").getAttribute("aria-invalid")).toBe("true");
    expect(description(input("bio"))).toEqual(["Too long.No links."]);
  });

  it("lets a field's own error prop win over the form's", async () => {
    const { input } = await render(
      <Form errors={{ email: "From the form." }}>
        <TextField label="Email" name="email" error="From the field." />
        <TextField label="Name" name="name" error="" />
      </Form>,
    );
    expect(description(input("email"))).toEqual(["From the field."]);
  });

  it("clears a field's form error once the user changes it", async () => {
    const { input } = await render(
      <Form errors={{ email: "That email is taken.", name: "Required." }}>
        <TextField label="Name" name="name" />
        <TextField label="Email" name="email" />
      </Form>,
    );
    await userEvent.fill(page.getByRole("textbox", { name: "Email" }), "new@example.com");
    expect(input("email").getAttribute("aria-invalid")).toBe("false");
    expect(describedBy(input("email"))).toEqual([]);
    // The other field keeps its error.
    expect(input("name").getAttribute("aria-invalid")).toBe("true");
  });

  it("shows new errors when the errors prop changes, even after the user cleared one", async () => {
    const first = { email: "That email is taken." };
    const { input, rerender } = await render(
      <Form errors={first}>
        <TextField label="Email" name="email" />
      </Form>,
    );
    await userEvent.fill(page.getByRole("textbox", { name: "Email" }), "x");
    expect(input("email").getAttribute("aria-invalid")).toBe("false");
    // The same object again changes nothing.
    await rerender(
      <Form errors={first}>
        <TextField label="Email" name="email" />
      </Form>,
    );
    expect(input("email").getAttribute("aria-invalid")).toBe("false");
    await rerender(
      <Form errors={{ email: "Still taken." }}>
        <TextField label="Email" name="email" />
      </Form>,
    );
    expect(description(input("email"))).toEqual(["Still taken."]);
  });

  it("compares errors by content: an equal object rebuilt on every render shows nothing again and moves no focus", async () => {
    function Page() {
      const [count, setCount] = useState(0);
      return (
        // A new object, with new arrays and elements in it, on every render.
        <Form
          errors={{
            email: "That email is taken.",
            name: ["Too short.", <a key="rules" href="/rules">Read the rules</a>],
            form: (
              <>
                The server is down. <a href="/status">Status</a>
              </>
            ),
          }}
        >
          <TextField label="Name" name="name" />
          <TextField label="Email" name="email" />
          <button type="button" onClick={() => setCount(count + 1)}>
            Rendered {count}
          </button>
        </Form>
      );
    }
    const { input } = await render(<Page />);
    await userEvent.fill(page.getByRole("textbox", { name: "Email", exact: true }), "new@example.com");
    expect(input("email").getAttribute("aria-invalid")).toBe("false");
    const again = page.getByRole("button", { name: /^Rendered/ });
    await pressTab();
    expect(document.activeElement).toBe(again.element());
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("button", { name: "Rendered 1" })).toBeVisible();
    // The cleared message stays cleared, and focus stays on the button that was pressed.
    expect(input("email").getAttribute("aria-invalid")).toBe("false");
    expect(input("name").getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(again.element());
  });

  it.each<[string, ErrorMessages, ErrorMessages, boolean]>([
    ["the same text", "Taken.", "Taken.", true],
    ["other text", "Taken.", "Still taken.", false],
    ["equal lists", ["A.", "B."], ["A.", "B."], true],
    ["a longer list", ["A."], ["A.", "B."], false],
    ["a list and its text", ["A."], "A.", false],
    ["equal elements", <a key="e" href="/x">Open</a>, <a key="e" href="/x">Open</a>, true],
    ["an element with another prop", <a key="e" href="/x">Open</a>, <a key="e" href="/y">Open</a>, false],
    ["an element with one prop more", <a key="e" href="/x">Open</a>, <a key="e" href="/x" rel="next">Open</a>, false],
    ["an element with another prop name", <a key="e" href="/x">Open</a>, <a key="e" title="/x">Open</a>, false],
    ["another element type", <a key="e" href="/x">Open</a>, <b key="e">Open</b>, false],
    ["another key", <a key="a">Open</a>, <a key="b">Open</a>, false],
    ["an element and text", <b key="e">Open</b>, "Open", false],
    ["an element and a plain object in its place", <b key="e" style={{ top: 0 }}>Open</b>, <b key="e" style={{ top: 1 }}>Open</b>, false],
    ["equal nested elements", <b key="e"><i>Open</i> it</b>, <b key="e"><i>Open</i> it</b>, true],
    ["two empty messages", "", "", true],
  ])("compares the errors by content: %s", async (_what, first, second, same) => {
    const { input, rerender } = await render(
      <Form errors={{ email: first, name: "Required." }}>
        <TextField label="Name" name="name" />
        <TextField label="Email" name="email" />
      </Form>,
    );
    await userEvent.fill(page.getByRole("textbox", { name: "Name", exact: true }), "Ari");
    expect(input("name").getAttribute("aria-invalid")).toBe("false");
    await rerender(
      <Form errors={{ email: second, name: "Required." }}>
        <TextField label="Name" name="name" />
        <TextField label="Email" name="email" />
      </Form>,
    );
    // New errors show every message again, the cleared one included; equal ones change nothing.
    expect(input("name").getAttribute("aria-invalid")).toBe(same ? "false" : "true");
  });

  it("treats no errors, null and an empty object as the same, and an element with a loop in its props as new", async () => {
    // A new object that holds itself, on every call.
    const makeLoop = () => {
      const loop: { self?: unknown } = {};
      loop.self = loop;
      return loop;
    };
    const Note: (props: { info: unknown }) => ReactNode = () => <>Taken.</>;
    const { input, rerender } = await render(
      <Form errors={undefined}>
        <TextField label="Email" name="email" />
      </Form>,
    );
    const before = document.activeElement;
    for (const empty of [null, {}]) {
      await rerender(
        <Form errors={empty}>
          <TextField label="Email" name="email" />
        </Form>,
      );
    }
    await rerender(
      <Form errors={{ email: <Note info={makeLoop()} /> }}>
        <TextField label="Email" name="email" />
      </Form>,
    );
    await expect.poll(() => document.activeElement).toBe(input("email"));
    await userEvent.fill(page.getByRole("textbox", { name: "Email" }), "x");
    expect(input("email").getAttribute("aria-invalid")).toBe("false");
    // The comparison gives up on the loop and takes the errors as new, rather than never ending.
    await rerender(
      <Form errors={{ email: <Note info={makeLoop()} /> }}>
        <TextField label="Email" name="email" />
      </Form>,
    );
    expect(input("email").getAttribute("aria-invalid")).toBe("true");
    expect(before).not.toBe(input("email"));
  });

  describe("a new answer and a re-render", () => {
    type Answer = { general?: string; email?: string } | undefined;
    /**
     * React Router's shape: the action's data stays the last answer while the next submit is
     * pending, the page re-renders when the submit starts, and the errors are mapped inline.
     */
    let answer!: (data: Answer) => void;
    function RouterPage({ withAnswer }: { withAnswer: boolean }) {
      const [data, setData] = useState<Answer>();
      const [pending, setPending] = useState(false);
      useEffect(() => {
        answer = (next) => {
          // Each answer is a new object, as each action result is.
          setData(next && { ...next });
          setPending(false);
        };
      }, []);
      return (
        <Form
          errors={withAnswer
            ? formErrors(data, { form: data?.general, email: data?.email })
            : { form: data?.general, email: data?.email }}
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            setPending(true);
          }}
        >
          <TextField label="Email" name="email" defaultValue="a@example.com" />
          <TextField label="Name" name="name" defaultValue="Ari" />
          <button type="submit">{pending ? "Saving" : "Save"}</button>
        </Form>
      );
    }
    const nameInput = () => document.querySelector<HTMLInputElement>('input[name="name"]')!;
    const emailInput = () => document.querySelector<HTMLInputElement>('input[name="email"]')!;

    /** Submits, answers with "taken", and clears the message by editing the email. */
    async function answeredAndCleared() {
      await userEvent.click(page.getByRole("button", { name: "Save" }));
      await act(async () => answer({ email: "That email is taken." }));
      await expect.poll(() => emailInput().getAttribute("aria-invalid")).toBe("true");
      await userEvent.fill(page.getByRole("textbox", { name: "Email", exact: true }), "b@example.com");
      expect(emailInput().getAttribute("aria-invalid")).toBe("false");
    }

    it("keeps a cleared message cleared through the next submit's own re-render, then shows the equal answer and moves focus once when it arrives", async () => {
      await render(<RouterPage withAnswer />);
      await answeredAndCleared();
      nameInput().focus();
      await userEvent.click(page.getByRole("button", { name: "Save" }));
      await expect.element(page.getByRole("button", { name: "Saving" })).toBeVisible();
      // Pending, with the last answer still in place: nothing comes back, and focus stays.
      expect(emailInput().getAttribute("aria-invalid")).toBe("false");
      nameInput().focus();
      // The server answers the second submit with the same refusal.
      await act(async () => answer({ email: "That email is taken." }));
      await expect.poll(() => emailInput().getAttribute("aria-invalid")).toBe("true");
      expect(document.activeElement).toBe(emailInput());
      // Once: a re-render after the answer moves focus nowhere.
      nameInput().focus();
      await userEvent.click(page.getByRole("textbox", { name: "Name", exact: true }));
      expect(document.activeElement).toBe(nameInput());
    });

    it("re-announces an equal form message only when the answer arrives", async () => {
      const { host } = await render(<RouterPage withAnswer />);
      await userEvent.click(page.getByRole("button", { name: "Save" }));
      await act(async () => answer({ general: "The server is down." }));
      const first = host.querySelector('[role="alert"]')!;
      expect(first.textContent).toBe("The server is down.");
      await userEvent.click(page.getByRole("button", { name: "Save" }));
      await expect.element(page.getByRole("button", { name: "Saving" })).toBeVisible();
      // The same element, so nothing is announced at submit time.
      expect(host.querySelector('[role="alert"]')).toBe(first);
      await act(async () => answer({ general: "The server is down." }));
      const second = host.querySelector('[role="alert"]')!;
      expect(second).not.toBe(first);
      expect(second.textContent).toBe("The server is down.");
    });

    it("with a raw record, keeps a cleared message cleared through a submit's stale re-render", async () => {
      await render(<RouterPage withAnswer={false} />);
      await answeredAndCleared();
      nameInput().focus();
      await userEvent.click(page.getByRole("button", { name: "Save" }));
      await expect.element(page.getByRole("button", { name: "Saving" })).toBeVisible();
      expect(emailInput().getAttribute("aria-invalid")).toBe("false");
      expect(document.activeElement).not.toBe(emailInput());
      // A different answer is new by its content.
      await act(async () => answer({ email: "Use your work email." }));
      await expect.poll(() => emailInput().getAttribute("aria-invalid")).toBe("true");
      expect(document.activeElement).toBe(emailInput());
    });

    it("brings back no cleared message when a client check stops the submit and re-renders", async () => {
      function Page() {
        const [data] = useState({ email: "That email is taken." });
        const [clientError, setClientError] = useState<string | undefined>();
        return (
          <Form
            errors={formErrors(data, { email: data.email })}
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              setClientError("Name is too short.");
            }}
          >
            <TextField label="Email" name="email" defaultValue="a@example.com" />
            <TextField label="Name" name="name" defaultValue="A" error={clientError} />
            <button type="submit">Save</button>
          </Form>
        );
      }
      await render(<Page />);
      expect(emailInput().getAttribute("aria-invalid")).toBe("true");
      await userEvent.fill(page.getByRole("textbox", { name: "Email", exact: true }), "b@example.com");
      nameInput().focus();
      await userEvent.click(page.getByRole("button", { name: "Save" }));
      await expect.poll(() => nameInput().getAttribute("aria-invalid")).toBe("true");
      expect(emailInput().getAttribute("aria-invalid")).toBe("false");
      expect(document.activeElement).not.toBe(emailInput());
    });

    it("keeps a cleared message cleared through re-renders that are not a submit", async () => {
      let bump!: () => void;
      function Page() {
        const [count, setCount] = useState(0);
        useEffect(() => {
          bump = () => setCount((value) => value + 1);
        }, []);
        return (
          <Form errors={{ email: "That email is taken." }} data-count={count}>
            <TextField label="Email" name="email" />
          </Form>
        );
      }
      await render(<Page />);
      await userEvent.fill(page.getByRole("textbox", { name: "Email", exact: true }), "x");
      await act(async () => bump());
      await act(async () => bump());
      expect(emailInput().getAttribute("aria-invalid")).toBe("false");
    });

    it("shows errors on a page an action's plain navigation rendered, with no submit handler", async () => {
      // A form posted without JavaScript comes back as a new page: the Form mounts with the answer.
      const { host } = await render(
        <Form action="/subscribe" method="post" errors={{ email: "That email is taken.", form: "The mailing list is closed." }}>
          <TextField label="Email" name="email" />
        </Form>,
      );
      expect(emailInput().getAttribute("aria-invalid")).toBe("true");
      expect(host.querySelector('[role="alert"]')!.textContent).toBe("The mailing list is closed.");
      expect(host.contains(document.activeElement)).toBe(false);
    });
  });

  describe("answer-bearing errors", () => {
    const fields = <>
      <TextField label="Email" name="email" />
      <TextField label="Name" name="name" />
    </>;
    const notes = { email: "Taken.", form: "The server is down." };
    function ClearRequests() {
      const context = useContext(FormErrorsContext)!;
      return <button type="button" onClick={() => {
        context.clear("email");
        context.clear("email");
        context.clear("missing");
      }}>Clear requests</button>;
    }

    it("coalesces duplicate field-context clear requests and ignores a name with no message", async () => {
      const answer = {};
      const node = () => <Form errors={formErrors(answer, notes)}>{fields}<ClearRequests /></Form>;
      const { input, rerender } = await render(node());
      await userEvent.click(page.getByRole("button", { name: "Clear requests" }));
      expect(input("email").getAttribute("aria-invalid")).toBe("false");
      await rerender(node());
      expect(input("email").getAttribute("aria-invalid")).toBe("false");
    });

    it("ignores a field-context clear request when no raw errors have been supplied", async () => {
      const { host, input } = await render(<Form>{fields}<ClearRequests /></Form>);
      await userEvent.click(page.getByRole("button", { name: "Clear requests" }));
      expect(input("email").getAttribute("aria-invalid")).toBe("false");
      expect(host.querySelector('[role="alert"]')).toBeNull();
    });

    it("preserves a clear through omission, empty projections and absent answers, then restores it on the next accepted answer", async () => {
      const answer = {};
      const node = (source: object | undefined, messages: FormErrors) => <Form errors={formErrors(source, messages)}>{fields}</Form>;
      const { input, rerender } = await render(node(answer, notes));
      await userEvent.fill(page.getByRole("textbox", { name: "Email", exact: true }), "x");
      for (const next of [node(answer, { form: "Updated text." }), node(answer, {}), node(undefined, {}), node(answer, notes)]) {
        await rerender(next);
        expect(input("email").getAttribute("aria-invalid")).toBe("false");
      }
      await rerender(node({}, notes));
      expect(input("email").getAttribute("aria-invalid")).toBe("true");
      await expect.poll(() => document.activeElement).toBe(input("email"));
    });

    it("renders new uncleared node props and handlers without restoring a masked error or replacing its alert", async () => {
      const answer = {};
      const before = vi.fn();
      const after = vi.fn();
      const node = (href: string, handler: () => void) => <Form errors={formErrors(answer, {
        email: "Taken.", form: <a href={href} onClick={(event) => { event.preventDefault(); handler(); }}>Help</a>,
      })}>{fields}</Form>;
      const { host, input, rerender } = await render(node("/first", before));
      const first = host.querySelector('[role="alert"]');
      await userEvent.fill(page.getByRole("textbox", { name: "Email", exact: true }), "x");
      input("name").focus();
      await rerender(node("/next", after));
      expect(input("email").getAttribute("aria-invalid")).toBe("false");
      expect(host.querySelector('[role="alert"]')).toBe(first);
      expect(first!.querySelector("a")!.getAttribute("href")).toBe("/next");
      expect(document.activeElement).toBe(input("name"));
      await userEvent.click(page.getByRole("link", { name: "Help" }));
      expect(before).not.toHaveBeenCalled();
      expect(after).toHaveBeenCalledTimes(1);
    });

    it("keeps a cached answer cleared for key zero, including rebuilt sources, and restores once for its next acceptance key", async () => {
      const source = {};
      const node = (answer: object, key: number) => <Form errors={formErrors(answer, notes, { key })}>{fields}</Form>;
      const { host, input, rerender } = await render(node(source, 0));
      const first = host.querySelector('[role="alert"]');
      await userEvent.fill(page.getByRole("textbox", { name: "Email", exact: true }), "x");
      await rerender(node({}, 0));
      expect(input("email").getAttribute("aria-invalid")).toBe("false");
      expect(host.querySelector('[role="alert"]')).toBe(first);
      const focus = vi.spyOn(input("email"), "focus");
      await rerender(node(source, 1));
      expect(input("email").getAttribute("aria-invalid")).toBe("true");
      expect(host.querySelector('[role="alert"]')).not.toBe(first);
      expect(focus).toHaveBeenCalledTimes(1);
    });

    it("seeds representation switches without inventing arrival, losing a clear or moving focus", async () => {
      const answer = {};
      const opaque = () => <Form errors={formErrors(answer, notes)}>{fields}</Form>;
      const { host, input, rerender } = await render(opaque());
      const first = host.querySelector('[role="alert"]');
      await userEvent.fill(page.getByRole("textbox", { name: "Email", exact: true }), "x");
      input("name").focus();
      await rerender(<Form errors={{ ...notes }}>{fields}</Form>);
      expect(input("email").getAttribute("aria-invalid")).toBe("false");
      expect(host.querySelector('[role="alert"]')).toBe(first);
      await rerender(opaque());
      expect(input("email").getAttribute("aria-invalid")).toBe("false");
      expect(host.querySelector('[role="alert"]')).toBe(first);
      expect(document.activeElement).toBe(input("name"));
    });

    it.each([null, undefined])("preserves its mask and focus when switching through an absent raw projection (%s)", async (empty) => {
      const answer = {};
      const opaque = () => <Form errors={formErrors(answer, notes)}>{fields}</Form>;
      const { host, input, rerender } = await render(opaque());
      await userEvent.fill(page.getByRole("textbox", { name: "Email", exact: true }), "x");
      input("name").focus();
      await rerender(<Form errors={empty}>{fields}</Form>);
      expect(input("email").getAttribute("aria-invalid")).toBe("false");
      expect(host.querySelector('[role="alert"]')).toBeNull();
      await rerender(opaque());
      expect(input("email").getAttribute("aria-invalid")).toBe("false");
      expect(document.activeElement).toBe(input("name"));
    });

    it("keeps the first accepted mask through two changes flushed in the same React turn", async () => {
      const { input } = await render(<Form errors={formErrors({}, notes)}>{fields}</Form>);
      await act(() => {
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        for (const value of ["first", "second"]) {
          setValue.call(input("email"), value);
          input("email").dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
      expect(input("email").getAttribute("aria-invalid")).toBe("false");
    });

    it("a keyed null success clears prior errors and never focuses a local-error-only field or creates an empty alert", async () => {
      const { host, input, rerender } = await render(<Form errors={formErrors({}, notes)}>{fields}</Form>);
      input("name").focus();
      await rerender(<Form errors={formErrors(null, { email: undefined, form: null }, { key: "accepted-success" })}>
        <>
          <TextField label="Email" name="email" error="Local check." />
          <TextField label="Name" name="name" />
        </>
      </Form>);
      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(document.activeElement).toBe(input("name"));
    });

    it.each([undefined, { ignored: true }])("drops the removed result prop %s and teaches the complete-errors fix without a second authority", async (result) => {
      const answer = {};
      const node = (projection: FormErrors) => <Form errors={formErrors(answer, projection)} result={result as never}>{fields}</Form>;
      const { host, input, rerender } = await render(node(notes));
      const first = host.querySelector('[role="alert"]');
      await userEvent.fill(page.getByRole("textbox", { name: "Email", exact: true }), "x");
      input("name").focus();
      await rerender(node({ ...notes, form: "Updated presentation." }));
      expect(input("email").getAttribute("aria-invalid")).toBe("false");
      expect(host.querySelector('[role="alert"]')).toBe(first);
      expect(host.querySelector("form")!.hasAttribute("result")).toBe(false);
      expect(document.activeElement).toBe(input("name"));
      expect(warn).toHaveBeenCalledWith("[ouro-ui] Form: result is not a prop. Fix: errors={formErrors(answer, messages)}.");
    });
  });

  it("ignores a change in a field without a form error", async () => {
    const { input } = await render(
      <Form errors={{ email: "That email is taken." }}>
        <TextField label="Name" name="name" />
        <TextField label="Email" name="email" />
        <Field label="Unnamed">
          <FieldControl />
        </Field>
      </Form>,
    );
    // "Name" is also part of "Unnamed": exact, so the lookup finds one field under substring
    // matching too (Vitest 4, Playwright), not only where a name matches exactly by default.
    await userEvent.fill(page.getByRole("textbox", { name: "Name", exact: true }), "Ari");
    await userEvent.fill(page.getByRole("textbox", { name: "Unnamed", exact: true }), "x");
    expect(input("email").getAttribute("aria-invalid")).toBe("true");
  });

  it("checks in the browser with its own onSubmit, as the first example does: the error lands on its field with focus, the same mistake shows again after an edit, and a fixed value saves", async () => {
    const saved = vi.fn();
    function Settings() {
      const [answer, setAnswer] = useState<{ errors: FormErrors }>();
      return (
        <Form
          errors={formErrors(answer, answer?.errors)}
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            const name = String(new FormData(event.currentTarget).get("name"));
            setAnswer({ errors: name === "admin" ? { name: "That name is taken." } : {} });
            if (name !== "admin") saved(name);
          }}
        >
          <TextField label="Display name" name="name" required />
          <button type="submit">Save</button>
        </Form>
      );
    }
    const { input } = await render(<Settings />);
    await userEvent.fill(page.getByRole("textbox", { name: "Display name", exact: true }), "admin");
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await expect.poll(() => document.activeElement).toBe(input("name"));
    expect(input("name").getAttribute("aria-invalid")).toBe("true");
    expect(description(input("name"))).toEqual(["That name is taken."]);
    expect(saved).not.toHaveBeenCalled();
    // The same mistake again, after an edit cleared it: the new submit's answer shows it again, with focus.
    await userEvent.fill(page.getByRole("textbox", { name: "Display name", exact: true }), "admi");
    await expect.poll(() => input("name").getAttribute("aria-invalid")).toBe("false");
    await userEvent.fill(page.getByRole("textbox", { name: "Display name", exact: true }), "admin");
    document.body.focus();
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await expect.poll(() => input("name").getAttribute("aria-invalid")).toBe("true");
    await expect.poll(() => document.activeElement).toBe(input("name"));
    expect(description(input("name"))).toEqual(["That name is taken."]);
    expect(saved).not.toHaveBeenCalled();
    await userEvent.fill(page.getByRole("textbox", { name: "Display name", exact: true }), "Ari");
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await expect.poll(() => saved.mock.calls).toEqual([["Ari"]]);
    await expect.poll(() => input("name").getAttribute("aria-invalid")).toBe("false");
  });

  it("moves focus to the first invalid field when a submit comes back with errors (Review Focus 2)", async () => {
    const sent = vi.fn();
    const { input } = await render(<ActionPage result={{ bio: "Too short.", email: "That email is taken." }} onSent={sent} />);
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    expect(sent).toHaveBeenCalledOnce();
    expect((sent.mock.calls[0]![0] as FormData).get("email")).toBe("ari@example.com");
    // Email comes first in the page, so it gets focus, though the action listed Bio first.
    await expect.poll(() => document.activeElement).toBe(input("email"));
    expect(input("email").getAttribute("aria-invalid")).toBe("true");
    expect(description(input("email"))).toEqual(["We never share it.", "That email is taken."]);
    expect(input("bio").getAttribute("aria-invalid")).toBe("true");
    expect(input("name").getAttribute("aria-invalid")).toBe("false");
  });

  it("leaves focus alone when a submit comes back without errors", async () => {
    await render(<ActionPage result={undefined} />);
    const save = page.getByRole("button", { name: "Save" });
    await userEvent.click(save);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    // No field took focus (WebKit does not focus a clicked button, so focus may be on the page).
    expect(document.activeElement?.matches("input, textarea, [role='alert']")).toBe(false);
    expect(save.element()).toBeTruthy();
  });

  it("does not move focus when the user clears an error while typing", async () => {
    const { input } = await render(<ActionPage result={{ email: "That email is taken.", bio: "Too short." }} />);
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await expect.poll(() => document.activeElement).toBe(input("email"));
    await userEvent.fill(page.getByRole("textbox", { name: "Email" }), "new@example.com");
    expect(document.activeElement).toBe(input("email"));
    expect(input("bio").getAttribute("aria-invalid")).toBe("true");
  });
});

/** A radio group built on Field, as RadioGroup is: each radio takes the field's validity. */
function Sizes({ picked, pickedDisabled = false }: { picked?: string | undefined; pickedDisabled?: boolean }) {
  const field = useField()!;
  return (
    <div role="radiogroup" aria-labelledby={field.labelId}>
      {["Small", "Medium", "Large"].map((size) => (
        <span
          key={size}
          role="radio"
          tabIndex={-1}
          aria-label={size}
          aria-checked={size === picked}
          aria-invalid={field.invalid || undefined}
          aria-disabled={(pickedDisabled && size === picked) || undefined}
        />
      ))}
    </div>
  );
}

describe("Form focus in a radio group", () => {
  it.each([
    ["the first radio when none is picked", undefined, false, "Small"],
    ["the picked radio", "Large", false, "Large"],
    ["the first radio when the picked one is disabled", "Large", true, "Small"],
  ])("moves focus to %s when the group's error arrives", async (_name, picked, pickedDisabled, focused) => {
    const node = (errors: FormErrors | undefined) => (
      <Form errors={errors}>
        <Field label="Size" name="size">
          <Sizes picked={picked} pickedDisabled={pickedDisabled} />
        </Field>
      </Form>
    );
    const { rerender } = await render(node(undefined));
    await rerender(node({ size: "That size is sold out." }));
    await expect.poll(() => document.activeElement?.getAttribute("aria-label")).toBe(focused);
    expect(document.activeElement!.getAttribute("aria-invalid")).toBe("true");
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("Form errors are display-only (review fix round 1, finding 1)", () => {
  it("resubmits after the user fixes a field whose own error prop came from the action", async () => {
    const sent = vi.fn();
    function Page() {
      const [actionData, setActionData] = useState<{ errors?: FormErrors } | undefined>({ errors: { email: "Taken." } });
      return (
        <Form
          method="post"
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            sent(new FormData(event.currentTarget).get("email"));
            setActionData(undefined);
          }}
        >
          <TextField label="Email" name="email" error={actionData?.errors?.email as string | undefined} defaultValue="old@example.com" />
          <button type="submit">Save</button>
        </Form>
      );
    }
    await render(<Page />);
    await userEvent.fill(page.getByRole("textbox", { name: "Email" }), "new@example.com");
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    expect(sent).toHaveBeenCalledWith("new@example.com");
  });

  it("resubmits a TextField after a server error, with the field unchanged", async () => {
    const sent = vi.fn();
    const { input } = await render(<ActionPage result={{ email: "Try again." }} onSent={sent} />);
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await expect.poll(() => input("email").getAttribute("aria-invalid")).toBe("true");
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    expect(sent).toHaveBeenCalledTimes(2);
  });

  it("resubmits a Select after a server error, with the select unchanged", async () => {
    const sent = vi.fn();
    function Page() {
      const [errors, setErrors] = useState<FormErrors | undefined>();
      return (
        <Form
          errors={errors}
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            sent(new FormData(event.currentTarget).get("course"));
            setTimeout(() => setErrors({ course: "That course is full." }));
          }}
        >
          <Select label="Course" name="course" defaultValue="main" options={[{ value: "main", label: "Main" }, { value: "side", label: "Side" }]} />
          <button type="submit">Save</button>
        </Form>
      );
    }
    const { host } = await render(<Page />);
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await expect.poll(() => host.querySelector('[role="combobox"]')!.getAttribute("aria-invalid")).toBe("true");
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    expect(sent.mock.calls).toEqual([["main"], ["main"]]);
  });

  it("still blocks a submit on the browser's own constraints", async () => {
    const sent = vi.fn((event: FormEvent) => event.preventDefault());
    const { input } = await render(
      <Form errors={{ name: "Taken." }} onSubmit={sent}>
        <TextField label="Name" name="name" defaultValue="Ari" />
        <TextField label="Email" name="email" required />
        <button type="submit">Save</button>
      </Form>,
    );
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    expect(sent).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input("email"));
  });
});

describe("Form submits only itself (review fix round 1, finding 2)", () => {
  it("stops its submit event from reaching a Form around it in the React tree", async () => {
    const outer = vi.fn((event: FormEvent) => event.preventDefault());
    const inner = vi.fn((event: FormEvent) => event.preventDefault());
    const { createPortal } = await import("react-dom");
    const target = document.createElement("div");
    document.body.append(target);
    mounted.push(target);
    await render(
      <Form onSubmit={outer}>
        <TextField label="Title" name="title" defaultValue="Soup" />
        {createPortal(
          <Form onSubmit={inner}>
            <TextField label="Qty" name="qty" defaultValue="1" />
            <button type="submit">Save qty</button>
          </Form>,
          target,
        )}
      </Form>,
    );
    await userEvent.click(page.getByRole("button", { name: "Save qty" }));
    expect(inner).toHaveBeenCalledOnce();
    expect(outer).not.toHaveBeenCalled();
  });
});

describe("Form-level messages (review fix round 1, finding 3)", () => {
  it("shows a form error and keys no field claims in an alert at the top of the form", async () => {
    const { host, form } = await render(
      <Form errors={{ form: "The server is down.", emial: "Typo key.", email: "Taken." }}>
        <TextField label="Email" name="email" />
      </Form>,
    );
    const alert = host.querySelector<HTMLElement>('[role="alert"]')!;
    expect(alert).not.toBeNull();
    // First in the DOM, so reading order matches what the eye sees (review fix round 3, ruling 2).
    expect(form.firstElementChild).toBe(alert);
    expect(alert.getBoundingClientRect().bottom).toBeLessThanOrEqual(host.querySelector("input")!.getBoundingClientRect().top);
    await expect.poll(() => alert.textContent).toBe("The server is down.Typo key.");
    // The field's own error shows on the field only.
    expect(alert.textContent).not.toContain("Taken.");
  });

  it("renders no alert for a field's error alone, and an alert holds only the messages that show", async () => {
    const { host, rerender } = await render(
      <Form errors={{ email: "Taken." }}>
        <TextField label="Email" name="email" />
      </Form>,
    );
    // A field's error is its control's description, not an alert.
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(page.getByRole("alert").elements()).toEqual([]);
    await rerender(
      <Form errors={{ email: "Taken.", form: "The server is down." }}>
        <TextField label="Email" name="email" />
      </Form>,
    );
    // The alert opens with the hidden summary; only the form's message shows in it.
    await expect.poll(() => [...host.querySelectorAll('[role="alert"] p')].map((p) => p.textContent)).toEqual(["The server is down."]);
    expect(page.getByRole("alert").elements()).toHaveLength(1);
    await rerender(
      <Form>
        <TextField label="Email" name="email" />
      </Form>,
    );
    expect(page.getByRole("alert").elements()).toEqual([]);
  });

  it("adds the alert to the page with its message already in it, each time an answer arrives, so screen readers announce it", async () => {
    const { form } = await render(<ActionPage result={{ form: "The server is down." }} />);
    const added: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof HTMLElement && node.getAttribute("role") === "alert") added.push(node.textContent);
        }
      }
    });
    observer.observe(form, { childList: true });
    try {
      await userEvent.click(page.getByRole("button", { name: "Save" }));
      await expect.poll(() => added).toEqual(["The server is down."]);
      // The same answer to another submit is a new alert, not a silent one that was already there.
      await userEvent.click(page.getByRole("button", { name: "Save" }));
      await expect.poll(() => added).toEqual(["The server is down.", "The server is down."]);
      expect(page.getByRole("alert").elements()).toHaveLength(1);
    } finally {
      observer.disconnect();
    }
  });

  it("shows a form-level message that is a React node, such as one with a link", async () => {
    await render(
      <Form
        errors={{
          form: (
            <>
              You are signed out. <a href="/login">Sign in</a>
            </>
          ),
          email: [<a key="reset" href="/reset">Reset the password</a>, "Or use another email."],
        }}
      >
        <TextField label="Email" name="email" />
      </Form>,
    );
    await expect.element(page.getByRole("alert")).toHaveTextContent("You are signed out. Sign in");
    await expect.element(page.getByRole("link", { name: "Sign in" })).toBeVisible();
    await expect.element(page.getByRole("textbox", { name: "Email" })).toHaveAccessibleDescription("Reset the password Or use another email.");
  });

  it("focuses the alert when errors arrive and no field has one", async () => {
    const { host } = await render(<ActionPage result={{ form: "The server is down." }} />);
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await expect.poll(() => {
      const alert = host.querySelector('[role="alert"]');
      return alert !== null && document.activeElement === alert;
    }).toBe(true);
  });

  it("lists several form-level messages and shows nothing for an empty one", async () => {
    const { host } = await render(
      <Form errors={{ form: ["The server is down.", "Try again later."], name: "" }}>
        <TextField label="Email" name="email" />
      </Form>,
    );
    await expect.poll(() => host.querySelector('[role="alert"]')!.textContent).toBe("The server is down.Try again later.");
  });

  it("moves focus only when errors arrive that something shows", async () => {
    const { rerender } = await render(
      <Form>
        <TextField label="Email" name="email" />
      </Form>,
    );
    const before = document.activeElement;
    // An empty message shows nowhere, so focus stays.
    await rerender(
      <Form errors={{ email: "" }}>
        <TextField label="Email" name="email" />
      </Form>,
    );
    expect(document.activeElement).toBe(before);
    await rerender(
      <Form errors={undefined}>
        <TextField label="Email" name="email" />
      </Form>,
    );
    expect(document.activeElement).toBe(before);
  });

  it("keeps a name claimed while any field with it remains", async () => {
    function Tags({ both }: { both: boolean }) {
      return (
        <Form errors={{ tag: "Pick a tag." }}>
          <TextField label="Tag" name="tag" />
          {both && <TextField label="Another tag" name="tag" />}
        </Form>
      );
    }
    const { host, rerender } = await render(<Tags both />);
    await rerender(<Tags both={false} />);
    await act(async () => {});
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns in development about a key no field claims, naming the key, the form's fields and both fixes", async () => {
    await render(
      <Form errors={{ general: "The server is down.", form: "Shown at the top." }}>
        <TextField label="Email" name="email" />
        <TextField label="Name" name="name" />
      </Form>,
    );
    await expect.poll(() => warn.mock.calls.length).toBe(1);
    expect(warn).toHaveBeenCalledWith(
      '[ouro-ui] Form: errors has the key "general", but the form\'s fields are named email, name, so the message shows at the top of the form. ' +
        'Fix: a message about the whole form goes under the "form" key: errors={{ form: errors.general, email: errors.email, name: errors.name }}; ' +
        "one that belongs to another form is left out: errors={{ email: errors.email, name: errors.name }}.",
    );
  });

  it("follows its own fix: an object mapped key by key shows the message once and warns about nothing, whatever is missing", async () => {
    const answers: (Record<string, string | null | undefined> | undefined)[] = [undefined, { general: "The server is down." }, { email: "That email is taken.", name: null }];
    function Mapped({ answer }: { answer: Record<string, string | null | undefined> | undefined }) {
      return (
        <Form errors={{ form: answer?.general, email: answer?.email, name: answer?.name }}>
          <TextField label="Email" name="email" />
          <TextField label="Name" name="name" />
        </Form>
      );
    }
    const { rerender, host, input } = await render(<Mapped answer={answers[0]} />);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(input("email").getAttribute("aria-invalid")).toBe("false");
    await rerender(<Mapped answer={answers[1]} />);
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("The server is down.");
    await rerender(<Mapped answer={answers[2]} />);
    await expect.poll(() => host.querySelector('[role="alert"]')?.textContent).toBe("Couldn't save: 1 problem. Email: That email is taken.");
    expect(input("email").getAttribute("aria-invalid")).toBe("true");
    expect(input("name").getAttribute("aria-invalid")).toBe("false");
    expect(warn).not.toHaveBeenCalled();
  });

  it("says nothing about a key no field claims while it holds no message", async () => {
    await render(
      <Form errors={{ general: undefined, other: null, empty: "", none: [] }}>
        <TextField label="Email" name="email" />
      </Form>,
    );
    await expect.element(page.getByRole("textbox", { name: "Email", exact: true })).toBeInTheDocument();
    expect(warn).not.toHaveBeenCalled();
  });

  it("leaves focus where the browser put it when the page loads with errors", async () => {
    const { input, host } = await render(
      <Form errors={{ email: "That email is taken.", form: "The server is down." }}>
        <TextField label="Email" name="email" />
      </Form>,
    );
    await expect.poll(() => input("email").getAttribute("aria-invalid")).toBe("true");
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("The server is down.");
    expect(host.contains(document.activeElement)).toBe(false);
  });

  it("quotes a key or field name that is not a plain property name in the warning's fix", async () => {
    await render(
      <Form errors={{ "first name": "Required." }}>
        <TextField label="Last name" name="last-name" />
      </Form>,
    );
    await expect.poll(() => warn.mock.calls.length).toBe(1);
    expect(warn).toHaveBeenCalledWith(
      '[ouro-ui] Form: errors has the key "first name", but the form\'s fields are named last-name, so the message shows at the top of the form. ' +
        'Fix: a message about the whole form goes under the "form" key: errors={{ form: errors["first name"], "last-name": errors["last-name"] }}; ' +
        'one that belongs to another form is left out: errors={{ "last-name": errors["last-name"] }}.',
    );
  });

  it("warns about a key no field claims in a form with no named field", async () => {
    await render(
      <Form errors={{ general: "The server is down." }}>
        <button type="submit">Log out</button>
      </Form>,
    );
    await expect.poll(() => warn.mock.calls.length).toBe(1);
    expect(warn).toHaveBeenCalledWith(
      '[ouro-ui] Form: errors has the key "general", but the form has no named field, so the message shows at the top of the form. ' +
        'Fix: a message about the whole form goes under the "form" key: errors={{ form: errors.general }}.',
    );
  });

  it("puts the form error in the server HTML", () => {
    const html = renderToString(
      <Form errors={{ form: "The server is down." }}>
        <TextField label="Email" name="email" />
      </Form>,
    );
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.querySelector('[role="alert"]')!.textContent).toBe("The server is down.");
  });
});

describe("Form-level messages before and after hydration (review fix round 4)", () => {
  // The server and the first client render show only the `form` key at the top; keys no
  // mounted field claims join it after hydration. So nothing shows twice, and the alert
  // never claims a message that a field renders.
  const Ctx = createContext(0);
  function Section({ children }: { children: ReactNode }) {
    return (
      <div>
        <TextField label="Email" name="email" />
        {children}
      </div>
    );
  }
  function AddressFields({ name }: { name: string }) {
    return <TextField label="Street" name={`${name}.street`} />;
  }
  /** A panel that is closed, so its children are written but not rendered. */
  function Closed({ children }: { children: ReactNode }) {
    const open = false;
    return open ? children : null;
  }
  const shapes: [string, FormErrors, ReactNode, string[]][] = [
    [
      "S1 a component with children that renders its own field",
      { email: "Email err", form: "Top" },
      <Section key="s1">
        <TextField label="Name" name="name" />
      </Section>,
      [],
    ],
    [
      "S2 a function child",
      { email: "Email err", form: "Top" },
      <Ctx.Consumer key="s2">{() => <TextField label="Email" name="email" />}</Ctx.Consumer>,
      [],
    ],
    ["S3 a component with a name that renders other fields", { "ship.street": "Street err", form: "Top" }, <AddressFields key="s3" name="ship" />, []],
    [
      "S4 a field written but not rendered",
      { x: "X err", form: "Top" },
      <Closed key="s4">
        <TextField label="X" name="x" />
      </Closed>,
      ["X err"],
    ],
    [
      "S5 a childless component next to the fields, with a typo key",
      { emial: "Typo err", form: "Top" },
      <div key="s5">
        <TextField label="Email" name="email" />
        <hr />
      </div>,
      ["Typo err"],
    ],
    [
      "S6 a named element that is not a field",
      { intent: "Bad intent", form: "Top" },
      <button key="s6" type="submit" name="intent" value="save">
        Save
      </button>,
      ["Bad intent"],
    ],
  ];
  const count = (text: string, message: string) => text.split(message).length - 1;

  describe.each(shapes)("%s", (_name, errors, children, unclaimed) => {
    const node = <Form errors={errors}>{children}</Form>;
    const fieldMessages = Object.entries(errors)
      .filter(([key]) => key !== "form")
      .map(([, message]) => message as string)
      .filter((message) => !unclaimed.includes(message));

    it("shows only the form key at the top of the server HTML, and nothing twice", () => {
      const doc = new DOMParser().parseFromString(renderToString(node), "text/html");
      const alert = doc.querySelector("form")!.firstElementChild!;
      expect(alert.getAttribute("role")).toBe("alert");
      expect([...alert.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["Top"]);
      for (const message of Object.values(errors) as string[]) expect(count(doc.body.textContent!, message)).toBeLessThanOrEqual(1);
      for (const message of fieldMessages) expect(count(doc.body.textContent!, message)).toBe(1);
    });

    it("hydrates with no mismatch, then shows every error exactly once", async () => {
      const host = document.createElement("div");
      host.innerHTML = renderToString(node);
      document.body.append(host);
      mounted.push(host);
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const recoverable = vi.fn();
      let root!: Root;
      await act(async () => {
        root = hydrateRoot(host, node, { onRecoverableError: recoverable });
      });
      roots.push(root);
      expect(recoverable).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
      const alert = host.querySelector('[role="alert"]')!;
      await expect.poll(() => [...alert.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["Top", ...unclaimed]);
      for (const message of Object.values(errors) as string[]) expect(count(host.textContent!, message)).toBe(1);
    });
  });
});

describe("Form error summary", () => {
  const taken = "That email is taken.";
  const summaryOf = (host: Element) => host.querySelector('[role="alert"] > span')?.textContent;
  /** Focuses another field before submitting, so focus only moves when the answer arrives, in every browser. */
  async function submit(from: HTMLInputElement) {
    from.focus();
    await userEvent.click(page.getByRole("button", { name: "Save" }));
  }

  it("opens the alert two frames after focus moves to the field, so the summary is announced after the field", async () => {
    const announcements = watchAnnouncements();
    try {
      const { host, input } = await render(<ActionPage result={{ email: taken }} />);
      const alertShown = () => host.querySelector('[role="alert"]') !== null;
      // Each step is what the page shows when focus lands on the field, then one and two frames later.
      // Frame callbacks run in the order they were requested: this one's first, then the form's.
      const seen: string[] = [];
      input("email").addEventListener("focus", () => {
        seen.push(`focus: ${alertShown()}`);
        requestAnimationFrame(() => {
          seen.push(`frame 1: ${alertShown()}`);
          requestAnimationFrame(() => seen.push(`frame 2: ${alertShown()}`));
        });
      });
      await submit(input("name"));
      await expect.poll(() => announcements.count(`Couldn't save: 1 problem. Email: ${taken}`)).toBe(1);
      expect(document.activeElement).toBe(input("email"));
      expect(seen).toEqual(["focus: false", "frame 1: false", "frame 2: false"]);
      expect(summaryOf(host)).toBe(`Couldn't save: 1 problem. Email: ${taken}`);
    } finally {
      announcements.stop();
    }
  });

  it("says how many problems there are, and the first in page order, once per submit", async () => {
    const announcements = watchAnnouncements();
    try {
      const { host, input } = await render(<ActionPage result={{ email: taken }} />);
      const fieldTop = input("email").getBoundingClientRect().top;
      await submit(input("name"));
      await expect.poll(() => announcements.count(`Couldn't save: 1 problem. Email: ${taken}`)).toBe(1);
      await expect.poll(() => document.activeElement).toBe(input("email"));
      expect(summaryOf(host)).toBe(`Couldn't save: 1 problem. Email: ${taken}`);
      // Hidden from sight: it takes no space, so the fields do not move, and the alert stays out of the tab order.
      const style = getComputedStyle(host.querySelector('[role="alert"] > span')!);
      expect(style.position).toBe("absolute");
      expect(style.width).toBe("1px");
      expect(input("email").getBoundingClientRect().top).toBe(fieldTop);
      expect(host.querySelector('[role="alert"]')!.getAttribute("tabindex")).toBe("-1");
      expect(announcements.count(`Couldn't save: 1 problem. Email: ${taken}`)).toBe(1);
    } finally {
      announcements.stop();
    }
  });

  it("counts several problems and reads the first in page order, not the order the action lists them", async () => {
    const { host, input } = await render(<ActionPage result={{ bio: "Too short.", email: taken }} />);
    await submit(input("name"));
    await expect.poll(() => document.activeElement).toBe(input("email"));
    await expect.poll(() => summaryOf(host)).toBe(`Couldn't save: 2 problems. Email: ${taken}`);
  });

  it("does not announce an unchanged summary again, but announces a changed one", async () => {
    const announcements = watchAnnouncements();
    try {
      const { host, input, rerender } = await render(<ActionPage result={{ email: taken }} />);
      await submit(input("name"));
      await expect.poll(() => announcements.count(`Couldn't save: 1 problem. Email: ${taken}`)).toBe(1);
      await expect.poll(() => document.activeElement).toBe(input("email"));
      const first = host.querySelector('[role="alert"]');
      // The same refusal again: focus moves to the field, and the alert is the same element, nothing new is announced.
      await submit(input("name"));
      await expect.poll(() => document.activeElement).toBe(input("email"));
      expect(host.querySelector('[role="alert"]')).toBe(first);
      expect(announcements.count(`Couldn't save: 1 problem. Email: ${taken}`)).toBe(1);
      await rerender(<ActionPage result={{ email: "Another email is taken." }} />);
      await submit(input("name"));
      await expect.poll(() => announcements.count("Couldn't save: 1 problem. Email: Another email is taken.")).toBe(1);
      expect(host.querySelector('[role="alert"]')).not.toBe(first);
    } finally {
      announcements.stop();
    }
  });

  it("announces the same error again once the user has changed the field", async () => {
    const announcements = watchAnnouncements();
    try {
      const { host, input } = await render(<ActionPage result={{ email: taken }} />);
      await submit(input("name"));
      await expect.poll(() => announcements.count(`Couldn't save: 1 problem. Email: ${taken}`)).toBe(1);
      // Fixing the field takes its problem, and the summary, away.
      await userEvent.fill(page.getByRole("textbox", { name: "Email", exact: true }), "new@example.com");
      expect(host.querySelector('[role="alert"]')).toBeNull();
      await submit(input("name"));
      await expect.poll(() => announcements.count(`Couldn't save: 1 problem. Email: ${taken}`)).toBe(2);
    } finally {
      announcements.stop();
    }
  });

  it("has no summary on a page that loads with errors, so nothing is announced or focused", async () => {
    const announcements = watchAnnouncements();
    try {
      const { host, input } = await render(
        <Form errors={{ email: taken, form: "The server is down." }}>
          <TextField label="Email" name="email" />
        </Form>,
      );
      await act(async () => {});
      expect(summaryOf(host)).toBeUndefined();
      expect(host.querySelector('[role="alert"]')!.textContent).toBe("The server is down.");
      expect(announcements.matching("Couldn't save")).toEqual([]);
      expect(document.activeElement).not.toBe(input("email"));
    } finally {
      announcements.stop();
    }
  });

  it("shows a message at the top at once and focuses it, when the answer that replaces a field's error has no field to focus", async () => {
    const layout = (errors: FormErrors | undefined) => (
      <Form errors={errors}>
        <TextField label="Email" name="email" />
      </Form>
    );
    const { host, rerender, input } = await render(layout(undefined));
    await rerender(layout({ email: taken }));
    await expect.poll(() => summaryOf(host)).toBe(`Couldn't save: 1 problem. Email: ${taken}`);
    await rerender(layout({ form: "The server is down." }));
    // No field has an error now, so the message at the top is the alert: it is in the page, and focused, with no wait.
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("The server is down.");
    await expect.poll(() => document.activeElement).toBe(host.querySelector('[role="alert"]'));
    expect(input("email").getAttribute("aria-invalid")).toBe("false");
  });

  it("translates the summary through errorSummary, with the count, label and message", async () => {
    const translate = vi.fn((count: number, first: { label: string | undefined; message: string }) => `No se pudo guardar: ${count}. ${first.label}: ${first.message}`);
    const { host, input } = await render(<ActionPage result={{ email: taken }} errorSummary={translate} />);
    await submit(input("name"));
    await expect.poll(() => summaryOf(host)).toBe(`No se pudo guardar: 1. Email: ${taken}`);
    expect(translate).toHaveBeenCalledWith(1, { label: "Email", message: taken });
  });

  it("counts a message at the top of the form as one problem, and shows it as well", async () => {
    const { host, input } = await render(<ActionPage result={{ form: "The server is down.", email: taken }} />);
    await submit(input("name"));
    await expect.poll(() => summaryOf(host)).toBe(`Couldn't save: 2 problems. Email: ${taken}`);
    const alert = host.querySelector<HTMLElement>('[role="alert"]')!;
    expect([...alert.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["The server is down."]);
    // The summary comes first in the alert, before the message it counts.
    expect(alert.firstElementChild).toBe(alert.querySelector(":scope > span"));
    // The message shows, so the alert takes its height; it stays out of the tab order.
    expect(alert.getBoundingClientRect().height).toBeGreaterThan(1);
    expect(alert.getAttribute("tabindex")).toBe("-1");
  });

  it("counts a radio group once and names it by its legend", async () => {
    function Choices() {
      const field = useField()!;
      return (
        <div role="radiogroup" aria-labelledby={field.labelId}>
          {["Small", "Medium", "Large"].map((size) => (
            <span
              key={size}
              role="radio"
              tabIndex={-1}
              aria-label={size}
              aria-checked={false}
              aria-invalid={field.invalid || undefined}
              aria-describedby={field.describedBy}
            />
          ))}
        </div>
      );
    }
    const node = (errors: FormErrors | undefined) => (
      <Form errors={errors}>
        <Field label="Size" name="size">
          <Choices />
        </Field>
      </Form>
    );
    const { host, rerender } = await render(node(undefined));
    await rerender(node({ size: "That size is sold out." }));
    await expect.poll(() => summaryOf(host)).toBe("Couldn't save: 1 problem. Size: That size is sold out.");
    await expect.poll(() => document.activeElement?.getAttribute("aria-label")).toBe("Small");
  });

  it("reads a field's first message when it lists several", async () => {
    const { host, rerender } = await render(
      <Form errors={undefined}>
        <TextField label="Email" name="email" />
      </Form>,
    );
    await rerender(
      <Form errors={{ email: ["That email is taken.", "It is too long."] }}>
        <TextField label="Email" name="email" />
      </Form>,
    );
    await expect.poll(() => summaryOf(host)).toBe(`Couldn't save: 1 problem. Email: ${taken}`);
  });

  it("names a first field with no label by its message alone", async () => {
    const { host, rerender } = await render(
      <Form errors={undefined}>
        <TextField label="" hideLabel name="code" />
      </Form>,
    );
    await rerender(
      <Form errors={{ code: "That code has expired." }}>
        <TextField label="" hideLabel name="code" />
      </Form>,
    );
    await expect.poll(() => summaryOf(host)).toBe("Couldn't save: 1 problem. That code has expired.");
  });

  it("says only how many problems there are when the first field has neither a label nor a message", async () => {
    const layout = (errors: FormErrors | undefined) => (
      <Form errors={errors}>
        <span aria-invalid="true" tabIndex={-1} />
        <input name="pin" aria-invalid="true" />
        <TextField label="Code" name="code" />
      </Form>
    );
    const { host, rerender } = await render(layout(undefined));
    await rerender(layout({ code: "That code has expired." }));
    await expect.poll(() => summaryOf(host)).toBe("Couldn't save: 3 problems.");
    await expect.poll(() => document.activeElement).toBe(host.querySelector("span[aria-invalid]"));
  });

  it("leaves a disabled field out of the count and the first, as focus does", async () => {
    const layout = (errors: FormErrors | undefined) => (
      <Form errors={errors}>
        <TextField label="Code" name="code" disabled />
        <TextField label="Email" name="email" />
      </Form>
    );
    const { host, input, rerender } = await render(layout(undefined));
    await rerender(layout({ code: "That code has expired.", email: taken }));
    await expect.poll(() => summaryOf(host)).toBe(`Couldn't save: 1 problem. Email: ${taken}`);
    await expect.poll(() => document.activeElement).toBe(input("email"));
  });

  it("has no summary and no alert when the only field with an error cannot take focus", async () => {
    const layout = (errors: FormErrors | undefined) => (
      <Form errors={errors}>
        <TextField label="Code" name="code" disabled />
        <TextField label="Email" name="email" />
      </Form>
    );
    const { host, rerender } = await render(layout(undefined));
    await rerender(layout({ code: "That code has expired." }));
    // The disabled field shows its error, so the answer has arrived; nothing is announced or focused.
    await expect.poll(() => host.textContent).toContain("That code has expired.");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).not.toBe(host.querySelector('input[name="code"]'));
  });

  it("reads a field whose input has no <label> as having none", async () => {
    const layout = (errors: FormErrors | undefined) => (
      <Form errors={errors}>
        <input name="pin" aria-invalid="true" aria-describedby="pin-error" />
        <p id="pin-error">Bad pin.</p>
        <TextField label="Code" name="code" />
      </Form>
    );
    const { host, rerender } = await render(layout(undefined));
    await rerender(layout({ code: "That code has expired." }));
    await expect.poll(() => summaryOf(host)).toBe("Couldn't save: 2 problems. Bad pin.");
  });

  it("names a field by the labels its aria-labelledby lists that exist, in order", async () => {
    const layout = (errors: FormErrors | undefined) => (
      <Form errors={errors}>
        <span id="legend-a">Size</span>
        <span id="legend-b">Choose one</span>
        <input name="size" aria-invalid="true" aria-labelledby="legend-a gone legend-b" aria-describedby="size-error" />
        <p id="size-error">Too big.</p>
      </Form>
    );
    const { host, rerender } = await render(layout(undefined));
    // The top message counts too, so two problems: the field and the message at the top.
    await rerender(layout({ size: "Too big." }));
    await expect.poll(() => summaryOf(host)).toBe("Couldn't save: 2 problems. Size Choose one: Too big.");
  });

  it("reads a label of only spaces as none", async () => {
    const layout = (errors: FormErrors | undefined) => (
      <Form errors={errors}>
        <span id="blank">{" "}</span>
        <input name="size" aria-invalid="true" aria-labelledby="blank" aria-describedby="size-error" />
        <p id="size-error">Too big.</p>
      </Form>
    );
    const { host, rerender } = await render(layout(undefined));
    await rerender(layout({ size: "Too big." }));
    await expect.poll(() => summaryOf(host)).toBe("Couldn't save: 2 problems. Too big.");
  });

  it("trims the space around a message", async () => {
    const layout = (errors: FormErrors | undefined) => (
      <Form errors={errors}>
        <TextField label="Email" name="email" />
      </Form>
    );
    const { host, rerender } = await render(layout(undefined));
    await rerender(layout({ email: `  ${taken}  ` }));
    await expect.poll(() => summaryOf(host)).toBe(`Couldn't save: 1 problem. Email: ${taken}`);
  });

  it("inserts the alert once for a message that follows an answer with nothing to show", async () => {
    const added: string[] = [];
    const layout = (errors: FormErrors | undefined) => (
      <Form errors={errors}>
        <TextField label="Email" name="email" />
      </Form>
    );
    const { form, rerender } = await render(layout({ email: taken }));
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof HTMLElement && node.getAttribute("role") === "alert") added.push(node.textContent);
        }
      }
    });
    observer.observe(form, { childList: true });
    try {
      // An answer that leaves nothing to show, then one whose message shows: one insertion, with its text.
      await rerender(layout({ email: undefined }));
      await rerender(layout({ email: undefined, form: "The server is down." }));
      await expect.poll(() => added).toEqual(["The server is down."]);
    } finally {
      observer.disconnect();
    }
  });

  it("inserts a new alert for each answer that shows only a message at the top, even when it repeats", async () => {    const announcements = watchAnnouncements();
    try {
      const { host, input } = await render(<ActionPage result={{ form: "The server is down." }} />);
      await submit(input("name"));
      await expect.poll(() => announcements.count("The server is down.")).toBe(1);
      const first = host.querySelector('[role="alert"]');
      await submit(input("name"));
      await expect.poll(() => announcements.count("The server is down.")).toBe(2);
      expect(host.querySelector('[role="alert"]')).not.toBe(first);
    } finally {
      announcements.stop();
    }
  });

  it("gives a field whose aria-describedby names no element a summary with its count and no message", async () => {
    function Page() {
      const [answer, setAnswer] = useState<{ errors: FormErrors }>();
      return (
        <Form
          method="post"
          errors={formErrors(answer, answer?.errors)}
          onSubmit={(event) => {
            event.preventDefault();
            setTimeout(() => setAnswer({ errors: { form: "The server is down." } }));
          }}
        >
          <label>
            Email
            <input name="email" aria-invalid="true" aria-describedby="nowhere" />
          </label>
          <button type="submit">Save</button>
        </Form>
      );
    }
    const { host } = await render(<Page />);
    const field = host.querySelector<HTMLInputElement>('input[name="email"]')!;
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    // The field counts as one problem, and the message at the top as the other; the field's message cannot be read.
    await expect.poll(() => summaryOf(host)).toBe("Couldn't save: 2 problems.");
    await expect.poll(() => document.activeElement).toBe(field);
  });
});

describe("Form development messages", () => {
  it("names errors when an app passes validationErrors", async () => {
    const props = { validationErrors: { email: "Taken." } } as unknown as Parameters<typeof Form>[0];
    const { form } = await render(
      <Form {...props}>
        <TextField label="Email" name="email" />
      </Form>,
    );
    expect(warn).toHaveBeenCalledWith("[ouro-ui] Form: validationErrors is not a prop. Fix: <Form errors={actionData?.errors}>.");
    expect(form.hasAttribute("validationerrors")).toBe(false);
  });

  it("warns for an appearance class", async () => {
    await render(
      <Form className="bg-muted">
        <TextField label="Email" name="email" />
      </Form>,
    );
    expect(warn).toHaveBeenCalledWith(
      '[ouro-ui] Form: "bg-muted" sets appearance, and className is for layout only. Fix: style fields in your theme (--input, --ring, --radius).',
    );
  });
});

describe("Form server rendering", () => {
  it("links a form error to its control in the server HTML (task 1 review, finding 1)", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = renderToString(
      <Form errors={{ email: "Taken." }}>
        <TextField label="Email" name="email" description="We never share it." />
        <TextField label="Name" name="name" />
      </Form>,
    );
    const doc = new DOMParser().parseFromString(html, "text/html");
    const email = doc.querySelector<HTMLInputElement>('input[name="email"]')!;
    expect(email.getAttribute("aria-invalid")).toBe("true");
    const ids = describedBy(email);
    expect(ids.map((id) => doc.getElementById(id)?.textContent)).toEqual(["We never share it.", "Taken."]);
    expect(ids[1]).toMatch(/-error$/);
    const name = doc.querySelector<HTMLInputElement>('input[name="name"]')!;
    expect(name.getAttribute("aria-invalid")).toBe("false");
    expect(name.hasAttribute("aria-describedby")).toBe(false);
    expect(error).not.toHaveBeenCalled();
  });

  it("hydrates a form with errors with the same ids and no hydration warning", async () => {
    const node = (
      <Form errors={{ email: "Taken." }}>
        <TextField label="Email" name="email" description="We never share it." />
      </Form>
    );
    const host = document.createElement("div");
    host.innerHTML = renderToString(node);
    document.body.append(host);
    mounted.push(host);
    const snapshot = () =>
      [...host.querySelectorAll("input, label, p, div")].map((el) => [el.id, el.getAttribute("for"), el.getAttribute("aria-describedby")]);
    const before = snapshot();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const recoverable = vi.fn();
    let root!: Root;
    await act(async () => {
      root = hydrateRoot(host, node, { onRecoverableError: recoverable });
    });
    roots.push(root);
    expect(snapshot()).toEqual(before);
    expect(recoverable).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});
