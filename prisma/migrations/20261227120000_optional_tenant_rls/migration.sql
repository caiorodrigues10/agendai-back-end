BEGIN;
-- Somente o backend inicializa o contexto. Uma conexão sem SET LOCAL não é um job global.
-- Leituras e escritas de registros sem salão ficam reservadas ao contexto global explícito.
DO $$
DECLARE
  t text;
  client_role text;
  personal text;
BEGIN
  FOREACH t IN ARRAY ARRAY['audit_logs','tickets','tasks','user_sessions','push_subscriptions'] LOOP
    personal := CASE WHEN t IN ('user_sessions','push_subscriptions')
      THEN $clause$ OR (current_setting('app.rls_initialized', true) = 'on' AND "barbershopId" IS NULL AND "userId"::text = current_setting('app.current_user_id', true))$clause$
      ELSE '' END;
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format($policy$
      CREATE POLICY tenant_isolation ON public.%I USING (
        (current_setting('app.rls_initialized', true) = 'on'
          AND current_setting('app.current_barbershop_id', true) = '')
        OR "barbershopId" = NULLIF(current_setting('app.current_barbershop_id', true),'')::uuid
        %s
      )
    $policy$,t,personal);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC',t);
    FOR client_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated') LOOP
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I',t,client_role);
    END LOOP;
  END LOOP;
END $$;

-- Abrange também os caminhos de auditoria que usam o cliente transacional diretamente.
CREATE FUNCTION public.audit_inherit_tenant() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  NEW."barbershopId" := NULLIF(current_setting('app.current_barbershop_id', true), '')::uuid;
  RETURN NEW;
END $$;
CREATE TRIGGER audit_inherit_tenant BEFORE INSERT ON public.audit_logs FOR EACH ROW
WHEN (NEW."barbershopId" IS NULL) EXECUTE FUNCTION public.audit_inherit_tenant();
COMMIT;
