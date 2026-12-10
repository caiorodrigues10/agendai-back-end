-- Nome do serviço e preço (centavos) opcionais na foto da galeria do perfil.
-- Idempotente: pode ser reaplicada (ADD COLUMN IF NOT EXISTS).
ALTER TABLE "post_media" ADD COLUMN IF NOT EXISTS "title" VARCHAR(120);
ALTER TABLE "post_media" ADD COLUMN IF NOT EXISTS "priceCents" INTEGER;
