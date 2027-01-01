# onActionReport

Generated from the source beside it and installed with it, so the two match.

Plugs in the one place your app sends its action reports, and returns a function that unplugs it. Until you call it, no report goes anywhere: Ouro UI has no collector and names no service.

```tsx
import { onActionReport } from "@/lib/ouro/action-reports";

const stop = onActionReport((report) => myAnalytics.send(report));
```

- Use `onInteraction` instead when you want how fast the page paints after every press, and `createUseCounts` instead when you want counts of the moments a person got stuck.

Call it once where the app starts, after any consent you need.

Parameters (* is required):
- sink*: ActionReportSink

Returns `() => void`.

```ts
type ActionOutcome = "worked" | "failed" | "cancelled";
interface ActionReport {
  action: string;
  outcome: ActionOutcome;
  ms: number;
  experiment?: string;
  version?: string;
}
type ActionReportSink = (report: ActionReport) => void;
```

# reportAction

Runs an action and reports what it was, whether it worked and how long it took, to whatever `onActionReport` plugged in. It returns your function's result and throws its error. When your function returns a promise, handle an error on the promise you get back.

```tsx
import { reportAction } from "@/lib/ouro/action-reports";

<Button onClick={() => reportAction("recipe-save", () => saveRecipe(recipe))}>Save</Button>
```

- An `AbortError` is `cancelled`, so stop a slow request with `AbortSignal.timeout()`, which fails it instead.
- Use `startActionReport` instead when the result arrives somewhere else in your code.

It worked when your function returns or its promise resolves. It failed when that throws or rejects, or when the result is `false` or says `ok: false`, as a refused `fetch` does. When your result says it another way, pass `worked`.

Parameters (* is required):
- name*: Name & FixedName<Name>
- run*: () => Result
- options: ActionTry & { worked?: (result: Awaited<Result>) => boolean } = {}

Returns `Reported<Result>`.

```ts
type ActionTry = { experiment: string; version: string } | { experiment?: undefined; version?: undefined };
type FixedName<Name extends string> = Record<never, never> extends Record<Name, 1> ? { "Write the name in your code, such as 'recipe-save'": never } : Name;
type Reported<Result> = Result extends PromiseLike<infer Value> ? Promise<Value> : Result;
```

# startActionReport

Starts timing an action whose result arrives somewhere else in your code, and returns the function that finishes it. Only the first finish counts.

```tsx
import { startActionReport } from "@/lib/ouro/action-reports";

const finish = startActionReport("recipe-save");
// later, where the answer arrives: worked only when it says so
finish(answer?.saved === true ? "worked" : "failed");
```

- Use `reportAction` instead when the work is one function you can wrap.

Call it in the press's own handler, before any `await`, so the time runs from the press.

Parameters (* is required):
- name*: Name & FixedName<Name>
- saw: ActionTry = {}

Returns `(outcome: ActionOutcome) => void`.

```ts
type ActionOutcome = "worked" | "failed" | "cancelled";
type ActionTry = { experiment: string; version: string } | { experiment?: undefined; version?: undefined };
type FixedName<Name extends string> = Record<never, never> extends Record<Name, 1> ? { "Write the name in your code, such as 'recipe-save'": never } : Name;
```
