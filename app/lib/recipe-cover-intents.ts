/** The intent of a first photo posted from Manage covers. */
export const PHOTO_STUDIO_INTENTS = ["createFirstPhotoCover"] as const;

/** The cover jobs the cover history starts; each resubmit of one makes one cover and one job. */
export const COVER_JOB_INTENTS = ["generateRecipeCoverPlaceholder", "regenerateRecipeCover", "createCoverFromSpoon"] as const;
