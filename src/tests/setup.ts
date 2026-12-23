import "reflect-metadata";

process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-key-that-is-at-least-32-chars-long";
process.env.JWT_EXPIRES_IN = "15m";
process.env.JWT_REFRESH_EXPIRES_IN = "30d";
process.env.ASAAS_WEBHOOK_TOKEN = "test-webhook-token-that-is-at-least-32-chars-long";
process.env.ALLOW_INSECURE_WEBHOOKS = "true";
process.env.REDIS_URL = process.env.REDIS_URL || "redis://localhost:6380";
// Módulo de Posts (Design v3): default do produto é DESLIGADO, mas a suíte
// existente cobre o módulo ligado. O harness liga a flag para todos os testes
// (comportamento atual preservado); os testes da flag desligada a sobrescrevem
// em runtime (`isPostsEnabled()` lê o process.env a cada chamada).
process.env.POSTS_ENABLED = process.env.POSTS_ENABLED || "true";
// Instância Evolution da plataforma (mensagens ao cliente): as notificações de
// agenda, fila e fiado usam a env global em vez da instância do salão.
process.env.EVOLUTION_INSTANCE_NAME = process.env.EVOLUTION_INSTANCE_NAME || "test-instance";
