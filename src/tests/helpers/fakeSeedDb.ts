type Row = Record<string, unknown>;
type StoredRow = Row & { id: string };
type Query = { where?: Row };

function whereMatches(row: Row, where?: Row | null): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, cond]) => {
    if (key === "OR") return (cond as Row[]).some(sub => whereMatches(row, sub));
    const value = row[key];
    if (cond === null) return value === null || value === undefined;
    if (typeof cond === "object" && !Array.isArray(cond)) {
      const c = cond as Row;
      if ("in" in c) return Array.isArray(c.in) && c.in.includes(value);
      if ("equals" in c) return value === c.equals;
      return false;
    }
    return value === cond;
  });
}

export function createFakeDelegate(uniqueBy: string[] = [], seedRows: StoredRow[] = []) {
  const rows: StoredRow[] = [...seedRows];
  let seq = 0;
  const nextId = () => `fake-${++seq}`;
  return {
    rows,
    async findFirst(args?: Query) {
      return rows.find(r => whereMatches(r, args?.where)) ?? null;
    },
    async findMany(args?: Query) {
      return rows.filter(r => whereMatches(r, args?.where));
    },
    async findUnique(args?: Query) {
      return rows.find(r => whereMatches(r, args?.where)) ?? null;
    },
    async findUniqueOrThrow(args?: Query) {
      const row = rows.find(r => whereMatches(r, args?.where));
      if (!row) {
        throw Object.assign(new Error("Record not found"), { code: "P2025" });
      }
      return row;
    },
    async create(args: { data: Row }) {
      const row = { id: nextId(), ...args.data };
      rows.push(row);
      return row;
    },
    async createMany(args: { data: Row[]; skipDuplicates?: boolean }) {
      let count = 0;
      for (const data of args.data) {
        if (args.skipDuplicates && uniqueBy.length > 0) {
          if (rows.some(r => uniqueBy.every(k => r[k] === data[k]))) continue;
        }
        rows.push({ id: nextId(), ...data });
        count += 1;
      }
      return { count };
    },
    async update(args: Query & { data: Row }) {
      const row = rows.find(r => whereMatches(r, args.where));
      if (!row) {
        throw Object.assign(new Error("Record not found"), { code: "P2025" });
      }
      Object.assign(row, args.data);
      return row;
    },
    async updateMany(args: Query & { data: Row }) {
      let count = 0;
      for (const row of rows) {
        if (whereMatches(row, args.where)) {
          Object.assign(row, args.data);
          count += 1;
        }
      }
      return { count };
    },
    async upsert(args: Query & { create: Row; update: Row }) {
      const row = rows.find(r => whereMatches(r, args.where));
      if (row) {
        Object.assign(row, args.update ?? {});
        return row;
      }
      const created = { id: nextId(), ...args.create };
      rows.push(created);
      return created;
    },
    async count(args?: Query) {
      return rows.filter(r => whereMatches(r, args?.where)).length;
    },
    async delete(args: Query) {
      const index = rows.findIndex(r => whereMatches(r, args.where));
      if (index === -1) {
        throw Object.assign(new Error("Record not found"), { code: "P2025" });
      }
      return rows.splice(index, 1)[0];
    },
  };
}

/**
 * Fake in-memory de PrismaClient/tx para specs de seed. Cobre apenas os
 * delegates/ops usados por seedBarbershopDefaults e prisma/seed.ts.
 */
export function createFakeSeedDb() {
  const rawValues: unknown[][] = [];
  const db = {
    user: createFakeDelegate(),
    plan: createFakeDelegate(),
    serviceCategory: createFakeDelegate(),
    service: createFakeDelegate(),
    schedule: createFakeDelegate(["barbershopId", "dayOfWeek"]),
    expenseCategory: createFakeDelegate(),
    productCategory: createFakeDelegate(["barbershopId", "name"]),
    product: createFakeDelegate(["barbershopId", "name"]),
    appointmentPolicy: createFakeDelegate(),
    barbershopEmailSettings: createFakeDelegate(),
    profitSettings: createFakeDelegate(),
    loyaltyProgram: createFakeDelegate(),
    notificationPreference: createFakeDelegate(["barbershopId", "channel", "type"]),
    barbershop: createFakeDelegate(),
    subscription: createFakeDelegate(),
    salonClient: createFakeDelegate(),
    $executeRaw: (...args: unknown[]) => {
      rawValues.push(args.slice(1));
      return Promise.resolve(0);
    },
  };
  return {
    db: {
      ...db,
      $transaction: async <T>(fn: (tx: typeof db) => Promise<T>): Promise<T> => fn(db),
    },
    rawValues,
  };
}
