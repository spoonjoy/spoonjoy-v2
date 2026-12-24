import { describe, expect, it } from "vitest";
import { parseDateTime } from "~/lib/date-time";

describe("parseDateTime", () => {
  it("reads an RFC 3339 date-time in any of its forms as its instant", () => {
    expect(parseDateTime("2026-02-01T12:30:00Z")?.toISOString()).toBe("2026-02-01T12:30:00.000Z");
    expect(parseDateTime("2026-02-01T04:30:00-08:00")?.toISOString()).toBe("2026-02-01T12:30:00.000Z");
    expect(parseDateTime("2026-02-01T12:30:00.123456Z")?.toISOString()).toBe("2026-02-01T12:30:00.123Z");
  });

  it("names no instant for a day off the calendar, a time out of range, a missing zone or another form", () => {
    for (const value of ["2026-02-30T12:30:00Z", "2026-02-01T25:30:00Z", "2026-02-01T12:30:00", "2026-02-01", "Feb 1, 2026 12:30:00Z"]) {
      expect(parseDateTime(value), value).toBeNull();
    }
  });
});
