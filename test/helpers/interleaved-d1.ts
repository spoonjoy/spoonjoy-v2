// A D1 binding that lets another request in at a chosen moment: `before` runs once, just ahead of the first statement
// or batch whose SQL matches `pattern`. The request on this binding has done its reads by then and is about to write,
// so what the two do at the same moment comes out the same on every run. `before` uses the plain binding.

interface Statement {
  bind(...values: never[]): Statement;
}

interface Binding {
  prepare(sql: string): Statement;
  batch(statements: never[]): Promise<unknown[]>;
}

export interface InterleavedD1<B> {
  binding: B;
  /** Whether the other request has been let in. */
  landed(): boolean;
}

export function interleavedD1<B extends Binding>(inner: B, pattern: RegExp, before: () => Promise<unknown>): InterleavedD1<B> {
  let landed = false;
  const letIn = async (sql: string) => {
    if (landed || !pattern.test(sql)) return;
    landed = true;
    await before();
  };
  const wrapped = new WeakMap<object, { sql: string; statement: Statement }>();
  const wrap = (sql: string, statement: Statement): Statement => {
    const run = (method: string) => async (...args: unknown[]) => {
      await letIn(sql);
      return (statement as unknown as Record<string, (...values: unknown[]) => unknown>)[method]!(...args);
    };
    const hooked = {
      bind: (...values: never[]) => wrap(sql, statement.bind(...values)),
      first: run("first"),
      all: run("all"),
      run: run("run"),
      raw: run("raw"),
    } as unknown as Statement;
    wrapped.set(hooked, { sql, statement });
    return hooked;
  };
  const binding = {
    prepare: (sql: string) => wrap(sql, inner.prepare(sql)),
    batch: async (statements: object[]) => {
      const inside = statements.map((statement) => wrapped.get(statement)!);
      await letIn(inside.map(({ sql }) => sql).join("\n"));
      return inner.batch(inside.map(({ statement }) => statement) as never[]);
    },
  } as unknown as B;
  return { binding, landed: () => landed };
}
