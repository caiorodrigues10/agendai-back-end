---
name: postgresql-code-review
description: Review PostgreSQL and Prisma schema, migration, query, transaction, and tenant-isolation changes in Agenda Já. Use when database behavior or persistence code changes.
---

# PostgreSQL code review for Agenda Já

Adapted from [github/awesome-copilot postgresql-code-review](https://github.com/github/awesome-copilot/tree/main/skills/postgresql-code-review), under the MIT license. See [LICENSE](./LICENSE).

## Review the real project contract

1. Read the backend `AGENTS.md`, `docs/agents/ARCHITECTURE.md`, and relevant business rules before reviewing persistence changes.
2. The database is PostgreSQL, accessed through Prisma 6.4 and `@prisma/adapter-pg`. Review Prisma schema, migrations, repositories, use cases, and tests together.
3. Treat PostgreSQL features as options, not a checklist. Do not prescribe `CITEXT`, enums, JSONB, arrays, RLS, triggers, or custom SQL types without evidence they fit the existing schema, workload, and migration history.

## Review checklist

- Check nullability, uniqueness, foreign keys, `onDelete`, defaults, and indexes against actual read/write patterns and domain invariants.
- For tenant-owned data, trace tenant scoping through the route/auth context, `setRlsContext` where applicable, repository queries, and database policies. Do not assume one layer replaces the others.
- Confirm financial, inventory, receivable, commission, and payment invariants remain atomic across all writes.
- Check that migrations preserve existing data, match `schema.prisma`, and have an explicit safe rollout path. Production uses `prisma migrate deploy`, never `db push`.
- Do not run `prisma db pull` over uncommitted schema edits. Do not make schema or data changes in a live database during review.
- Unit mocks do not validate PostgreSQL-specific behavior. Use the existing integration/Testcontainers tests when a query or constraint needs real-Postgres evidence.
- Consider query plans and specialized indexes only for demonstrated performance needs; do not add indexes or PostgreSQL-specific types speculatively.

## Report evidence

- Report concrete findings with severity, affected file/line, and the data-integrity or operational impact.
- Separate static evidence from checks that require a database.
- Use read-only schema/migration validation unless the user explicitly authorizes a migration or data mutation.
- Do not modify files during review unless the user asks for fixes.
