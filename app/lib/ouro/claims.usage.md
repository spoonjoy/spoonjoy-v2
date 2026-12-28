# claim

Generated from the source beside it and installed with it, so the two match.

Marks a sentence of copy as a claim, with the primary source it comes from and a check that it still holds. It returns the text unchanged, so the copy reads as before; the evidence is for whoever checks it next. The checker that installs beside it, `claims-check.mjs`, reads it from the source code (keep the arguments literal) and runs each check: add `"claims:check": "node src/lib/ouro/claims-check.mjs check"` to your scripts, with your lib folder in place of `src/lib`, and run it in CI. It also fails on a sentence of your Markdown or copy that states a fact without a source.

```tsx
import { claim } from "@/lib/ouro/claims";

const tagline = claim("Checkout passes axe in every theme.", {
  source: { test: "src/checkout.test.tsx::checkout passes axe" },
  verify: { testExists: "src/checkout.test.tsx::checkout passes axe" },
});
```

- Use a plain string instead when the sentence states no fact a reader could check: an instruction, a label, a question.

Parameters (* is required):
- text*: Text
- evidence*: ClaimEvidence

Returns `Text`.

```ts
type ClaimCheck =
  | { count: string; is: number }
  | { urlOk: string }
  | { testExists: string }
  | { ciJob: string; workflow?: string | undefined }
  | { fileLine: string; line?: number | undefined; pattern: string }
  | { equals: string; is: string | number };
interface ClaimEvidence {
  /** Where the claim comes from. */
  source: OneOrMore<ClaimSource>;
  /** How the checker proves it still holds. */
  verify: OneOrMore<ClaimCheck>;
}
type ClaimSource =
  | { file: string; line?: number | undefined; commit?: string | undefined }
  | { ciRun: string }
  | { test: string }
  | { spec: string }
  | { evidence: string };
```
