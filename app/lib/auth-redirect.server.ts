export function requiresPostAuthDocumentReload(redirectTo: string): boolean {
  const pathname = new URL(redirectTo, "https://spoonjoy.app").pathname;
  return pathname === "/oauth/authorize" || pathname === "/account/export";
}
