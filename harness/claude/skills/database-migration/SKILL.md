---
name: database-migration
description: Use ALWAYS for any database schema change (table, column, index, constraint, data move) and before writing a migration. Reversible migration, model registration, up -> down -> up on a local disposable DB, backward-compatible deploy order.
---

# database-migration

Generic procedure. Adapt the commands and file layout to your ORM/migration tool (Sequelize, Prisma, TypeORM, Alembic,
Flyway, Rails, ...) and record the concrete commands in `.claude/rules/backend.md`.

## When to activate
New table/column/index/constraint, data migration, type change.

## Rules
- Every migration is reversible (`down`/rollback implemented) and already-applied migrations are never edited.
- Register new models/entities wherever your project requires it (model index, module imports).
- Deploy order must stay backward compatible: the OLD code must work on the NEW schema. Add a column as nullable/with a default
  first, deploy code, tighten constraints later. Drop columns in a separate migration after the code that used them is gone.
- Use a transaction for multi-step changes where the database supports transactional DDL.
- Production migrations are run by the human owner only, after a backup (the guard denies agents any production access).

## Workflow
1. Change the model and write the migration (+ seed data if needed).
2. On a LOCAL DISPOSABLE database (own name per agent, never shared or production): migrate up -> roll back one step (down) ->
   migrate up again. All three must succeed; compare the schema after the first and last step.
3. Run the tests that touch the changed tables; add a test for new constraints/defaults.
4. Check old-code compatibility: list which running code paths read/write the changed columns and confirm they still work.
5. In the report: migration file, up/down/up results, compatibility notes, deploy order, rollback plan.

## Refusals and escalation
Cannot test reversibility (irreversible data loss) - say so explicitly and ask the owner. Never run migrations against a shared
or production database.
