import { describe, expect, it } from "vitest";
import { dateFormatter, relativeFormatter } from "~/lib/ouro/intl-cache";

describe("dateFormatter", () => {
  it("builds one formatter for a locale and options, and another when either differs", () => {
    const options = { hour: "numeric" } as const;
    expect(dateFormatter("en-US", options)).toBe(dateFormatter("en-US", { hour: "numeric" }));
    expect(dateFormatter("en-US", options)).not.toBe(dateFormatter("de-DE", options));
    expect(dateFormatter("en-US", options)).not.toBe(dateFormatter("en-US", { minute: "numeric" }));
    expect(dateFormatter(["en-US", "de"], options)).toBe(dateFormatter(["en-US", "de"], options));
    expect(dateFormatter(["en-US", "de"], options)).not.toBe(dateFormatter(["en-US"], options));
    expect(dateFormatter(undefined)).toBe(dateFormatter(undefined, undefined));
    expect(dateFormatter(new Intl.Locale("fr"), options)).toBe(dateFormatter("fr", options));
  });

  it("writes what a new formatter would", () => {
    const date = new Date(Date.UTC(2026, 5, 1, 13, 5));
    const options = { hour: "numeric", minute: "2-digit", timeZone: "UTC" } as const;
    expect(dateFormatter("en-US", options).format(date)).toBe(new Intl.DateTimeFormat("en-US", options).format(date));
  });

  it("keeps a bounded number, building afresh once past it", () => {
    const first = dateFormatter("en-x-0");
    expect(dateFormatter("en-x-0")).toBe(first);
    for (let at = 1; at <= 70; at++) dateFormatter(`en-x-${at}`);
    expect(dateFormatter("en-x-0")).not.toBe(first);
  });
});

describe("relativeFormatter", () => {
  it("builds one formatter for a locale and options, and another when either differs", () => {
    expect(relativeFormatter("en-US", { numeric: "auto" })).toBe(relativeFormatter("en-US", { numeric: "auto" }));
    expect(relativeFormatter("en-US", { numeric: "auto" })).not.toBe(relativeFormatter("en-US", { numeric: "always" }));
    expect(relativeFormatter("en-US", { numeric: "auto" })).not.toBe(relativeFormatter("de-DE", { numeric: "auto" }));
    expect(relativeFormatter(undefined)).toBe(relativeFormatter(undefined));
    expect(relativeFormatter("en-US", { numeric: "auto" }).format(-1, "day")).toBe("yesterday");
  });

  it("keeps a bounded number, building afresh once past it", () => {
    const first = relativeFormatter("en-x-0");
    expect(relativeFormatter("en-x-0")).toBe(first);
    for (let at = 1; at <= 70; at++) relativeFormatter(`en-x-${at}`);
    expect(relativeFormatter("en-x-0")).not.toBe(first);
  });
});

let serial = 0;
/** Fills `make` until a sentinel is rebuilt, which leaves its cache holding exactly the new fresh key and the sentinel. */
function emptied(make: (locale: string) => object): { sentinel: object; fresh: () => string } {
  const fresh = () => `en-x-b${serial++}`;
  let sentinel = make("en-x-sentinel");
  for (let at = 0; at < 70; at++) {
    make(fresh());
    const again = make("en-x-sentinel");
    if (again !== sentinel) {
      sentinel = again;
      break;
    }
  }
  return { sentinel, fresh };
}

describe("the bound", () => {
  it.each([
    ["dateFormatter", dateFormatter],
    ["relativeFormatter", relativeFormatter],
  ])("%s keeps sixty-four and starts again on the sixty-fifth", (_name, make) => {
    const { sentinel, fresh } = emptied(make);
    for (let at = 0; at < 62; at++) make(fresh());
    expect(make("en-x-sentinel")).toBe(sentinel);
    make(fresh());
    expect(make("en-x-sentinel")).not.toBe(sentinel);
  });
});

describe("the key", () => {
  it("tells language lists apart whose joined letters match", () => {
    expect(dateFormatter(["en-x-a", "en"])).not.toBe(dateFormatter(["en-x-aen"]));
    expect(relativeFormatter(["en-x-a", "en"])).not.toBe(relativeFormatter(["en-x-aen"]));
  });

  it("keeps no language apart from the language tag undefined", () => {
    expect(dateFormatter(undefined)).not.toBe(dateFormatter("und"));
    expect(dateFormatter(undefined)).toBe(dateFormatter(undefined));
  });
});
