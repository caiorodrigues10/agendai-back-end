# Inventário de pacotes — Backend (agendai-back-end)

> Fonte: `package.json`. Transitivas ficam no lockfile.
> Atualize no mesmo PR que alterar dependências.

**Versão do app:** `1.0.0`

## dependencies

| Pacote | Versão | Categoria | Finalidade | Evidência de uso |
|---|---|---|---|---|
| `@e965/xlsx` | `^0.20.3` | Planilhas | Leitura de `.xls` (BIFF8) — mirror do SheetJS CE 0.20.3 (o `xlsx` do registry está parado em 0.18.5, com CVE) | modules/dataImport/utils/xlsParser.ts |
| `@fastify/cookie` | `^9.4.0` | HTTP | Cookies | app Fastify |
| `@fastify/cors` | `^9.0.1` | HTTP | CORS | app.ts |
| `@fastify/helmet` | `^11.1.1` | HTTP | Headers de segurança | app.ts |
| `@fastify/multipart` | `^8.3.1` | HTTP | Upload multipart | logo/avatar |
| `@fastify/rate-limit` | `^9.1.0` | HTTP | Rate limit | app.ts |
| `@fastify/swagger` | `^8.15.0` | HTTP | OpenAPI | app |
| `@fastify/swagger-ui` | `^4.1.0` | HTTP | UI Swagger | app |
| `@fastify/websocket` | `^10.0.1` | Realtime | WebSocket | ws.routes.ts |
| `@google-cloud/storage` | `^7.21.0` | Storage | GCS | GcsStorageProvider |
| `@opentelemetry/api` | `^1.9.0` | Observabilidade | API OTEL | instrumentação |
| `@opentelemetry/exporter-prometheus` | `^0.56.0` | Observabilidade | Métricas Prometheus | OTEL_ENABLED |
| `@opentelemetry/instrumentation-dns` | `^0.64.0` | Observabilidade | Instr. DNS | OTEL |
| `@opentelemetry/instrumentation-fastify` | `^0.57.0` | Observabilidade | Instr. Fastify | OTEL |
| `@opentelemetry/instrumentation-http` | `^0.221.0` | Observabilidade | Instr. HTTP | OTEL |
| `@opentelemetry/instrumentation-ioredis` | `^0.70.0` | Observabilidade | Instr. ioredis (repo usa ioredis 6; a instr. `redis-4` não pega) | OTEL |
| `@opentelemetry/instrumentation-pg` | `^0.73.0` | Observabilidade | Instr. PG | OTEL |
| `@opentelemetry/instrumentation-redis-4` | `^0.49.0` | Observabilidade | Instr. Redis | OTEL |
| `@opentelemetry/resources` | `^1.30.0` | Observabilidade | Resources OTEL | OTEL |
| `@opentelemetry/sdk-node` | `^0.56.0` | Observabilidade | SDK Node OTEL | OTEL |
| `@opentelemetry/semantic-conventions` | `^1.30.0` | Observabilidade | Convenções semânticas | OTEL |
| `@prisma/adapter-pg` | `6.4.0` | Persistência | Adapter Prisma → pg | libs/prismaClient.ts |
| `@prisma/client` | `6.4.0` | Persistência | Cliente ORM 6.4.0 | repositórios |
| `@resvg/resvg-js` | `^2.6.2` | Mídia | Rasterização SVG | posts / imagens |
| `@sentry/node` | `^9.0.0` | Observabilidade | Erro tracking | SENTRY_DSN |
| `@sentry/profiling-node` | `^9.0.0` | Observabilidade | Profiling Sentry | Sentry |
| `@upstash/redis` | `^1.38.3` | Cache | Redis Upstash | quando REDIS/Upstash configurado |
| `bcryptjs` | `^2.4.3` | Auth | Hash de senha | BcryptHashProvider |
| `bullmq` | `^6.0.9` | Filas | Jobs Redis | email / whatsapp queues |
| `busboy` | `^1.6.0` | HTTP | Parse multipart | uploads |
| `cloudinary` | `^2.11.0` | Storage | Upload/fallback de imagens (SDK v2) | CloudinaryStorageProvider.ts |
| `dayjs` | `^1.11.13` | Datas | Datas/horários | DayjsDateProvider |
| `disposable-email-domains` | `^1.0.62` | Auth | Bloqueio e-mails descartáveis | emailValidationService |
| `exceljs` | `^4.4.0` | Planilhas | Leitura/escrita de `.xlsx` | modules/dataImport (parser e modelo em branco), modules/dataExport (geração de planilhas) |
| `pdfkit` | `^0.20.2` | PDF | Geração de relatório em PDF | modules/dataExport |
| `archiver` | `^7.0.1` | Zip | Geração de .zip (exportação CSV) | modules/dataExport |
| `fastify` | `^4.26.2` | HTTP | Framework HTTP | server/app |
| `fast-xml-parser` | `^5.11.2` | XML | Leitura do `content.xml` do OpenDocument (`.ods`) | modules/dataImport/utils/odsParser.ts |
| `google-auth-library` | `^11.0.2` | Auth | OAuth Google | Google login |
| `ioredis` | `^6.0.0` | Cache | Cliente Redis | REDIS_URL / BullMQ |
| `jsonwebtoken` | `^9.0.2` | Auth | JWT | authenticate / refresh |
| `jszip` | `^3.10.2` | Zip | Leitura do container ZIP (`.ods`, `.xlsm`) | modules/dataImport/utils/odsParser.ts |
| `mercadopago` | `^3.1.0` | Pagamentos | SDK Mercado Pago | MercadoPagoService (há também fetch direto) |
| `node-cron` | `^4.6.0` | Jobs | Cron in-process | appointmentReminders / postPublisher |
| `node-forge` | `^1.4.5` | Certificado | Leitura e validade do certificado A1 (.pfx) | modules/invoices |
| `pg` | `^8.20.0` | Persistência | Driver PostgreSQL | Prisma adapter |
| `pino` | `^9.4.0` | Logs | Logger | Fastify logger |
| `pino-pretty` | `^13.1.3` | Logs | Pretty print | dev |
| `qrcode` | `^1.5.4` | Mídia | Geração da matriz QR dos designs de posts | posts/templates/_design/primitives/qr.ts |
| `reflect-metadata` | `^0.2.2` | DI | Metadata TSyringe | container |
| `resend` | `^6.18.1` | E-mail | Envio transacional | ResendEmailProvider |
| `satori` | `0.63.2` | Mídia | Layout → SVG (glifos em path) do motor de camadas | posts/templates/_engine/render.ts |
| `sharp` | `^0.35.5` | Mídia | Decodificação/validação de imagens (dimensões, EXIF) | shared/utils/imageValidation.ts |
| `tesseract.js` | `^7.0.0` | OCR | Leitura de texto em imagem (roda local, sem rede) | modules/dataImport/ocr (extrator e worker) |
| `tsconfig-paths` | `^4.2.0` | Build | Aliases runtime | tsx/dev |
| `unpdf` | `^2.1.0` | PDF | Extração de texto posicionado de PDF | modules/dataImport/utils/pdfParser.ts |
| `tsyringe` | `^4.8.0` | DI | Injeção de dependências | shared/container |
| `web-push` | `^4.0.0` | Notificações | Envio de push via VAPID/Web Push | notifications/infra/webPush.ts |
| `zod` | `^3.23.8` | Validação | Schemas HTTP | modules/*/schemas |

## devDependencies

| Pacote | Versão | Categoria | Finalidade | Evidência de uso |
|---|---|---|---|---|
| `@eslint/js` | `^9.39.5` | Lint | Regras recomendadas do ESLint | eslint.config.mjs |
| `@testcontainers/postgresql` | `^12.1.0` | Testes | Postgres em container | test:integration:containers |
| `@types/bcryptjs` | `^2.4.6` | Tipos | Tipagens bcryptjs | tsc |
| `@types/busboy` | `^1.5.4` | Tipos | Tipagens busboy | tsc |
| `@types/jsonwebtoken` | `^9.0.6` | Tipos | Tipagens JWT | tsc |
| `@types/node` | `^22.19.20` | Tipos | Tipagens Node | tsc |
| `@types/node-cron` | `^3.0.11` | Tipos | Tipagens cron | tsc |
| `@types/node-forge` | `^1.3.14` | Tipos | Tipagens node-forge | tsc |
| `@types/web-push` | `^3.6.4` | Tipos | Tipagens web-push | tsc |
| `@types/archiver` | `^6.0.4` | Tipos | Tipagens archiver | tsc |
| `@types/pdfkit` | `^0.17.7` | Tipos | Tipagens pdfkit | tsc |
| `@types/pg` | `^8.18.0` | Tipos | Tipagens pg | tsc |
| `@types/qrcode` | `^1.5.6` | Tipos | Tipagens qrcode | tsc |
| `@types/ws` | `^8.18.1` | Tipos | Tipagens WS | tsc |
| `dependency-cruiser` | `^18.7.2` | Arquitetura | Regras de dependência entre módulos (Clean Architecture) | npm run architecture:check / .dependency-cruiser.cjs |
| `dotenv-cli` | `^11.0.0` | Testes | Env em scripts de teste | test:integration* |
| `eslint` | `^9.39.5` | Lint | Análise estática | npm run lint |
| `eslint-config-prettier` | `^10.1.8` | Lint | Evita conflitos com o Prettier | eslint.config.mjs |
| `prettier` | `^3.9.6` | Formatação | Formatação de TypeScript | npm run format |
| `prisma` | `6.4.0` | Persistência | CLI Prisma 6.4.0 | migrate/generate |
| `tsup` | `^8.3.5` | Build | Bundler produção | npm run build |
| `tsx` | `^4.19.2` | Dev | Execução TS | npm run dev / seed |
| `typescript` | `^5.7.2` | Core | Compilador | typecheck |
| `typescript-eslint` | `^8.68.0` | Lint | Análise e regras de TypeScript | eslint.config.mjs |
| `vite-tsconfig-paths` | `^6.0.5` | Testes | Aliases Vitest | vitest.config.mts |
| `vitest` | `^4.0.18` | Testes | Runner de testes | npm test / test:unit |

## overrides

| Pacote | Versão | Motivo |
|---|---|---|
| `exceljs` → `uuid` | `^11.1.1` | O `exceljs@4.4.0` declara `uuid@^8.3.0`, que o npm marca como depreciada ("uuid@10 and below is no longer supported"). O override sobe a dependência transitiva para a linha 11 (CommonJS, compatível com o Node em uso) e roda sem alteração no `exceljs`: leitura do `.xlsx` e geração do modelo em branco foram validadas pelo teste de integração e pelo e2e. |

> O `exceljs` só é usado pelo assistente de importação de planilhas
> (`src/modules/dataImport/`): leitura do `.xlsx` enviado pelo dono e geração do
> modelo em branco. O `.csv` é lido pelo parser próprio do módulo.


