import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadAfterSignInPath, takeDownloadRequest } from "~/lib/account-download";

const searchOf = (path: string) => new URL(path, "https://spoonjoy.app").search;

describe("takeDownloadRequest", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it("takes each request once, and a new one again", () => {
    const first = searchOf(downloadAfterSignInPath());
    const second = searchOf(downloadAfterSignInPath());
    expect([first, first, second, second].map(takeDownloadRequest)).toEqual([true, false, true, false]);
    expect(takeDownloadRequest("?section=your-data")).toBe(false);
  });

  it("leaves the file to the button when the browser can't remember that it came", () => {
    vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => { throw new Error("denied"); });
    expect(takeDownloadRequest(searchOf(downloadAfterSignInPath()))).toBe(false);
  });
});
