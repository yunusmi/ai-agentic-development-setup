import { test, expect } from '../fixtures/console';

// Smoke: the home page loads, has the basic landmarks, produces no console errors,
// has no horizontal scroll, and a screenshot is attached for every project (viewport).

test.describe('@smoke home', () => {
  test('loads without console or network errors', async ({ page, problems }, testInfo) => {
    const response = await page.goto('/');
    expect(response?.ok(), 'HTTP status of /').toBeTruthy();
    await page.waitForLoadState('networkidle');

    await expect(page).toHaveTitle(/.+/);
    await expect(page.locator('main, [role="main"]').first()).toBeVisible();
    await expect(page.locator('h1').first()).toBeVisible();

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, 'horizontal overflow in px').toBeLessThanOrEqual(0);

    const shot = await page.screenshot({ fullPage: true });
    await testInfo.attach(`home-${testInfo.project.name}`, { body: shot, contentType: 'image/png' });
    expect(problems.console).toEqual([]);
  });
});
