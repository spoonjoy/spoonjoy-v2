# fragmentFocusScript

Generated from the source beside it and installed with it, so the two match.

The inline script that keeps a person's focus where it is on a page whose address names a place on it (`#reviews`). Safari jumps back to that place each time a stylesheet loads, until the person scrolls, once the page finished parsing or a link to a place on it was followed while a stylesheet was still loading: on a slow connection, or with a route's CSS that the app's script adds as the page starts. Each jump takes focus from wherever it was: out of an open menu, or a field mid-word. The script stops it.

```tsx
import { fragmentFocusScript } from "@/lib/ouro/fragment-focus-script";

<html lang="en">
  <head>{stylesheets}</head>
  <body>
    <script dangerouslySetInnerHTML={{ __html: fragmentFocusScript() }} />
    {children}
  </body>
</html>
```

Returns `string`.
