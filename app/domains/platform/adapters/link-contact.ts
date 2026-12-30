import { takeContact } from "get-the-app";

// A link sent to one picked person can end in their email address or phone number after the #: an emailed household invite's link to
// /android does. A browser never sends that part to a server, but analytics running in the page would, because
// PostHog records the address a visit started at. So the browser entry holds the contact, which takes it out of the
// address, before analytics starts, and the page asks for it here afterwards.

/** The pages such a link opens. Anywhere else, what follows the # is an ordinary #link and is left alone. */
const CONTACT_PAGES = ["/android"];

let held: string | null = null;

/** Takes the contact out of the address and keeps it for the page. Run it before anything that records the address. */
export function holdLinkContact(): void {
  if (CONTACT_PAGES.includes(window.location.pathname)) held = takeContact();
}

/** The contact after the link's #, handed over once: the one held when the page loaded, else the address's own. */
export function takeLinkContact(): string | null {
  const contact = held ?? takeContact();
  held = null;
  return contact;
}
