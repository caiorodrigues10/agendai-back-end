-- Guarda o horário atual dos agendamentos futuros já existentes, para que uma
-- remarcação deles também avise a equipe (sem avisar nada agora).
UPDATE "appointments"
SET "teamNotice" = jsonb_build_object(
  'slot', to_char("date", 'YYYY-MM-DD') || ' ' || "time",
  'told', '[]'::jsonb, 'text', '[]'::jsonb, 'photos', '[]'::jsonb,
  'moved', '[]'::jsonb, 'cancelled', '[]'::jsonb
)
WHERE "status" = 'CONFIRMED' AND "teamNotice" IS NULL AND "date" >= CURRENT_DATE;
