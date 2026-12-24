// The date-time the OpenAPI document and the agent tools promise (RFC 3339): fractions of a second are optional, a time
// zone is not. JavaScript reads February 30 as March 2, so the day must also survive the calendar.
const RFC_3339_DATE_TIME = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** The instant an RFC 3339 date-time names, or null when the text names none. */
export function parseDateTime(value: string): Date | null {
  const day = RFC_3339_DATE_TIME.exec(value)?.[1];
  const parsed = new Date(value);
  return day && !Number.isNaN(parsed.getTime()) && new Date(day).toISOString().slice(0, 10) === day ? parsed : null;
}
