import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';

const { bootstrapAdmin, TARGET_EMAIL } = createRequire(import.meta.url)('./bootstrap-admin.cjs');
const password = () => randomBytes(24).toString('base64url');
const admin = () => ({
  id: 'admin-id', email: TARGET_EMAIL, role: 'MASTER_ADMIN', active: true,
  deletedAt: null, barbershopId: null, permissions: ['internal:all'], password: 'unchanged',
});

function database(existing: any = null, corruptVerification = false) {
  let user = existing;
  const tx = {
    user: {
      findUnique: vi.fn(async () => user),
      create: vi.fn(async ({ data }: any) => {
        user = { ...admin(), ...data, ...(corruptVerification ? { password: 'corrupted-hash' } : {}) };
        return { id: user.id };
      }),
    },
  };
  return { ...tx, $transaction: vi.fn(async (fn: any) => fn(tx)) };
}

describe('manual production admin bootstrap', () => {
  it('defaults to a read-only preview', async () => {
    const db = database();
    await expect(bootstrapAdmin(db)).resolves.toEqual({ status: 'would-create', email: 'admin@admin.com' });
    expect(db.user.create).not.toHaveBeenCalled();
  });

  it.each([undefined, '', 'short', ' '.repeat(16), '🔐'.repeat(19)])('rejects an invalid password before querying the DB', async (value) => {
    const db = database();
    await expect(bootstrapAdmin(db, { apply: true, password: value })).rejects.toThrow('BOOTSTRAP_ADMIN_PASSWORD');
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    { role: 'OWNER' }, { active: false }, { deletedAt: new Date() },
    { barbershopId: 'shop-id' }, { permissions: ['internal:dashboard:read'] },
  ])('refuses an email collision without promoting/reactivating the account', async (change) => {
    const db = database({ ...admin(), ...change });
    await expect(bootstrapAdmin(db, { apply: true, password: password() })).rejects.toThrow('Nenhum usuário foi promovido');
    expect(db.user.create).not.toHaveBeenCalled();
  });

  it('creates a full admin with a bcrypt hash and verifies it before returning', async () => {
    const db = database();
    const secret = password();
    await expect(bootstrapAdmin(db, { apply: true, password: secret })).resolves.toMatchObject({ status: 'created', email: TARGET_EMAIL });
    const stored = db.user.create.mock.calls[0][0].data;
    expect(stored.password).not.toBe(secret);
    expect(await bcrypt.compare(secret, stored.password)).toBe(true);
    expect(stored).toMatchObject({ role: 'MASTER_ADMIN', permissions: ['internal:all'], active: true });
    expect(db.user.findUnique).toHaveBeenCalledTimes(2);
  });

  it('does not reset an existing admin password on repeated execution', async () => {
    const db = database(admin());
    await expect(bootstrapAdmin(db, { apply: true, password: password() })).resolves.toMatchObject({ status: 'already-exists' });
    expect(db.user.create).not.toHaveBeenCalled();
    expect((await db.user.findUnique()).password).toBe('unchanged');
  });

  it('throws inside the transaction when persisted credentials do not verify', async () => {
    const db = database(null, true);
    await expect(bootstrapAdmin(db, { apply: true, password: password() })).rejects.toThrow('A verificação falhou');
  });
});
