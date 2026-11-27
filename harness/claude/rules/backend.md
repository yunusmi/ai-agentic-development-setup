---
paths:
  - "apps/api/**"
  - "packages/database/**"
---

<!-- EXAMPLE rule. Edit `paths` and the content for your project. The file is loaded automatically
     when Claude works with files matching `paths`; keep each rules file short and specific. -->

# Backend rules (example)

- Public API changes are additive only; released clients keep working.
- Validation schemas are the single source of truth for request validation.
- Errors use the project's typed error class; no swallowed `catch`.
- Migrations are reversible; procedure - skill `database-migration`.
- Heavy work runs off the request path (queue/worker); no N+1 queries.
- Logs never contain secrets or personal data.
