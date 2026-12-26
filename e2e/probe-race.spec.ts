import { test, expect, type Page } from '@playwright/test';
import { submitPasswordLogin as after } from './support/auth';
import { submitPasswordLogin as before } from './support/auth-before';

// Moves the page on exactly between the helper's "is the field visible" check and its read of it.
async function pageThatMovesOn(page: Page) {
  await page.route('**/login', (route) => route.fulfill({ contentType: 'text/html', body:
    '<main><label>Username or email<input></label><label>Password<input type=password></label><button>Sign in</button></main>' }));
  await page.goto('http://probe.test/login');
  return new Proxy(page, { get(target, key) {
    if (key === 'getByText') return () => ({ first: () => ({ isVisible: async () => {
      await target.evaluate(() => document.querySelector('main')!.remove());
      return false;
    } }) });
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
}
test('new helper returns', async ({ page }) => { test.setTimeout(8000); await after(await pageThatMovesOn(page), 'a@example.com', 'x'); });
test('old helper hangs', async ({ page }) => {
  test.setTimeout(20000);
  const old = before(await pageThatMovesOn(page), 'a@example.com', 'x').then(() => 'returned', () => 'failed');
  expect(await Promise.race([old, new Promise((r) => setTimeout(() => r('still waiting after 8 s'), 8000))])).toBe('still waiting after 8 s');
});
