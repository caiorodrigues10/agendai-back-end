// Operação manual de produção. Nunca executar automaticamente no startup.
const bcrypt = require('bcryptjs');
const TARGET_EMAIL = 'admin@admin.com';
class BootstrapError extends Error {}

function validatePassword(password) {
  if (typeof password !== 'string' || password.trim().length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
    throw new BootstrapError('Defina BOOTSTRAP_ADMIN_PASSWORD com 12 ou mais caracteres e no máximo 72 bytes.');
  }
}

function isAdmin(user) {
  return user && user.role === 'MASTER_ADMIN' && user.active && !user.deletedAt && !user.barbershopId
    && (user.permissions.length === 0 || user.permissions.includes('internal:all'));
}

async function bootstrapAdmin(client, { apply = false, password } = {}) {
  if (apply) validatePassword(password);
  return client.$transaction(async (tx) => {
    const existing = await tx.user.findUnique({ where: { email: TARGET_EMAIL } });
    if (existing) {
      if (!isAdmin(existing)) throw new BootstrapError('Este e-mail já pertence a outra conta. Nenhum usuário foi promovido ou alterado.');
      return { status: 'already-exists', email: TARGET_EMAIL };
    }
    if (!apply) return { status: 'would-create', email: TARGET_EMAIL };

    const hash = await bcrypt.hash(password, 12);
    const created = await tx.user.create({
      data: {
        name: 'Administrador', email: TARGET_EMAIL, password: hash,
        role: 'MASTER_ADMIN', active: true, permissions: ['internal:all'],
      },
      select: { id: true },
    });
    const verified = await tx.user.findUnique({ where: { email: TARGET_EMAIL } });
    if (!isAdmin(verified) || verified.id !== created.id || !(await bcrypt.compare(password, verified.password))) {
      throw new BootstrapError('A verificação falhou; a criação foi revertida.');
    }
    return { status: 'created', email: TARGET_EMAIL, id: verified.id };
  }, { isolationLevel: 'Serializable', timeout: 15000 });
}

async function main() {
  let client;
  try {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length === 1 && args[0] !== '--apply')) {
      throw new BootstrapError('Uso: npm run admin:bootstrap [-- --apply]');
    }
    const apply = args.includes('--apply');
    if (apply) validatePassword(process.env.BOOTSTRAP_ADMIN_PASSWORD);
    if (!process.env.DATABASE_URL) throw new BootstrapError('DATABASE_URL não configurada.');
    const target = new URL(process.env.DATABASE_URL);
    if (!['postgres:', 'postgresql:'].includes(target.protocol)) throw new BootstrapError('DATABASE_URL deve apontar para PostgreSQL.');
    if (!target.searchParams.has('connect_timeout')) target.searchParams.set('connect_timeout', '5');
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', databaseHost: target.hostname, email: TARGET_EMAIL }));
    const { PrismaClient } = require('@prisma/client');
    client = new PrismaClient({ datasources: { db: { url: target.toString() } } });
    const result = await bootstrapAdmin(client, { apply, password: process.env.BOOTSTRAP_ADMIN_PASSWORD });
    console.log(JSON.stringify(result));
  } catch (error) {
    // Não imprimir erros Prisma: podem conter argumentos e dados da conexão.
    console.error(error instanceof BootstrapError ? error.message : 'Bootstrap não concluído. Verifique conexão, permissões e schema do banco; nenhum acesso foi confirmado.');
    process.exitCode = 1;
  } finally {
    if (client) await client.$disconnect().catch(() => {});
  }
}

module.exports = { bootstrapAdmin, TARGET_EMAIL, BootstrapError };
if (require.main === module) main();
