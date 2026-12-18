-- Executar em banco descartável com permissão para criar role. Todas as alterações são revertidas.
BEGIN;
DO $$
BEGIN
  IF EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND policyname = 'tenant_isolation'
      AND position($old$(current_setting('app.current_barbershop_id'::text, true))::uuid$old$ IN qual) > 0
  ) THEN RAISE EXCEPTION 'conversão de UUID sem NULLIF'; END IF;
END $$;
CREATE ROLE ag_review_tenant NOLOGIN NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO ag_review_tenant;
GRANT SELECT, INSERT, UPDATE, DELETE ON fiscal_tasks TO ag_review_tenant;
INSERT INTO barbershops(id,name,whatsapp,"updatedAt") VALUES
 ('11111111-0000-4000-9000-111111111111','A','11999990001',now()),
 ('22222222-0000-4000-9000-222222222222','B','11999990002',now());
SET LOCAL ROLE ag_review_tenant;
INSERT INTO fiscal_tasks(id,"barbershopId","sourceId",kind) VALUES
 ('probe-a','11111111-0000-4000-9000-111111111111',gen_random_uuid(),'expiry'),
 ('probe-b','22222222-0000-4000-9000-222222222222',gen_random_uuid(),'expiry');
SET LOCAL app.current_barbershop_id='11111111-0000-4000-9000-111111111111';
DO $$
BEGIN
  IF (SELECT count(*) FROM fiscal_tasks WHERE id IN ('probe-a','probe-b')) <> 1 OR
     NOT EXISTS (SELECT FROM fiscal_tasks WHERE id='probe-a') THEN RAISE EXCEPTION 'leitura indevida'; END IF;
  UPDATE fiscal_tasks SET attempts=1 WHERE id='probe-b';
  IF FOUND THEN RAISE EXCEPTION 'alteração indevida'; END IF;
  BEGIN
    INSERT INTO fiscal_tasks(id,"barbershopId","sourceId",kind)
    VALUES ('probe-c','22222222-0000-4000-9000-222222222222',gen_random_uuid(),'expiry');
    RAISE EXCEPTION 'inserção indevida';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
SET LOCAL app.current_barbershop_id='22222222-0000-4000-9000-222222222222';
SELECT current_user, id, attempts FROM fiscal_tasks WHERE id IN ('probe-a','probe-b');
RESET ROLE;
GRANT SELECT, INSERT, UPDATE, DELETE ON audit_logs,tickets,tasks,user_sessions,push_subscriptions TO ag_review_tenant;
INSERT INTO users(id,name,email,password,"updatedAt") VALUES
 ('aaaaaaaa-0000-4000-9000-111111111111','A','probe-tenant@example.invalid','disabled',now());
SET LOCAL ROLE ag_review_tenant;
SET LOCAL app.current_barbershop_id='';
SET LOCAL app.rls_initialized='on';
DO $$
DECLARE
  u uuid := 'aaaaaaaa-0000-4000-9000-111111111111';
  a uuid := '11111111-0000-4000-9000-111111111111';
  b uuid := '22222222-0000-4000-9000-222222222222';
  shops uuid[] := ARRAY[a,b,NULL];
  t text;
  total int;
  new_id uuid := gen_random_uuid();
BEGIN
  FOR n IN 1..3 LOOP
    INSERT INTO audit_logs(id,"userId","barbershopId",action,resource)
      VALUES(coalesce(shops[n],u),u,shops[n],'probe','probe');
    INSERT INTO tickets(id,protocol,title,description,"createdById","barbershopId","updatedAt")
      VALUES(coalesce(shops[n],u),'probe-'||n,'probe','probe',u,shops[n],now());
    INSERT INTO tasks(id,title,"createdById","barbershopId","updatedAt")
      VALUES(coalesce(shops[n],u),'probe',u,shops[n],now());
    INSERT INTO user_sessions(id,"userId","barbershopId","expiresAt")
      VALUES(coalesce(shops[n],u),u,shops[n],now());
    INSERT INTO push_subscriptions(id,"userId","barbershopId",endpoint,p256dh,auth,"updatedAt")
      VALUES(coalesce(shops[n],u),u,shops[n],'https://example.invalid/'||n,'key','auth',now());
  END LOOP;
  FOREACH t IN ARRAY ARRAY['audit_logs','tickets','tasks','user_sessions','push_subscriptions'] LOOP
    PERFORM set_config('app.current_barbershop_id','',true);
    PERFORM set_config('app.rls_initialized','',true);
    EXECUTE format('SELECT count(*) FROM %I WHERE id IN ($1,$2,$3)',t) INTO total USING a,b,u;
    IF total <> 0 THEN RAISE EXCEPTION 'contexto reutilizado em %',t; END IF;
    PERFORM set_config('app.rls_initialized','on',true);
    PERFORM set_config('app.current_barbershop_id',a::text,true);
    PERFORM set_config('app.current_user_id',b::text,true);
    EXECUTE format('SELECT count(*) FROM %I WHERE id IN ($1,$2,$3)',t) INTO total USING a,b,u;
    IF total <> 1 THEN RAISE EXCEPTION 'leitura indevida em %',t; END IF;
    BEGIN
      EXECUTE format('UPDATE %I SET "barbershopId"=$1 WHERE id=$2',t) USING b,a;
      RAISE EXCEPTION 'troca de salão aceita em %',t;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    PERFORM set_config('app.current_user_id',u::text,true);
    EXECUTE format('SELECT count(*) FROM %I WHERE id IN ($1,$2,$3)',t) INTO total USING a,b,u;
    IF total <> (CASE WHEN t IN ('user_sessions','push_subscriptions') THEN 2 ELSE 1 END)
      THEN RAISE EXCEPTION 'acesso pessoal incorreto em %',t; END IF;
  END LOOP;
  INSERT INTO audit_logs(id,"userId",action,resource) VALUES(new_id,u,'probe','probe');
  IF NOT EXISTS (SELECT FROM audit_logs WHERE id=new_id AND "barbershopId"=a)
    THEN RAISE EXCEPTION 'auditoria sem salão'; END IF;
END $$;
RESET ROLE;
SELECT count(*) AS tenant, count(*) filter(where relrowsecurity) AS rls, count(*) filter(where relforcerowsecurity) AS forced, array_agg(relname) filter(where not relrowsecurity) AS missing
FROM pg_class JOIN pg_attribute a ON a.attrelid=oid WHERE a.attname='barbershopId' AND relkind='r';
ROLLBACK;
