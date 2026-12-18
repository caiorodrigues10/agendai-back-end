-- Uma condição OR não garante a ordem de avaliação do cast no PostgreSQL.
-- Mantém os predicados distintos de tabelas filhas e das políticas sem acesso global.
DO $$
DECLARE
  p record;
  unsafe_cast constant text := $old$(current_setting('app.current_barbershop_id'::text, true))::uuid$old$;
  safe_cast constant text := $new$NULLIF(current_setting('app.current_barbershop_id', true), '')::uuid$new$;
BEGIN
  FOR p IN
    SELECT tablename, qual FROM pg_catalog.pg_policies
    WHERE schemaname = 'public' AND policyname = 'tenant_isolation'
      AND position(unsafe_cast IN qual) > 0
    ORDER BY tablename
  LOOP
    EXECUTE format('ALTER POLICY tenant_isolation ON public.%I USING (%s)',
                   p.tablename, replace(p.qual, unsafe_cast, safe_cast));
  END LOOP;
END $$;
