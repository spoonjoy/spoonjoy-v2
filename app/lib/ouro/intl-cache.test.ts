import { describe, expect, it, vi } from "vitest";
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

  it("rebuilds implicit-timezone formatters when the ambient timezone offset or TZ changes, and keeps explicit timeZone cached without reading offsets", () => {
    const host = globalThis as unknown as { process?: { env?: Record<string, string | undefined> } };
    const hadProcess = Object.prototype.hasOwnProperty.call(host, "process");
    const savedProcess = host.process;
    const setProcess = (value: { env?: Record<string, string | undefined> } | undefined) => {
      Object.defineProperty(host, "process", { configurable: true, writable: true, value });
    };
    const jan = Date.UTC(2026, 0, 1);
    const jul = Date.UTC(2026, 6, 1);
    let offsets: [number, number] = [0, 0];
    const spy = vi.spyOn(Date.prototype, "getTimezoneOffset").mockImplementation(function (this: Date) {
      return this.getTime() === jan ? offsets[0] : this.getTime() === jul ? offsets[1] : 0;
    });
    try {
      setProcess(undefined);
      const utc = dateFormatter("en-US", { month: "short", year: "numeric", timeZone: undefined });
      expect(dateFormatter("en-US", { month: "short", year: "numeric" })).toBe(utc);

      // Summer-only offset change (e.g. UTC -> Europe/London) reads the July anchor.
      offsets = [0, -60];
      const london = dateFormatter("en-US", { month: "short", year: "numeric" });
      expect(london).not.toBe(utc);

      // Winter-only offset change reads the January anchor.
      offsets = [480, -60];
      expect(dateFormatter("en-US", { month: "short", year: "numeric" })).not.toBe(london);

      // Distinct Jan/Jul pairs whose concatenated digits match stay separate.
      offsets = [1, 23];
      const pairA = dateFormatter("en-US", { hour: "numeric" });
      offsets = [12, 3];
      expect(dateFormatter("en-US", { hour: "numeric" })).not.toBe(pairA);

      // process without env and an empty TZ string both normalize to the same empty fallback as absent process.
      offsets = [0, 0];
      setProcess({});
      const noEnv = dateFormatter("en-US", { month: "short", year: "numeric" });
      expect(noEnv).toBe(utc);
      setProcess({ env: { TZ: "" } });
      expect(dateFormatter("en-US", { month: "short", year: "numeric" })).toBe(utc);

      // Changing process.env.TZ busts the cache even if offsets match, and stays separate from the Jul offset digits.
      setProcess({ env: { TZ: "America/Los_Angeles" } });
      const la = dateFormatter("en-US", { month: "short", year: "numeric" });
      expect(la).not.toBe(noEnv);
      setProcess({ env: { TZ: "America/New_York" } });
      expect(dateFormatter("en-US", { month: "short", year: "numeric" })).not.toBe(la);

      offsets = [0, 1];
      setProcess({ env: { TZ: "2" } });
      const boundaryA = dateFormatter("en-US", { minute: "numeric" });
      offsets = [0, 12];
      setProcess({ env: { TZ: "" } });
      expect(dateFormatter("en-US", { minute: "numeric" })).not.toBe(boundaryA);

      // Explicit timeZone skips offset reads and keeps the same cached formatter across ambient changes.
      spy.mockClear();
      offsets = [0, 0];
      setProcess({ env: { TZ: "UTC" } });
      const explicit = dateFormatter("en-US", { dateStyle: "medium", timeZone: "UTC" });
      offsets = [480, 420];
      setProcess({ env: { TZ: "America/Los_Angeles" } });
      expect(dateFormatter("en-US", { dateStyle: "medium", timeZone: "UTC" })).toBe(explicit);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      if (hadProcess) Object.defineProperty(host, "process", { configurable: true, writable: true, value: savedProcess });
      else delete host.process;
    }
  });
});
