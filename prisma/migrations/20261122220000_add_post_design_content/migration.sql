-- Fase 2: conteúdo do dono persistido separadamente dos overrides de estilo.
ALTER TABLE "feed_posts" ADD COLUMN "designContent" JSONB;
