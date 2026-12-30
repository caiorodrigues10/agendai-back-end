-- Enxuga filas infladas: mantém no máximo 5.000 pendentes por campanha.
-- Os contatos removidos da fila continuam NEW e entram nos próximos lotes.
DELETE FROM "outreach_campaign_recipients"
WHERE "id" IN (
  SELECT "id" FROM (
    SELECT r."id", ROW_NUMBER() OVER (PARTITION BY r."campaignId" ORDER BY r."createdAt", r."id") AS posicao
    FROM "outreach_campaign_recipients" r
    JOIN "outreach_campaigns" c ON c."id" = r."campaignId"
    WHERE r."status" = 'PENDING' AND c."status" IN ('RUNNING', 'PAUSED')
  ) fila
  WHERE posicao > 5000
);

UPDATE "outreach_campaigns" c
SET "recipientCount" = (SELECT COUNT(*) FROM "outreach_campaign_recipients" r WHERE r."campaignId" = c."id")
WHERE c."status" IN ('RUNNING', 'PAUSED');
