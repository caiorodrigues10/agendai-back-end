# Claude

Antes de qualquer alteração neste repositório backend, leia **[AGENTS.md](./AGENTS.md)** e `docs/agents/`.

Arquitetura: Route → Controller → UseCase → contratos → infra. Prisma **6.4**. Valide as alterações com `npm run lint:changed` e `npm run format:check:changed`. Migrations de produção: `migrate deploy`.
