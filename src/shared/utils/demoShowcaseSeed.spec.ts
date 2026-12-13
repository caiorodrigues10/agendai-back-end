import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import {
  addDaysToCivilDate,
  assertDemoShowcaseSeedAllowed,
  civilDateToUtcDate,
  demoMediaGalleryLimitFailure,
  demoShowcaseBusinessEmails,
  demoShowcaseUuid,
  prepareDemoShowcaseMedia,
  resolveDemoShowcaseServicesForRefresh,
  saoPauloCivilDate,
  seedDemoShowcaseMedia,
} from "./demoShowcaseSeed";
import type { DemoShowcaseManifestBusiness } from "./demoShowcaseAssets";
import {
  demoMediaPhotoFileKey,
  demoMediaPhotoPublicId,
  demoMediaPostMediaUuid,
  demoMediaProductPublicId,
} from "./demoShowcaseMedia";
import { demoProductId } from "./demoShowcaseDensity";

const LOCAL_ENV: NodeJS.ProcessEnv = {
  SEED_DEMO: "true",
  NODE_ENV: "development",
  DATABASE_URL: "postgresql://user:pass@localhost:5442/agendai",
  DIRECT_URL: "postgresql://user:pass@localhost:5442/agendai",
};

const business: DemoShowcaseManifestBusiness = {
  id: "barbearia",
  segmento: "BARBERSHOP",
  pasta: "Barbearia",
  logo: "logo.png",
  banner: "banner.png",
  confirmar: true,
  extras: [],
};

describe("demoShowcaseSeed — UUIDs determinísticos", () => {
  it("gera UUID válido e estável para a mesma chave", () => {
    const first = demoShowcaseUuid("d1a0b001", "demo-showcase:shop:barbearia");
    const second = demoShowcaseUuid("d1a0b001", "demo-showcase:shop:barbearia");
    expect(first).toBe(second);
    expect(first).toMatch(
      /^[0-9a-f]{8}-5000-4000-8000-[0-9a-f]{12}$/u,
    );
  });

  it("gera UUIDs diferentes por namespace e por chave", () => {
    const shop = demoShowcaseUuid("d1a0b001", "demo-showcase:shop:barbearia");
    const owner = demoShowcaseUuid("d1a0b002", "demo-showcase:shop:barbearia");
    const other = demoShowcaseUuid("d1a0b001", "demo-showcase:shop:cilios");
    expect(shop).not.toBe(owner);
    expect(shop).not.toBe(other);
  });

  it("rejeita namespace que não seja hex de 8 dígitos", () => {
    expect(() => demoShowcaseUuid("nope", "key")).toThrow(/Namespace de UUID inválido/u);
    expect(() => demoShowcaseUuid("d1a0b00", "key")).toThrow(/Namespace de UUID inválido/u);
  });
});

describe("demoShowcaseSeed — datas de São Paulo", () => {
  it("converte instante UTC para a data civil em America/Sao_Paulo", () => {
    // 02:00 UTC = 23:00 do dia anterior em São Paulo (UTC-3).
    expect(saoPauloCivilDate(new Date("2026-06-10T02:00:00.000Z"))).toBe("2026-06-09");
    expect(saoPauloCivilDate(new Date("2026-06-10T12:00:00.000Z"))).toBe("2026-06-10");
  });

  it("soma dias na data civil atravessando mês e ano", () => {
    expect(addDaysToCivilDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysToCivilDate("2026-02-28", 1)).toBe("2026-03-01");
    expect(addDaysToCivilDate("2026-06-10", 0)).toBe("2026-06-10");
  });

  it("gera Date à meia-noite UTC para a data civil (@db.Date do Prisma)", () => {
    const date = civilDateToUtcDate("2026-06-10");
    expect(date.toISOString()).toBe("2026-06-10T00:00:00.000Z");
  });

  it("hoje e amanhã são dias consecutivos", () => {
    const today = saoPauloCivilDate(new Date());
    const tomorrow = addDaysToCivilDate(today, 1);
    expect(tomorrow > today).toBe(true);
    expect(civilDateToUtcDate(tomorrow).getTime() - civilDateToUtcDate(today).getTime()).toBe(
      24 * 60 * 60 * 1000,
    );
  });
});

describe("demoShowcaseSeed — e-mails dos tenants demo", () => {
  it("gera 3 e-mails ASCII (dono + 2 profissionais) e estáveis", () => {
    const emails = demoShowcaseBusinessEmails(business);
    expect(emails).toHaveLength(3);
    expect(emails[0]).toBe("demo+owner.barbearia@agendai.local");
    expect(emails[1]).toMatch(/^demo\+staff\.barbearia\.[01]@agendai\.local$/u);
    for (const email of emails) {
      expect(email).toMatch(/^[\x20-\x7E]+$/u); // sem Unicode
      expect(email).toBe(email.toLowerCase());
    }
    expect(new Set(demoShowcaseBusinessEmails(business)).size).toBe(3);
  });

  it("não colide com outro negócio do manifesto", () => {
    const other: DemoShowcaseManifestBusiness = { ...business, id: "cilios" };
    const emails = new Set([...demoShowcaseBusinessEmails(business), ...demoShowcaseBusinessEmails(other)]);
    expect(emails.size).toBe(6);
  });
});

describe("demoShowcaseSeed — guardas de ambiente", () => {
  it("recusa sem SEED_DEMO=true", () => {
    expect(() =>
      assertDemoShowcaseSeedAllowed({ ...LOCAL_ENV, SEED_DEMO: undefined }),
    ).toThrow(/exige SEED_DEMO=true/u);
  });

  it("recusa NODE_ENV=production", () => {
    expect(() =>
      assertDemoShowcaseSeedAllowed({ ...LOCAL_ENV, NODE_ENV: "production" }),
    ).toThrow(/produção/u);
  });

  it("recusa banco cujo nome parece produção", () => {
    expect(() =>
      assertDemoShowcaseSeedAllowed({
        ...LOCAL_ENV,
        DATABASE_URL: "postgresql://user:pass@localhost:5442/agendai_prod",
        DIRECT_URL: "postgresql://user:pass@localhost:5442/agendai_prod",
      }),
    ).toThrow(/produção/u);
  });

  it("recusa sem DATABASE_URL/DIRECT_URL", () => {
    expect(() =>
      assertDemoShowcaseSeedAllowed({ ...LOCAL_ENV, DIRECT_URL: undefined }),
    ).toThrow(/exige DATABASE_URL e DIRECT_URL/u);
  });

  it("recusa quando DATABASE_URL e DIRECT_URL apontam para bancos diferentes", () => {
    expect(() =>
      assertDemoShowcaseSeedAllowed({
        ...LOCAL_ENV,
        DIRECT_URL: "postgresql://user:pass@localhost:5442/agendai_db",
      }),
    ).toThrow(/bancos diferentes/u);
  });

  it("recusa host de banco externo", () => {
    expect(() =>
      assertDemoShowcaseSeedAllowed({
        ...LOCAL_ENV,
        DATABASE_URL: "postgresql://user:pass@db.externo.example.com:5432/agendai",
        DIRECT_URL: "postgresql://user:pass@db.externo.example.com:5432/agendai",
      }),
    ).toThrow(/Host de banco não permitido/u);
  });

  it("recusa nome de banco fora da lista local", () => {
    expect(() =>
      assertDemoShowcaseSeedAllowed({
        ...LOCAL_ENV,
        DATABASE_URL: "postgresql://user:pass@localhost:5442/outrobanco",
        DIRECT_URL: "postgresql://user:pass@localhost:5442/outrobanco",
      }),
    ).toThrow(/Banco não permitido/u);
  });

  it("aceita banco local agendai com SEED_DEMO=true", () => {
    expect(() => assertDemoShowcaseSeedAllowed({ ...LOCAL_ENV })).not.toThrow();
  });
});

describe("demoShowcaseSeed — fase de mídia idempotente", () => {
  /** PNG sintético (nada é decodificado — só grava bytes válidos). */
  async function pngBuffer(): Promise<Buffer> {
    return sharp({
      create: { width: 24, height: 24, channels: 3, background: "#334155" },
    })
      .png()
      .toBuffer();
  }

  async function mediaFixture(): Promise<{
    root: string;
    prepared: NonNullable<Awaited<ReturnType<typeof prepareDemoShowcaseMedia>>>;
    productIds: string[];
    photoIds: string[];
  }> {
    const root = await mkdtemp(path.join(tmpdir(), "demo-showcase-seed-media-"));
    await mkdir(path.join(root, "products", "barber"), { recursive: true });
    await mkdir(path.join(root, "posts", "barber"), { recursive: true });
    const png = await pngBuffer();
    // UMA foto por produto do catálogo legado da barbearia: produto sem
    // imagem é ERRO no BLOCO B, então a pasta precisa cobrir os 4.
    for (const name of [
      "Pomada preta em gel",
      "Shampoo masculino",
      "Balm para Barba Premium em Lata Negra",
      "Óleo para Barba_ Hidratação Diária",
    ]) {
      await writeFile(path.join(root, "products", "barber", `${name}.png`), png);
    }
    await writeFile(path.join(root, "posts", "barber", "Corte Fade Profissional.png"), png);
    await writeFile(path.join(root, "posts", "barber", "Barba Clássica.png"), png);
    const prepared = await prepareDemoShowcaseMedia({
      mediaDir: root,
      manifestBusinesses: [business],
      now: new Date("2026-12-11T12:00:00.000Z"),
    });
    if (!prepared) throw new Error("Mídia de teste não foi preparada");
    const plan = prepared.plan.businesses[0];
    return {
      root,
      prepared,
      productIds: plan.productImages.map(image =>
        demoProductId("barbearia", image.productIndex),
      ),
      photoIds: plan.photos.map(photo => demoMediaPostMediaUuid("barbearia", photo.fileKey)),
    };
  }

  interface MediaState {
    products: Map<string, { id: string; imageUrl: string | null }>;
    media: Map<
      string,
      { id: string; url: string; objectName: string; mimeType: string; size: number }
    >;
    posts: Set<string>;
    productUpdates: Array<{ id: string; data: { imageUrl: string } }>;
  }

  function mediaState(): MediaState {
    return { products: new Map(), media: new Map(), posts: new Set(), productUpdates: [] };
  }

  /** Cliente fake: `findMany` por `id.in` (idempotência) ou por tenant (stale). */
  function fakeMediaClient(state: MediaState) {
    const pick = <T extends { id: string }>(rows: T[], where: { id?: { in: string[] } }) =>
      where.id?.in ? rows.filter(row => where.id!.in.includes(row.id)) : rows;
    return {
      product: {
        findMany: async ({ where }: { where: { id?: { in: string[] }; barbershopId?: string } }) =>
          pick([...state.products.values()], where),
      },
      postMedia: {
        findMany: async ({ where }: { where: { id?: { in: string[] }; barbershopId?: string } }) =>
          pick([...state.media.values()], where),
      },
      $transaction: async (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          product: {
            update: async ({
              where,
              data,
            }: {
              where: { id: string };
              data: { imageUrl: string };
            }) => {
              state.productUpdates.push({ id: where.id, data });
              const row = state.products.get(where.id);
              if (row) row.imageUrl = data.imageUrl;
              return { id: where.id, ...data };
            },
          },
          postMedia: {
            create: async ({ data }: { data: Record<string, unknown> }) => {
              state.media.set(String(data.id), data as never);
              return data;
            },
            update: async ({
              where,
              data,
            }: {
              where: { id: string };
              data: Record<string, unknown>;
            }) => {
              state.media.set(where.id, { ...state.media.get(where.id), ...data } as never);
              return data;
            },
          },
          feedPost: {
            findUnique: async ({ where }: { where: { id: string } }) =>
              state.posts.has(where.id) ? { id: where.id } : null,
            create: async ({ data }: { data: { id: string } }) => {
              state.posts.add(data.id);
              return data;
            },
            update: async ({ where }: { where: { id: string } }) => {
              state.posts.add(where.id);
              return where;
            },
          },
        }),
    };
  }

  function fakeStorage(uploads: string[]) {
    return {
      async uploadBuffer(
        _folder: string,
        _fileName: string,
        buffer: Buffer,
        _mimeType: string,
        options?: { publicId?: string },
      ) {
        const publicId = options?.publicId ?? "asset";
        uploads.push(publicId);
        return {
          publicUrl: `https://example.test/${publicId}`,
          objectName: publicId,
          size: buffer.byteLength,
        };
      },
      async generateSignedUploadUrl() {
        throw new Error("não usado");
      },
      async deleteObject() {},
      extractObjectName(publicUrl: string) {
        return publicUrl.replace("https://example.test/", "");
      },
    };
  }

  function seedOptions(
    prepared: NonNullable<Awaited<ReturnType<typeof prepareDemoShowcaseMedia>>>,
    client: unknown,
    storage: unknown,
  ) {
    return {
      client: client as never,
      storage: storage as never,
      prepared,
      outputDirectory: null,
      businesses: [business],
      manifestBusinesses: [business],
    };
  }

  it("envia uma vez e não reenvia bytes na reexecução", async () => {
    const { root, prepared, productIds, photoIds } = await mediaFixture();
    try {
      const uploads: string[] = [];
      const state = mediaState();
      for (const productId of productIds) state.products.set(productId, { id: productId, imageUrl: null });
      const storage = fakeStorage(uploads);
      const client = fakeMediaClient(state);
      const options = seedOptions(prepared, client, storage);

      const first = await seedDemoShowcaseMedia(options);
      expect(first?.productUploads).toBe(productIds.length);
      expect(first?.galleryUploads).toBe(photoIds.length);
      expect(uploads).toHaveLength(productIds.length + photoIds.length);
      expect(state.productUpdates.map(update => update.id).sort()).toEqual([...productIds].sort());
      for (const update of state.productUpdates) {
        expect(update.data.imageUrl).toBe(
          `https://example.test/${demoMediaProductPublicId(update.id)}`,
        );
      }

      // Identidade EXATA: todo par UUID + public_id gravado é o determinístico.
      for (const [id, row] of state.media) {
        expect(id).toMatch(/^d1a0b031-/u);
        expect(row.objectName).toBe(demoMediaPhotoPublicId(id));
      }

      // Segunda execução: nada é reenviado (par já exato em tudo).
      const second = await seedDemoShowcaseMedia(options);
      expect(second?.productUploads).toBe(0);
      expect(second?.galleryUploads).toBe(0);
      expect(uploads).toHaveLength(productIds.length + photoIds.length);
      expect(state.productUpdates).toHaveLength(productIds.length);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("repara par UUID + public_id divergente entre uma execução normal e o refresh", async () => {
    const { root, prepared, productIds, photoIds } = await mediaFixture();
    try {
      const uploads: string[] = [];
      const state = mediaState();
      for (const productId of productIds) state.products.set(productId, { id: productId, imageUrl: null });
      const options = seedOptions(prepared, fakeMediaClient(state), fakeStorage(uploads));
      await seedDemoShowcaseMedia(options);
      const sentOnce = uploads.length;

      // Alguém/alguma execução antiga deixou o par divergente: STALE.
      const staleProductId = productIds[0];
      state.products.get(staleProductId)!.imageUrl =
        `https://example.test/demo-showcase/products/outro-id`;
      const stalePhotoId = photoIds[0];
      state.media.get(stalePhotoId)!.objectName = "demo-showcase/media/outro-id";
      state.media.get(stalePhotoId)!.url = "https://example.test/demo-showcase/media/outro-id";
      state.productUpdates.length = 0;

      const refreshed = await seedDemoShowcaseMedia(options);
      expect(refreshed?.productUploads).toBe(1);
      expect(refreshed?.galleryUploads).toBe(1);
      expect(uploads).toHaveLength(sentOnce + 2);
      // Só os dois stale foram reenviados; os demais pares continuam intactos.
      expect(state.products.get(staleProductId)!.imageUrl).toBe(
        `https://example.test/${demoMediaProductPublicId(staleProductId)}`,
      );
      expect(state.media.get(stalePhotoId)!.objectName).toBe(
        demoMediaPhotoPublicId(stalePhotoId),
      );
      expect(state.productUpdates.map(update => update.id)).toEqual([staleProductId]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("aborta com STALE quando existe foto fixture sem destino no plano", async () => {
    const { root, prepared, photoIds } = await mediaFixture();
    try {
      const uploads: string[] = [];
      const state = mediaState();
      const orphanId = demoMediaPostMediaUuid("barbearia", "foto-que-saiu-da-pasta.png");
      state.media.set(orphanId, {
        id: orphanId,
        url: `https://example.test/${demoMediaPhotoPublicId(orphanId)}`,
        objectName: demoMediaPhotoPublicId(orphanId),
        mimeType: "image/webp",
        size: 1,
      });
      const options = seedOptions(prepared, fakeMediaClient(state), fakeStorage(uploads));
      await expect(seedDemoShowcaseMedia(options)).rejects.toThrow(/STALE/u);
      expect(uploads).toHaveLength(0); // falha ANTES de qualquer upload
      expect(photoIds.length).toBeGreaterThan(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("aborta com STALE quando existe produto fixture sem destino no plano", async () => {
    const { root, prepared } = await mediaFixture();
    try {
      const uploads: string[] = [];
      const state = mediaState();
      state.products.set(demoProductId("barbearia", 9), {
        id: demoProductId("barbearia", 9),
        imageUrl: null,
      });
      const options = seedOptions(prepared, fakeMediaClient(state), fakeStorage(uploads));
      await expect(seedDemoShowcaseMedia(options)).rejects.toThrow(
        /produto\(s\) fixture.*sem destino no plano/u,
      );
      expect(uploads).toHaveLength(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  /** Rele o diretório da fixture após renomear/adicionar/remover fotos. */
  async function reprepare(root: string) {
    const prepared = await prepareDemoShowcaseMedia({
      mediaDir: root,
      manifestBusinesses: [business],
      now: new Date("2026-12-11T12:00:00.000Z"),
    });
    if (!prepared) throw new Error("Mídia de teste não foi preparada");
    return prepared;
  }

  function photoIdsFor(
    prepared: NonNullable<Awaited<ReturnType<typeof prepareDemoShowcaseMedia>>>,
  ): string[] {
    return prepared.plan.businesses[0].photos.map(photo =>
      demoMediaPostMediaUuid("barbearia", photo.fileKey),
    );
  }

  function stateWithProducts(productIds: string[]): MediaState {
    const state = mediaState();
    for (const productId of productIds) {
      state.products.set(productId, { id: productId, imageUrl: null });
    }
    return state;
  }

  it("renomear foto: a linha antiga vira STALE e só a nova é criada após o purge", async () => {
    const { root, productIds } = await mediaFixture();
    try {
      const uploads: string[] = [];
      const state = stateWithProducts(productIds);
      const firstPlan = await reprepare(root);
      const idsBefore = photoIdsFor(firstPlan);
      const client = fakeMediaClient(state);
      const storage = fakeStorage(uploads);
      await seedDemoShowcaseMedia(seedOptions(firstPlan, client, storage));
      expect([...state.media.keys()].sort()).toEqual([...idsBefore].sort());
      const uploadsAfterFirst = uploads.length;

      // Renomeia UMA foto: a identidade passa a ser o NOVO nome.
      await rename(
        path.join(root, "posts", "barber", "Barba Clássica.png"),
        path.join(root, "posts", "barber", "Barba Clássica Deluxe.png"),
      );
      const renamedPlan = await reprepare(root);
      const idsAfter = photoIdsFor(renamedPlan);
      const oldId = demoMediaPostMediaUuid("barbearia", demoMediaPhotoFileKey("Barba Clássica.png"));
      const newId = demoMediaPostMediaUuid(
        "barbearia",
        demoMediaPhotoFileKey("Barba Clássica Deluxe.png"),
      );
      expect(idsAfter).toContain(newId);
      expect(idsAfter).not.toContain(oldId);

      // Sem purge: aborta apontando o conserto explícito e não toca em nada.
      await expect(
        seedDemoShowcaseMedia(seedOptions(renamedPlan, client, storage)),
      ).rejects.toThrow(/STALE[\s\S]*rode --purge \(com --confirm\)/u);
      expect(uploads).toHaveLength(uploadsAfterFirst);
      expect(state.media.has(oldId)).toBe(true);

      // Purge aprovado = remover a linha stale FORA do seed (nunca automático).
      state.media.delete(oldId);
      const after = await seedDemoShowcaseMedia(seedOptions(renamedPlan, client, storage));
      expect(after?.galleryUploads).toBe(1);
      expect(uploads).toHaveLength(uploadsAfterFirst + 1);
      expect(uploads.at(-1)).toBe(demoMediaPhotoPublicId(newId));
      // Nenhuma outra foto mudou de UUID nem foi reenviada.
      for (const id of idsBefore) {
        if (id === oldId) continue;
        expect(state.media.has(id)).toBe(true);
        expect(state.media.get(id)!.objectName).toBe(demoMediaPhotoPublicId(id));
      }
      expect([...state.media.keys()].sort()).toEqual([...idsAfter].sort());
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("adicionar foto que ordena antes: UUIDs existentes não mudam; só a nova é criada", async () => {
    const { root, productIds } = await mediaFixture();
    try {
      const uploads: string[] = [];
      const state = stateWithProducts(productIds);
      const firstPlan = await reprepare(root);
      const idsBefore = photoIdsFor(firstPlan);
      const client = fakeMediaClient(state);
      const storage = fakeStorage(uploads);
      await seedDemoShowcaseMedia(seedOptions(firstPlan, client, storage));
      const uploadsAfterFirst = uploads.length;

      // Nome que ordena ANTES das duas fotos já existentes na pasta.
      await writeFile(path.join(root, "posts", "barber", "Aaa Barba Nova.png"), await pngBuffer());
      const grownPlan = await reprepare(root);
      const idsAfter = photoIdsFor(grownPlan);
      const newId = demoMediaPostMediaUuid("barbearia", demoMediaPhotoFileKey("Aaa Barba Nova.png"));
      expect(idsAfter).toContain(newId);
      expect(idsAfter).toEqual(expect.arrayContaining(idsBefore));

      const after = await seedDemoShowcaseMedia(seedOptions(grownPlan, client, storage));
      expect(after?.galleryUploads).toBe(1);
      expect(uploads).toHaveLength(uploadsAfterFirst + 1);
      expect(uploads.at(-1)).toBe(demoMediaPhotoPublicId(newId));
      // As fotos antigas mantêm UUID, asset e URL — nada foi reenviado.
      for (const id of idsBefore) {
        expect(state.media.get(id)!.objectName).toBe(demoMediaPhotoPublicId(id));
      }
      expect([...state.media.keys()].sort()).toEqual([...idsAfter].sort());
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("remover foto: STALE só para ela; as demais ficam intactas", async () => {
    const { root, productIds } = await mediaFixture();
    try {
      const uploads: string[] = [];
      const state = stateWithProducts(productIds);
      // 3 fotos na 1ª execução (a fixture nasce com 2; o plano exige ≥2).
      await writeFile(path.join(root, "posts", "barber", "Barba de Vento.png"), await pngBuffer());
      const grownPlan = await reprepare(root);
      const idsGrown = photoIdsFor(grownPlan);
      expect(idsGrown).toHaveLength(3);
      const client = fakeMediaClient(state);
      const storage = fakeStorage(uploads);
      await seedDemoShowcaseMedia(seedOptions(grownPlan, client, storage));
      const uploadsAfterFirst = uploads.length;

      await unlink(path.join(root, "posts", "barber", "Barba Clássica.png"));
      const shrunkPlan = await reprepare(root);
      const idsAfter = photoIdsFor(shrunkPlan);
      const removedId = demoMediaPostMediaUuid(
        "barbearia",
        demoMediaPhotoFileKey("Barba Clássica.png"),
      );
      expect(idsAfter).toHaveLength(2);
      expect(idsAfter).not.toContain(removedId);

      await expect(
        seedDemoShowcaseMedia(seedOptions(shrunkPlan, client, storage)),
      ).rejects.toThrow(/STALE[\s\S]*rode --purge \(com --confirm\)/u);
      expect(uploads).toHaveLength(uploadsAfterFirst);
      expect(state.media.has(removedId)).toBe(true); // nada é apagado automaticamente

      state.media.delete(removedId);
      const after = await seedDemoShowcaseMedia(seedOptions(shrunkPlan, client, storage));
      expect(after?.galleryUploads).toBe(0);
      expect(uploads).toHaveLength(uploadsAfterFirst);
      for (const id of idsAfter) {
        expect(state.media.has(id)).toBe(true);
        expect(state.media.get(id)!.objectName).toBe(demoMediaPhotoPublicId(id));
      }
      expect([...state.media.keys()].sort()).toEqual([...idsAfter].sort());
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("converge title/priceCents de linha EXISTENTE sem reenviar a imagem", async () => {
    const { root, productIds } = await mediaFixture();
    try {
      const uploads: string[] = [];
      const state = stateWithProducts(productIds);
      const preparedRun = await reprepare(root);
      const photos = preparedRun.plan.businesses[0].photos;
      const client = fakeMediaClient(state);
      const storage = fakeStorage(uploads);
      await seedDemoShowcaseMedia(seedOptions(preparedRun, client, storage));
      const uploadsAfterFirst = uploads.length;

      // Estado divergente (ex.: regra antiga de serviço gravou outro título).
      for (const row of state.media.values()) {
        (row as Record<string, unknown>).title = "Título de outra regra";
        (row as Record<string, unknown>).priceCents = 999_999;
      }

      const again = await seedDemoShowcaseMedia(seedOptions(preparedRun, client, storage));
      // A imagem NÃO é reenviada: só os campos do plano convergem.
      expect(again?.galleryUploads).toBe(0);
      expect(uploads).toHaveLength(uploadsAfterFirst);
      for (const photo of photos) {
        const id = demoMediaPostMediaUuid("barbearia", photo.fileKey);
        const row = state.media.get(id) as Record<string, unknown>;
        expect(row.title).toBe(photo.title);
        expect(row.priceCents).toBe(photo.priceCents);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("limite da galeria conta inGallery=true de terceiros (BLOCO C)", () => {
    // 30 fixture + 1 de terceiro = 31 → falha; o limite é da galeria REAL.
    expect(demoMediaGalleryLimitFailure("barbearia", 30)).toBeNull();
    expect(demoMediaGalleryLimitFailure("barbearia", 31)).toMatch(
      /barbearia: galeria com 31 linha\(s\) inGallery=true \(incluindo terceiros\) acima do limite 30/u,
    );
    expect(demoMediaGalleryLimitFailure("barbearia", 45)).toContain("incluindo terceiros");
  });

  it("refresh usa os serviços PERSISTIDOS e aborta se algum fixture faltar", () => {
    const generated = [
      { id: "svc-1", categoryName: "Cortes" },
      { id: "svc-2", categoryName: "Barbas" },
    ];
    const persisted = [
      {
        id: "svc-1",
        name: "Corte",
        price: 99.9,
        avgTimeMinutes: 30,
        commissionPercent: 10,
        icon: "scissors",
      },
      {
        id: "svc-2",
        name: "Barba",
        price: 55,
        avgTimeMinutes: 20,
        commissionPercent: 15,
        icon: "sparkles",
      },
    ];
    const resolved = resolveDemoShowcaseServicesForRefresh("barbearia", generated, persisted);
    expect(resolved.map(service => [service.name, service.price, service.categoryName])).toEqual([
      ["Corte", 99.9, "Cortes"],
      ["Barba", 55, "Barbas"],
    ]);
    expect(() =>
      resolveDemoShowcaseServicesForRefresh("barbearia", generated, persisted.slice(0, 1)),
    ).toThrow(/serviços fixture ausentes ou alterados/u);
  });
});
