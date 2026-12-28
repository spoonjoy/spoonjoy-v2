import { useState } from "react";

/** A form's last answer. One that was lost (`null`, from keepPageWhenLost) doesn't take the one before it off the page. */
export function useKeptAnswer<T>(answer: T | null | undefined): T | undefined {
  const [kept, setKept] = useState(answer);
  if (answer != null && answer !== kept) setKept(answer);
  return answer ?? kept ?? undefined;
}
