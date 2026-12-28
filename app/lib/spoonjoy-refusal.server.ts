import { ApiAuthError } from "~/lib/api-auth.server";

/** A deliberate, client-actionable refusal, not an arbitrary exception. */
export class SpoonjoyRefusal extends ApiAuthError {
  constructor(message: string, status = 400) {
    super(message, status);
    this.name = "SpoonjoyRefusal";
  }
}
