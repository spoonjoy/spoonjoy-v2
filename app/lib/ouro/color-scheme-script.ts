export { colorSchemeScript, COLOR_SCHEME_DEFAULTS };
export type { ColorScheme, ColorSchemeOptions, ResolvedColorScheme };

// Plain values with no hooks and no imports, so both Server Components (Next.js's root layout)
// and Vite's tsconfig.node.json (which has no @/ alias) can import colorSchemeScript directly;
// lib/ouro/color-scheme.ts holds the provider and the hook.

/** A person's choice of color scheme: light, dark, or whatever the system uses. */
type ColorScheme = "light" | "dark" | "system";

/** The scheme the page shows: `system` resolved through `prefers-color-scheme`. */
type ResolvedColorScheme = "light" | "dark";

/** Where the choice is kept and what holds before a person makes one. */
interface ColorSchemeOptions {
  /** The `localStorage` key that keeps the choice. @default "ouro-color-scheme" */
  storageKey?: string | undefined;
  /** The scheme before a person chooses one. @default "system" */
  defaultScheme?: ColorScheme | undefined;
}

/** @internal The defaults `ColorSchemeProvider` and `colorSchemeScript` share. */
const COLOR_SCHEME_DEFAULTS: { readonly storageKey: string; readonly defaultScheme: ColorScheme } = { storageKey: "ouro-color-scheme", defaultScheme: "system" };

const THEME_COLOR_SNIPPET = `;(function(){function u(){var h=document.head;if(!h||typeof getComputedStyle!=="function")return;var c=getComputedStyle(document.documentElement).getPropertyValue("--background").trim();var g="";if(c){var p=document.createElement("span");p.style.backgroundColor="var(--background)";h.appendChild(p);g=getComputedStyle(p).backgroundColor;p.remove()}else if(document.body){g=getComputedStyle(document.body).backgroundColor}if(!g||g==="transparent"||g==="rgba(0, 0, 0, 0)"||g.indexOf("var(")>=0)return;try{var v=document.createElement("canvas");v.width=v.height=1;var x=v.getContext("2d");if(x){x.fillStyle="rgba(0,0,0,0)";x.fillStyle=g;x.fillRect(0,0,1,1);var d=x.getImageData(0,0,1,1).data;if(!d[3])return;g="#"+((1<<24)+(d[0]<<16)+(d[1]<<8)+d[2]).toString(16).slice(1)}}catch(e){}var m=h.querySelector('meta[name="theme-color"][data-ouro-theme-color]');if(!m){m=document.createElement("meta");m.name="theme-color";m.setAttribute("data-ouro-theme-color","");h.appendChild(m)}var a=h.querySelectorAll('meta[name="theme-color"]');for(var i=0;i<a.length;i++)if(a[i]!==m)a[i].setAttribute("media","not all");m.content=g}u();if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",u,{once:true})})()`;

/**
 * The script that sets the page's color scheme before it paints, so a reload in dark mode
 * never flashes light. It reads the choice `ColorSchemeProvider` keeps in `localStorage`,
 * resolves `system` through `prefers-color-scheme`, sets the `.dark` class and the
 * `color-scheme` property on `<html>`, and syncs `<meta name="theme-color" data-ouro-theme-color>`
 * to `--background` once styles resolve. Put it in `<head>` as an inline script, with the
 * same options as the provider, and add `suppressHydrationWarning` to `<html>`, whose class
 * the script changes before React hydrates. It is plain text, so a Server Component can call it.
 *
 * @group Actions
 * @see https://ui.ouroboros.bot/docs/color-scheme-toggle
 * @example
 * <html lang="en" suppressHydrationWarning>
 *   <head>
 *     <script dangerouslySetInnerHTML={{ __html: colorSchemeScript() }} />
 *   </head>
 *   <body>
 *     <ColorSchemeProvider>{children}</ColorSchemeProvider>
 *   </body>
 * </html>
 * @claim "The script that sets the page's" registry/ouro/lib/ouro/color-scheme.test.tsx verify:testExists(registry/ouro/lib/ouro/color-scheme.test.tsx::ColorSchemeProvider > keeps the head script's dark class through hydration)
 */
function colorSchemeScript(options: ColorSchemeOptions = {}): string {
  const key = JSON.stringify(options.storageKey ?? COLOR_SCHEME_DEFAULTS.storageKey);
  const fallback = JSON.stringify(options.defaultScheme ?? COLOR_SCHEME_DEFAULTS.defaultScheme);
  return (
    `(function(){var s;try{s=localStorage.getItem(${key})}catch(e){}` +
    `if(s!=="light"&&s!=="dark"&&s!=="system")s=${fallback};` +
    `var d=s==="dark"||(s==="system"&&matchMedia("(prefers-color-scheme: dark)").matches),r=document.documentElement;` +
    `r.classList.toggle("dark",d);r.style.colorScheme=d?"dark":"light"})()` +
    THEME_COLOR_SNIPPET
  );
}
