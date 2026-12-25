// The cook-session namespace over the real CookSession object, each on its own in-memory SQLite, for tests that go through
// the Worker's cook-session protocol without workerd.
import Database from "better-sqlite3";
import { CookSession } from "../../workers/cook-session";

export interface FakeCookSessions {
  /** Bind as COOK_SESSIONS. */
  binding: { idFromName(name: string): string; get(id: string): { fetch(request: Request): Promise<Response> } };
  /** Runs before each request reaches its object, so a test can change the session in between. */
  before: ((request: Request) => Promise<void>) | null;
  close(): void;
}

export function fakeCookSessions(): FakeCookSessions {
  const objects = new Map<string, { object: CookSession; database: Database.Database }>();
  const open = (name: string) => {
    const existing = objects.get(name);
    if (existing) return existing;
    const database = new Database(":memory:");
    const storage = {
      sql: {
        exec(query: string, ...bindings: unknown[]) {
          const statement = database.prepare(query);
          if (statement.reader) {
            const rows = statement.all(...bindings);
            return { toArray: () => rows };
          }
          statement.run(...bindings);
          return { toArray: () => [] };
        },
      },
      setAlarm: async () => {},
      deleteAlarm: async () => {},
      deleteAll: async () => {},
    };
    const opened = {
      object: new CookSession({ storage } as unknown as ConstructorParameters<typeof CookSession>[0], {} as Env),
      database,
    };
    objects.set(name, opened);
    return opened;
  };
  const sessions: FakeCookSessions = {
    binding: {
      idFromName: (name) => name,
      get: (id) => ({
        fetch: async (request) => {
          await sessions.before?.(request);
          return open(id).object.fetch(request);
        },
      }),
    },
    before: null,
    close: () => objects.forEach(({ database }) => database.close()),
  };
  return sessions;
}
