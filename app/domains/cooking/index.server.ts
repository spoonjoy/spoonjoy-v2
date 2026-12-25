// Cooking's server-only surface: the .server adapters that loaders, actions and the API use. Kept out of index.ts,
// which client routes import (docs/domains.md).
export { changeCookProgress, readCookProgress, type CookProgressEnv } from "./adapters/cook-progress.server";
export * from "./adapters/recipe-view-store.server";
