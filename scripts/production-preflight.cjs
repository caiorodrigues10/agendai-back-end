// Verifica apenas DATABASE_URL do processo. Não carrega .env nem usa DIRECT_URL.
const { Client } = require("pg");

async function inspect(db) {
  await db.query("BEGIN READ ONLY");
  await db.query("SET LOCAL statement_timeout='5s'");
  await db.query("SET LOCAL lock_timeout='1s'");
  const {
    rows: [role],
  } = await db.query(`
    SELECT current_user=session_user AS "sameLogin",
      EXISTS(SELECT FROM pg_roles r WHERE (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb)
        AND (pg_has_role(current_user,r.oid,'MEMBER') OR pg_has_role(session_user,r.oid,'MEMBER'))) AS privileged,
      EXISTS(SELECT FROM pg_class c WHERE c.relnamespace='public'::regnamespace
        AND relkind IN ('r','p') AND pg_has_role(current_user,c.relowner,'MEMBER')) AS "ownsTables",
      has_schema_privilege('public','CREATE') AS "canCreate",
      has_table_privilege('public.appointments','INSERT') AND has_table_privilege('public.users','SELECT') AS "basicAccess",
      to_regclass('public.fiscal_tasks') IS NOT NULL AS "hasTasks",
      to_regclass('public.tax_invoices') IS NOT NULL AS "hasInvoices",
      EXISTS(SELECT FROM information_schema.columns WHERE table_schema='public' AND table_name='fiscal_tasks' AND column_name='issuer') AS "hasIssuer"
  `);
  let fiscal = null;
  if (role.hasTasks) {
    // Visão global explícita como no worker. Não imprime documentos nem IDs.
    await db.query(
      "SELECT set_config('app.current_barbershop_id','',true), set_config('app.rls_initialized','on',true)"
    );
    const invalidIssuer = role.hasIssuer
      ? "(t.issuer IS NULL OR nullif(t.issuer->>'cnpj','') IS NULL OR nullif(t.issuer->>'environment','') IS NULL)"
      : "true";
    const result = await db.query(`
      SELECT count(*)::int AS pending,
        count(*) FILTER (WHERE t.kind='paid' AND ${invalidIssuer})::int AS "missingIssuer",
        count(*) FILTER (WHERE s.id IS NULL)::int AS orphaned,
        count(*) FILTER (WHERE t."createdAt" < now() - interval '1 day')::int AS "olderThanDay"
      FROM public.fiscal_tasks t LEFT JOIN public.barbershops s ON t."barbershopId"=s.id
      WHERE t."completedAt" IS NULL`);
    fiscal = result.rows[0];
  }
  const ok =
    role.sameLogin &&
    !role.privileged &&
    !role.ownsTables &&
    !role.canCreate &&
    role.basicAccess &&
    role.hasInvoices &&
    role.hasIssuer &&
    fiscal?.missingIssuer === 0 &&
    fiscal.orphaned === 0 &&
    fiscal.olderThanDay === 0;
  return { ok, role, fiscal };
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL ausente");
  const url = new URL(process.env.DATABASE_URL);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  for (const key of ["ssl", "sslmode", "sslcert", "sslrootcert", "sslkey", "uselibpqcompat"])
    url.searchParams.delete(key);
  const db = new Client({
    connectionString: url.href,
    ssl: local ? false : { rejectUnauthorized: true },
    application_name: "agendai_preflight",
    connectionTimeoutMillis: 8000,
  });
  await db.connect();
  try {
    const report = await inspect(db);
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 2;
  } finally {
    await db.query("ROLLBACK").finally(() => db.end());
  }
}
main().catch((err) => {
  console.error("Falha na verificação do banco", err.code ?? err.name);
  process.exitCode = 1;
});
