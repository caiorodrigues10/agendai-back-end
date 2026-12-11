ALTER TABLE "services" ADD COLUMN "imageUrl" TEXT;

-- Preenche somente os cinco serviços padrão de barbearias já existentes.
-- Fotos gratuitas do Pexels; imagens escolhidas pelo dono não são substituídas.
UPDATE "services" AS s
SET "imageUrl" = CASE s."name"
  WHEN 'Corte' THEN 'https://images.pexels.com/photos/13138585/pexels-photo-13138585.jpeg?auto=compress&cs=tinysrgb&w=640'
  WHEN 'Barba' THEN 'https://images.pexels.com/photos/5568412/pexels-photo-5568412.jpeg?auto=compress&cs=tinysrgb&w=640'
  WHEN 'Corte + barba' THEN 'https://images.pexels.com/photos/9992818/pexels-photo-9992818.jpeg?auto=compress&cs=tinysrgb&w=640'
  WHEN 'Sobrancelha' THEN 'https://images.pexels.com/photos/8558244/pexels-photo-8558244.jpeg?auto=compress&cs=tinysrgb&w=640'
  WHEN 'Pigmentação de barba' THEN 'https://images.pexels.com/photos/13810876/pexels-photo-13810876.jpeg?auto=compress&cs=tinysrgb&w=640'
  WHEN 'Corte degradê' THEN 'https://images.pexels.com/photos/13138585/pexels-photo-13138585.jpeg?auto=compress&cs=tinysrgb&w=640'
  WHEN 'Barba terapia' THEN 'https://images.pexels.com/photos/5568412/pexels-photo-5568412.jpeg?auto=compress&cs=tinysrgb&w=640'
  WHEN 'Corte infantil' THEN 'https://images.pexels.com/photos/7697358/pexels-photo-7697358.jpeg?auto=compress&cs=tinysrgb&w=640'
  WHEN 'Combo completo' THEN 'https://images.pexels.com/photos/9992818/pexels-photo-9992818.jpeg?auto=compress&cs=tinysrgb&w=640'
END
FROM "barbershops" AS b
WHERE s."barbershopId" = b."id"
  AND b."businessSegment" = 'BARBERSHOP'
  AND s."imageUrl" IS NULL
  AND s."name" IN ('Corte', 'Barba', 'Corte + barba', 'Sobrancelha', 'Pigmentação de barba', 'Corte degradê', 'Barba terapia', 'Corte infantil', 'Combo completo');
