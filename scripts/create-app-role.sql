-- Cria o papel restrito usado pela API, worker e scheduler.
-- Rode com o DONO das tabelas (o mesmo do DIRECT_URL, que aplica as migrations):
--   psql "$DIRECT_URL" -v app_password='SENHA_FORTE' -f scripts/create-app-role.sql
-- Depois: DATABASE_URL = agendai_app, DIRECT_URL = dono.
\set ON_ERROR_STOP on

SELECT 'CREATE ROLE agendai_app LOGIN'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agendai_app') \gexec

ALTER ROLE agendai_app WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE
  PASSWORD :'app_password';

GRANT USAGE ON SCHEMA public TO agendai_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO agendai_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO agendai_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO agendai_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO agendai_app;
REVOKE INSERT, UPDATE, DELETE ON "_prisma_migrations" FROM agendai_app;
