-- Índices para a retenção do cron `cleanOldLogs` (limpeza em lote de 1000).
--
-- Cada limpeza filtra SOMENTE pela coluna de data da tabela, então o índice
-- precisa ter essa coluna à esquerda. Os compostos existentes
-- (barbershopId+createdAt, status+createdAt, ...) não servem para esse filtro.
--
-- Sem alteração de dados, constraints ou colunas — só CREATE INDEX.

CREATE INDEX "ai_intent_logs_loggedAt_idx" ON "ai_intent_logs"("loggedAt");

CREATE INDEX "email_delivery_logs_createdAt_idx" ON "email_delivery_logs"("createdAt");

CREATE INDEX "notification_provider_events_createdAt_idx" ON "notification_provider_events"("createdAt");

CREATE INDEX "daily_weather_logs_createdAt_idx" ON "daily_weather_logs"("createdAt");

CREATE INDEX "owner_bot_action_logs_createdAt_idx" ON "owner_bot_action_logs"("createdAt");

CREATE INDEX "showcase_events_createdAt_idx" ON "showcase_events"("createdAt");

-- Conversas encerradas antigas: filtro status IN (...) + "lastMessageAt" < corte.
CREATE INDEX "ai_conversations_status_lastMessageAt_idx" ON "ai_conversations"("status", "lastMessageAt");
