import { test, expect } from '../fixtures/console';

// Exploratory crawl: follow internal links breadth-first up to E2E_EXPLORE_MAX pages and record
// console errors and failed requests per page. Read-only (GET navigation only), never submits forms.

const MAX = Number(process.env.E2E_EXPLORE_MAX ?? 15);

test('@explore crawl internal links', async ({ page, baseURL, problems }, testInfo) => {
  test.setTimeout(120_000);
  const origin = new URL(baseURL!).origin;
  const queue: string[] = ['/'];
  const seen = new Set<string>();
  const report: { url: string; status: number | null; console: number; failed: number }[] = [];

  while (queue.length && seen.size < MAX) {
    const path = queue.shift()!;
    if (seen.has(path)) continue;
    seen.add(path);
    const before = { c: problems.console.length, f: problems.failedRequests.length };
    const res = await page.goto(path, { waitUntil: 'domcontentloaded' }).catch(() => null);
    await page.waitForLoadState('networkidle').catch(() => undefined);
    report.push({ url: path, status: res?.status() ?? null, console: problems.console.length - before.c, failed: problems.failedRequests.length - before.f });

    const hrefs = await page.$$eval('a[href]', (as) => as.map((a) => (a as HTMLAnchorElement).href));
    for (const href of hrefs) {
      const u = new URL(href);
      if (u.origin !== origin || /\.(pdf|zip|png|jpe?g|svg|webp|mp4)$/i.test(u.pathname)) continue;
      const p = u.pathname + u.search;
      if (!seen.has(p)) queue.push(p);
    }
  }

  await testInfo.attach(`explore-${testInfo.project.name}.json`, { body: JSON.stringify(report, null, 2), contentType: 'application/json' });
  const broken = report.filter((r) => r.status === null || r.status >= 400);
  expect.soft(broken, 'pages that failed to load').toEqual([]);
});
