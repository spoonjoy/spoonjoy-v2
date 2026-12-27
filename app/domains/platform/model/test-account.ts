// The accounts live tests make on spoonjoy.app and delete again. Nobody sees their recipes' covers, so none is paid for
// (issue #1505). example.com is reserved for examples (RFC 2606), so no person's address ever ends in it.
const TEST_ACCOUNT_EMAIL = /^codex-(?!cover-).+@example\.com$/i;

/** Whether this is a live test's account. One made to test covers signs up as `codex-cover-…@example.com` and gets real ones. */
export function isTestAccountEmail(email: string): boolean {
  return TEST_ACCOUNT_EMAIL.test(email);
}
