// @vitest-environment node
// D1's change count (and so Prisma's `count` on D1) includes the rows triggers write, but the Prisma client most unit
// tests use counts only the statement's own. So an exact comparison passes there and fails in production: this finds them.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { SEARCH_TRIGGERS } from "~/lib/search-triggers.server";

const root = join(__dirname, "../..");
const read = (folder: string, extension: RegExp) => readdirSync(join(root, folder), { recursive: true, encoding: "utf8" })
  .filter((name) => extension.test(name) && !/\.test\.|components\/ouro\/|lib\/ouro\//.test(name))
  .map((name) => ({ file: join(folder, name), text: readFileSync(join(root, folder, name), "utf8") }));

const triggerSql = [...SEARCH_TRIGGERS.map(({ sql }) => sql), ...read("migrations", /\.sql$/).map(({ text }) => text)].join("\n");
const tables = [...new Set([...triggerSql.matchAll(/AFTER (?:INSERT|DELETE|UPDATE)[^;]*? ON "(\w+)"/g)].map((match) => match[1]!))];
const models = tables.map((table) => table[0]!.toLowerCase() + table.slice(1));
const MANY = "(?:update|delete|create)Many";
const WRITE = `(?:\\.(?:${models.join("|")})\\.${MANY}|(?:UPDATE|INSERT INTO|DELETE FROM) "(?:${tables.join("|")})")`;
const EXACT = "\\b(?:count|changes|changed|updated|inserted|deleted)\\)?\\s*[!=]==?\\s*[1-9]";
/** A write to a table with triggers, then, before any other write, an exact comparison of a change count. */
const EXACT_AFTER_WRITE = new RegExp(`${WRITE}(?:(?!\\.${MANY})[^])*?${EXACT}`);

const exactCounts = (text: string) => text.split(/^\}/m).filter((topLevel) => EXACT_AFTER_WRITE.test(topLevel));

it("compares no change count on a table with triggers to an exact number; ask whether it is 0", () => {
  expect(tables).toEqual(expect.arrayContaining(["User", "Recipe", "ShoppingListItem", "HouseholdMember"]));
  expect(exactCounts("async function f() {\n  const { count } = await db.user.updateMany({});\n  return count === 1;\n}")).toHaveLength(1);
  const found = [...read("app", /\.tsx?$/), ...read("workers", /\.ts$/)]
    .flatMap(({ file, text }) => exactCounts(text).map((block) => `${file}: ${block.trim().slice(0, 160)}`));
  expect(found).toEqual([]);
});
