// Community and Federation (supporting): chefs, follows, forks with provenance, and recipes travelling between servers.
// Its public surface: code outside this context imports only from "~/domains/community-and-federation" (docs/domains.md).
export { tellSenderOutcome, moderationRequest, tellWhenAnswered, type ModerationAnswer } from "./adapters/moderation-outcome";
