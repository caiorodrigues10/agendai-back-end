-- Sessões do portal do cliente ainda com hash bcrypt deixam de ser aceitas.
-- Quem usava uma delas precisa entrar de novo com o código.
UPDATE "client_sessions"
SET "revokedAt" = NOW()
WHERE "revokedAt" IS NULL
  AND ("accessTokenHash" LIKE '$2%' OR "refreshTokenHash" LIKE '$2%');
