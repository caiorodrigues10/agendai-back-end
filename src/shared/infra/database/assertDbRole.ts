type RoleRow = { role: string; rolsuper: boolean; rolbypassrls: boolean };

type RawClient = {
  $queryRaw(query: TemplateStringsArray): PromiseLike<unknown>;
};

type Logger = { warn(obj: unknown, msg: string): void };

/**
 * Superuser e BYPASSRLS ignoram as políticas de RLS. Avisa em produção e,
 * com DB_REQUIRE_RLS=true, recusa o boot.
 */
export async function assertDbRole(
  client: RawClient,
  logger: Logger,
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  const required = env.DB_REQUIRE_RLS === "true";
  if (!required && env.NODE_ENV !== "production") return;

  let rows: RoleRow[];
  try {
    rows = (await client.$queryRaw`
      SELECT rolname AS role, rolsuper, rolbypassrls
      FROM pg_roles WHERE rolname = current_user
    `) as RoleRow[];
  } catch (error) {
    if (required) throw error;
    logger.warn({ error }, "Não foi possível verificar o papel do banco");
    return;
  }
  const current = rows[0];
  if (current && !current.rolsuper && !current.rolbypassrls) return;

  const message =
    "O papel do DATABASE_URL ignora RLS (superuser/BYPASSRLS). Veja scripts/create-app-role.sql.";
  if (required) throw new Error(message);
  logger.warn({ role: current?.role }, message);
}
