"use client";

export { TooltipsGrouped, TooltipsHidden };

import { createContext } from "react";

/**
 * Internal: whether a container hides the controls inside it, as an auto-hiding `Toolbar` does
 * once it fades. A `Tooltip` inside closes as it turns true, so it goes with the controls it
 * names, and opens again as usual after.
 */
const TooltipsHidden = createContext(false);

/** True inside OuroProvider, which groups tooltips: once one shows, a neighbour opens at once. @internal */
const TooltipsGrouped = createContext(false);
