---
paths:
  - "apps/web/**"
  - "packages/ui/**"
---

<!-- EXAMPLE rule. Edit `paths` and the content for your project. -->

# Frontend rules (example)

- Use shared UI components and design tokens; do not duplicate them per app.
- Cover empty, loading and error states; keep keyboard and screen-reader accessibility.
- All user-facing strings go through the i18n layer, never hard-coded.
- No secrets in client bundles; only variables meant to be public are exposed to the browser.
- Verify UI changes in a running app (skill `qa-live`).
