// OPTIONAL: requires `npm i -D @axe-core/playwright`. Delete this file if you do not use axe.
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '../fixtures/console';

// Pages to scan: add the key pages and states of your app.
const PAGES = ['/'];

for (const path of PAGES) {
  test(`@a11y ${path} has no serious/critical violations`, async ({ page }, testInfo) => {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    await testInfo.attach(`axe-${testInfo.project.name}`, { body: JSON.stringify(results.violations, null, 2), contentType: 'application/json' });
    const blocking = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(blocking.map((v) => `${v.id}: ${v.help} (${v.nodes.length})`)).toEqual([]);
  });
}
