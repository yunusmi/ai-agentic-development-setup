import { test as base, expect, type Page } from '@playwright/test';

// Fails a test on unexpected console errors, uncaught page errors and failed network requests.
// Extend the allowlists per project; every entry should have a reason.

export const ALLOWED_CONSOLE: RegExp[] = [
  // /Download the React DevTools/,
];
export const ALLOWED_REQUESTS: RegExp[] = [
  // /\/favicon\.ico$/,
];

export interface Problems {
  console: string[];
  pageErrors: string[];
  failedRequests: string[];
}

function track(page: Page): Problems {
  const problems: Problems = { console: [], pageErrors: [], failedRequests: [] };
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (!ALLOWED_CONSOLE.some((re) => re.test(text))) problems.console.push(`${msg.location().url}: ${text}`);
  });
  page.on('pageerror', (err) => problems.pageErrors.push(String(err)));
  page.on('requestfailed', (req) => {
    const url = req.url();
    if (ALLOWED_REQUESTS.some((re) => re.test(url))) return;
    problems.failedRequests.push(`${req.method()} ${url} - ${req.failure()?.errorText ?? 'failed'}`);
  });
  page.on('response', (res) => {
    const url = res.url();
    if (res.status() >= 400 && !ALLOWED_REQUESTS.some((re) => re.test(url))) {
      problems.failedRequests.push(`${res.request().method()} ${url} - HTTP ${res.status()}`);
    }
  });
  return problems;
}

export const test = base.extend<{ problems: Problems }>({
  problems: async ({ page }, use) => {
    const problems = track(page);
    await use(problems);
    // Checked after the test body; soft so that all categories are reported together.
    expect.soft(problems.pageErrors, 'uncaught page errors').toEqual([]);
    expect.soft(problems.console, 'console errors').toEqual([]);
    expect.soft(problems.failedRequests, 'failed network requests').toEqual([]);
  },
});

export { expect, track };
