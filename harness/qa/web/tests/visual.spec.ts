import { test, expect } from '@playwright/test';

// Visual regression is opt-in: E2E_VISUAL=1. Baselines are created with `--update-snapshots` on a
// stable local stack (frozen data, no animations) and reviewed in the diff. Baselines are per
// project (viewport) and per OS - generate them on the same OS/browser that runs the check.

test.skip(process.env.E2E_VISUAL !== '1', 'set E2E_VISUAL=1 to run visual regression');

const PAGES: Record<string, string> = { home: '/' };

for (const [name, path] of Object.entries(PAGES)) {
  test(`@visual ${name}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveScreenshot(`${name}.png`, { fullPage: true, animations: 'disabled' });
  });
}
