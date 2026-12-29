import { signUp, openDevice, go, ready, api, mcp, mcpText, makeRecipe, told, shot, part, begin, closeAll, words, arm, disarm, post, say } from "./lib.mjs";
import { randomUUID } from "node:crypto";
await begin();
const WEEK = "2027-03-01";
const plan = (cook, recipe, q = "", date = WEEK) => api(cook, "POST", `/plan/entries${q}`, { kind: "recipe", date, mealType: "dinner", recipeId: recipe.id }).then((r) => { if (!r.data?.entry) throw new Error(`plan ${r.status} ${r.error}`); return r.data.entry; });
const drop = (cook, entry, q = "") => api(cook, "DELETE", `/plan/entries/${entry.id}${q}`);
const mine = async (cook) => ((await api(cook, "GET", "/shopping-list")).data?.shoppingList?.items ?? (await api(cook, "GET", "/shopping-list")).data?.items ?? []).length;
const shop = (page) => page.getByRole("button", { name: /^Add \d+ meals? to the list$/ });
const answer = (page) => page.locator("main [role=status], main [role=alert]").allInnerTexts().then((t) => t.join(" / ").replace(/\s+/g, " "));

for (const kind of ["computer", "phone"]) for (const where of ["own", "household"]) {
  const cook = await signUp(kind); const page = cook.page; let q = "", path = `/plan`, list, mate = cook, hid;
  if (where === "household") {
    const made = await api(cook, "POST", "/households", { name: words("Kitchen") }); hid = made.data.household?.id; const l = await api(cook, "POST", `/households/${hid}/lists`, { name: "Groceries" }); list = l.data.list?.id ?? l.data.id;
    if (!list) say("list answer", l);
    mate = await signUp("computer"); const inv = await api(cook, "POST", `/households/${hid}/invites`, {}); const j = await api(mate, "POST", "/household-invites/accept", { inviteUrl: inv.data.invite?.url ?? inv.data.invite?.inviteUrl ?? inv.data.url }); if (j.status >= 300) say("join", inv.data, j);
    q = `?household=${hid}`; path = `/households/${hid}/plan`;
  }
  const items = async () => { if (!hid) return mine(cook); const r = await api(cook, "GET", "/households"); const h = r.data.households.find((x) => x.id === hid); const l = h?.lists?.find((x) => x.id === list); return l?.items?.length ?? JSON.stringify(l).slice(0, 200); };
  const K = `${kind}/${where}`; const week = () => go(page, `${path}?week=${WEEK}`); const clear = async () => { for (const e of (await api(cook, "GET", `/plan?from=${WEEK}&to=2027-03-07${hid ? `&household=${hid}` : ""}`)).data?.entries ?? []) await drop(cook, e, q); };
  const press = async () => { await shop(page).click(); await page.waitForLoadState("networkidle"); await page.waitForTimeout(600); return answer(page); };

  await part("every meal removed elsewhere, then Add", K, page, async () => {
    await clear(); const a = await plan(cook, await makeRecipe(cook, words("Soup")), q), b = await plan(cook, await makeRecipe(cook, words("Pie")), q); const n0 = await items();
    await week(); const label = await shop(page).innerText(); await shot(page, `${K}-before-press`); await drop(mate, a, q); await drop(mate, b, q);
    const said = await press(); await shot(page, `${K}-all-gone`); const again = await shop(page).count(); await week();
    return `button "${label}" → "${said}"; list items ${n0}→${await items()}; button still there ${again}`;
  });
  await part("one of two removed elsewhere, other not on the list", K, page, async () => {
    await clear(); const a = await plan(cook, await makeRecipe(cook, words("Soup")), q); await plan(cook, await makeRecipe(cook, words("Pie")), q); const n0 = await items();
    await week(); await drop(mate, a, q); const said = await press(); await shot(page, `${K}-one-gone`); return `"${said}"; list items ${n0}→${await items()}`;
  });
  await part("one removed, the rest already put on the list elsewhere", K, page, async () => {
    await clear(); const a = await plan(cook, await makeRecipe(cook, words("Soup")), q); await plan(cook, await makeRecipe(cook, words("Pie")), q);
    await week(); await drop(mate, a, q); await api(mate, "POST", `/plan/shopping-list${q}`, { from: WEEK, to: "2027-03-07", ...(list ? { listId: list } : {}) }).then((r) => { if (r.status >= 300) say("shop api", r.status, r.error, r.message); });
    const n0 = await items(); const said = await press(); await shot(page, `${K}-one-gone-rest-listed`); return `"${said}"; list items ${n0}→${await items()}`;
  });
  if (where === "household" || kind === "computer") await part("all put on the list elsewhere, nothing removed", K, page, async () => {
    await clear(); await plan(cook, await makeRecipe(cook, words("Soup")), q); await week(); const s = await api(cook, "POST", `/plan/shopping-list${q}`, { from: WEEK, to: "2027-03-07", ...(list ? { listId: list } : {}) });
    const n0 = await items(); const said = await press(); return `API said ${JSON.stringify(s.data)}; page "${said}"; list items ${n0}→${await items()}`;
  });
  await part("recipe deleted before pressing, pressed twice", K, page, async () => {
    await clear(); const r = await makeRecipe(cook, words("Gone")); await plan(cook, r, q); const n0 = await items(); await week(); await api(cook, "DELETE", `/recipes/${r.id}`);
    const one = await press(); await shot(page, `${K}-recipe-deleted`); const left = await shop(page).count(); const two = left ? await press() : "(no button)"; await week(); await shot(page, `${K}-recipe-deleted-reload`);
    const rest = await api(cook, "POST", `/plan/shopping-list${q}`, { from: WEEK, to: "2027-03-07", ...(list ? { listId: list } : {}) }); const tool = await mcp(cook, "add_meal_plan_to_shopping_list", { from: WEEK, to: "2027-03-07", ...(hid ? { householdId: hid, listId: list } : {}) });
    return `1st "${one}"; 2nd "${two}"; items ${n0}→${await items()}; REST ${rest.status} ${JSON.stringify(rest.data)}; MCP ${mcpText(tool).slice(0, 160)}`;
  });
  await part("one recipe deleted, one meal removed, one real", K, page, async () => {
    await clear(); const r = await makeRecipe(cook, words("Gone")); await plan(cook, r, q); const a = await plan(cook, await makeRecipe(cook, words("Soup")), q); await plan(cook, await makeRecipe(cook, words("Pie")), q);
    await week(); await api(cook, "DELETE", `/recipes/${r.id}`); await drop(mate, a, q); const n0 = await items(); const one = await press(); await shot(page, `${K}-mixed`); const two = await shop(page).count() ? await press() : "(no button)";
    return `1st "${one}"; 2nd "${two}"; items ${n0}→${await items()}`;
  });
  await part("a meal swapped for another elsewhere", K, page, async () => {
    await clear(); const a = await plan(cook, await makeRecipe(cook, words("Soup")), q); await week(); await drop(mate, a, q); await plan(mate, await makeRecipe(mate, words("Stew")), q);
    const n0 = await items(); const one = await press(); await shot(page, `${K}-swapped`); return `"${one}"; items ${n0}→${await items()}`;
  });
  await part("moved to next week elsewhere", K, page, async () => {
    await clear(); const a = await plan(cook, await makeRecipe(cook, words("Soup")), q); await week(); const m = await api(mate, "PATCH", `/plan/entries/${a.id}${q}`, { date: "2027-03-09" }); const n0 = await items(); const one = await press(); await drop(mate, a, q); return `move ${m.status}; "${one}"; items ${n0}→${await items()}`;
  });
  await part("a recipe removed, only a note left", K, page, async () => {
    await clear(); const a = await plan(cook, await makeRecipe(cook, words("Soup")), q); await api(cook, "POST", `/plan/entries${q}`, { kind: "note", date: WEEK, mealType: "dinner", title: "Eating out" }); await week(); await drop(mate, a, q); const one = await press(); return `"${one}"`;
  });
  await part("double press, nothing removed", K, page, async () => {
    await clear(); await plan(cook, await makeRecipe(cook, words("Soup")), q); const n0 = await items(); await week(); await shop(page).dblclick(); await page.waitForTimeout(2500); return `"${await answer(page)}"; items ${n0}→${await items()}`;
  });
  await part("answer lost, pressed again", K, page, async () => {
    await clear(); await plan(cook, await makeRecipe(cook, words("Soup")), q); const n0 = await items(); await week(); arm("lose", post(path)); await shop(page).click(); const lost = await told(page); await shot(page, `${K}-lost`);
    const one = await press(); return `lost: "${lost}"; again "${one}"; items ${n0}→${await items()}`;
  });
  await part("two devices press at once", K, page, async () => {
    await clear(); await plan(cook, await makeRecipe(cook, words("Soup")), q); const n0 = await items(); const other = mate !== cook ? mate.page : await openDevice("computer", await page.context().storageState());
    await week(); await go(other, `${path}?week=${WEEK}`); await Promise.all([shop(page).click(), shop(other).click()]); await page.waitForTimeout(2500); return `A "${await answer(page)}" B "${await answer(other)}"; items ${n0}→${await items()}`;
  });
  if (kind === "computer") await part("cook of the planned recipe deletes the account", K, page, async () => {
    await clear(); const chef = where === "household" ? mate : await signUp("computer"); const r = await makeRecipe(chef, words("Borrowed")); await plan(cook, r, q); await week(); const n0 = await items();
    const p = chef.page; await go(p, "/account/settings"); await p.getByRole("button", { name: "Delete account…" }).click(); const box = p.getByTestId("delete-account"); await box.locator('input[name="confirmUsername"]').pressSequentially(chef.username); await box.locator('input[name="password"]').fill(chef.password); await box.getByRole("button", { name: "Delete my account" }).click(); await p.waitForURL(/account\/deleted/);
    const one = await press(); await shot(page, `${K}-cook-gone`); const two = await shop(page).count() ? await press() : "(no button)"; const rest = await api(cook, "POST", `/plan/shopping-list${q}`, { from: WEEK, to: "2027-03-07", ...(list ? { listId: list } : {}) });
    return `1st "${one}"; 2nd "${two}"; items ${n0}→${await items()}; REST ${JSON.stringify(rest.data)}`;
  });
  await part("empty week by REST and MCP", K, null, async () => { await clear(); const b = { from: WEEK, to: "2027-03-07", ...(list ? { listId: list } : {}) }; const rest = await api(cook, "POST", `/plan/shopping-list${q}`, b); const tool = await mcp(cook, "add_meal_plan_to_shopping_list", { from: WEEK, to: "2027-03-07", ...(hid ? { householdId: hid, listId: list } : {}) }); return `REST ${rest.status} ${JSON.stringify(rest.data)}; MCP ${mcpText(tool).slice(0, 160)}`; });
}
await closeAll(); process.exit(0);
