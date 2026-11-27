# Web QA starter kit (Playwright)

Real-browser checks at several viewports, light and dark, against a LOCAL app. Refuses non-local targets.

## Install (in the adopter project's e2e workspace)
```bash
npm i -D @playwright/test            # required
npm i -D @axe-core/playwright        # optional: only for tests/a11y.spec.ts
npx playwright install chromium      # or use the system Chrome: E2E_BROWSER_CHANNEL=chrome
```

## Configure
| Variable | Default | Meaning |
|---|---|---|
| `E2E_BASE_URL` | `http://localhost:3000` | app under test; must be local |
| `E2E_ALLOW_REMOTE` | unset | `1` allows a non-local host (disposable sandbox only, never production) |
| `E2E_BROWSER_CHANNEL` | unset | `chrome` / `msedge` to use an installed browser |
| `E2E_REDUCED_MOTION` | unset | `1` runs with `prefers-reduced-motion: reduce` |
| `E2E_VISUAL` | unset | `1` enables `visual.spec.ts` |
| `E2E_EXPLORE_MAX` | `15` | max pages for the crawl |

Adopt: edit `PAGES` in a11y/visual specs, the allowlists in `fixtures/console.ts`, selectors in `smoke.spec.ts`
(landmarks), and uncomment `webServer` in the config to auto-start the dev server.

## Projects (viewports)
`desktop` 1440x900, `laptop` 1280x800, `tablet` 768x1024, `tablet-landscape` 1024x768, `mobile` 390x844,
`mobile-small` 360x740, `desktop-dark` 1440x900 (dark). These are viewport emulations in Chromium, not real devices.

## Commands
```bash
E2E_BASE_URL=http://localhost:3000 npx playwright test                    # all projects
npx playwright test --project=mobile --project=desktop                    # chosen viewports
npx playwright test --grep @smoke                                         # tags: @smoke @a11y @explore @visual
E2E_VISUAL=1 npx playwright test --grep @visual --update-snapshots        # create/refresh baselines (review the diff!)
npx playwright test --ui                                                  # interactive
npx playwright show-report                                                # html report, traces on failure
```
