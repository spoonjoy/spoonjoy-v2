// The accounts live tests make on spoonjoy.app and delete again. Nobody sees their recipes' covers, so none is paid for
// (issue #1505). example.com is reserved for examples (RFC 2606), so no person's address ever ends in it.
const TEST_ACCOUNT_EMAIL = {
  cover: /^codex-(?!cover-).+@example\.com$/i,
  report: /^codex-(?!report-).+@example\.com$/i,
};

/** Tests of a particular feature can opt in using its `codex-<purpose>-…@example.com` address. */
export function isTestAccountEmail(email: string, purpose: "cover" | "report" = "cover"): boolean {
  return TEST_ACCOUNT_EMAIL[purpose].test(email);
}
