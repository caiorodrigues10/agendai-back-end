import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { BusinessSegment } from "@prisma/client";
import { REFERENCE_IMAGES_LIMITS } from "@/shared/segments/referenceImagesPolicy";
import {
  cleanupDemoReferenceImageLegacyAssets,
  compareDemoFixtureAssets,
  demoReferenceImageFixturePrefix,
  DEMO_REFERENCE_IMAGE_CATALOG,
  DEMO_REFERENCE_IMAGE_FUTURE_MAX_PER_APPOINTMENT,
  DEMO_REFERENCE_IMAGE_NAMESPACES,
  DEMO_REFERENCE_IMAGE_RETENTION_SAFETY_DAYS,
  filterFutureReferenceCandidates,
  findDemoReferenceImageFile,
  pickReferenceImageAppointment,
  referenceImageFixtureId,
  referenceImageFixturePublicId,
  referenceImageFormat,
  referenceImageFutureFixtureId,
  referenceImageMimeType,
  referenceImagePlansFor,
  seedDemoReferenceImages,
  selectCoverageCount,
  selectFutureReferenceAppointments,
} from "./demoShowcaseReferenceImages";

const SHOP_ID = "d1a0b001-5000-4000-8000-45b457992fe5";
const NOW = new Date("2026-12-04T12:00:00.000Z");
const TODAY = "2026-12-04";

function businessFor(id: string, segmento: string) {
  return { id, segmento: segmento as BusinessSegment };
}

/** Cliente fake: registra upserts/updates e devolve os cenários de cada consulta. */
function makeClient(scenario: {
  existingIds?: string[];
  existingRows?: Array<{
    id: string;
    publicId?: string;
    deletedAt?: Date | null;
    status?: string;
  }>;
  appointments?: Array<{
    id: string;
    date: Date;
    time: string;
    status: string;
    completedAt: Date | null;
    staffId?: string | null;
  }>;
  referenceImagesEnabled?: boolean | null;
  failUpsert?: boolean;
} = {}) {
  const upserts: any[] = [];
  const updates: any[] = [];
  // Estado das linhas: o fake é STATEFUL para que as consultas de
  // confirmação/limpeza (fim da migração Opção B) vejam o efeito dos writes.
  const rows: Array<{
    id: string;
    publicId: string;
    deletedAt: Date | null;
    status: string;
  }> = [
    ...(scenario.existingIds ?? []).map(id => ({
      id,
      publicId: referenceImageFixturePublicId(SHOP_ID, id),
      deletedAt: null as Date | null,
      status: "ATTACHED",
    })),
    ...(scenario.existingRows ?? []).map(row => ({
      id: row.id,
      publicId: row.publicId ?? referenceImageFixturePublicId(SHOP_ID, row.id),
      deletedAt: row.deletedAt ?? null,
      status: row.status ?? "ATTACHED",
    })),
  ];
  const matches = (
    row: { id: string; deletedAt: Date | null },
    where: any,
  ): boolean => {
    if (where?.id?.in && !where.id.in.includes(row.id)) return false;
    if (where?.deletedAt === null && row.deletedAt !== null) return false;
    return true;
  };
  const writeRow = (args: any) => {
    if (scenario.failUpsert) throw new Error("banco indisponível");
    const existing = rows.find(row => row.id === args.where.id);
    if (existing) Object.assign(existing, args.update ?? args.data);
    else rows.push({ ...args.create });
    return args;
  };
  const client = {
    barbershop: {
      findUnique: async () => ({
        referenceImagesEnabled: scenario.referenceImagesEnabled ?? null,
      }),
    },
    appointment: { findMany: async () => scenario.appointments ?? [] },
    appointmentReferenceImage: {
      findMany: async (args: any) =>
        rows.filter(row => matches(row, args?.where)).map(row => ({ ...row })),
      upsert: async (args: any) => {
        const result = writeRow(args);
        upserts.push(args);
        return result;
      },
      update: async (args: any) => {
        const result = writeRow(args);
        updates.push(args);
        return result;
      },
    },
    $transaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> =>
      fn({
        $executeRaw: async () => 0,
        appointmentReferenceImage: {
          upsert: async (args: any) => {
            const result = writeRow(args);
            upserts.push(args);
            return result;
          },
          update: async (args: any) => {
            const result = writeRow(args);
            updates.push(args);
            return result;
          },
        },
      }),
  };
  return { client, upserts, updates, rows };
}

function makeStorage(result?: { bytes?: number; width?: number; height?: number }) {
  const uploads: Array<{ publicId: string; buffer: Buffer; mimeType: string; folder: string }> = [];
  const deletions: string[] = [];
  const storage: {
    uploads: Array<{ publicId: string; buffer: Buffer; mimeType: string; folder: string }>;
    deletions: string[];
    uploadPrivateBuffer: (input: {
      publicId: string;
      buffer: Buffer;
      mimeType: string;
      folder: string;
    }) => Promise<{
      publicId: string;
      bytes: number;
      width?: number;
      height?: number;
    }>;
    getPrivateObjectInfo?: (
      publicId: string,
    ) => Promise<{ width?: number; height?: number; bytes?: number } | null>;
    listPrivateObjectIds?: (prefix: string) => Promise<string[]>;
    deletePrivateObject?: (publicId: string) => Promise<void>;
  } = {
    uploads,
    deletions,
    uploadPrivateBuffer: async (input: {
      publicId: string;
      buffer: Buffer;
      mimeType: string;
      folder: string;
    }) => {
      uploads.push(input);
      return {
        publicId: input.publicId,
        bytes: result?.bytes ?? input.buffer.byteLength,
        ...(result?.width === undefined ? {} : { width: result.width }),
        ...(result?.height === undefined ? {} : { height: result.height }),
      };
    },
    deletePrivateObject: async (publicId: string) => {
      deletions.push(publicId);
    },
  };
  return storage;
}

const completedAt = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);

describe("demoShowcaseReferenceImages — catálogo e funções puras", () => {
  it("catálogo: uma entrada por arquivo real (8 arquivos / 7 negócios)", () => {
    const keys = DEMO_REFERENCE_IMAGE_CATALOG.map(plan => `${plan.businessId}:${plan.key}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const plan of DEMO_REFERENCE_IMAGE_CATALOG) {
      expect(plan.caption.length).toBeLessThanOrEqual(REFERENCE_IMAGES_LIMITS.maxCaptionLength);
      expect(plan.caption).toMatch(/\p{L}/u);
    }
    expect(DEMO_REFERENCE_IMAGE_CATALOG).toHaveLength(8);
    const businessIds = new Set(DEMO_REFERENCE_IMAGE_CATALOG.map(plan => plan.businessId));
    expect(businessIds.size).toBe(7);
    for (const businessId of businessIds) {
      const entries = DEMO_REFERENCE_IMAGE_CATALOG.filter(plan => plan.businessId === businessId);
      expect(entries.length).toBeGreaterThanOrEqual(1);
      expect(entries.length).toBeLessThanOrEqual(3);
      // Pastas distintas dentro do mesmo negócio (nada de repetir a foto).
      expect(new Set(entries.map(plan => plan.folderName)).size).toBe(entries.length);
    }
    // Tatuagem tem duas pastas reais (tatuagem + piercing).
    const tatuagemFolders = new Set(
      DEMO_REFERENCE_IMAGE_CATALOG.filter(plan => plan.businessId === "tatuagem").map(
        plan => plan.folderName,
      ),
    );
    expect(tatuagemFolders.size).toBe(2);
  });

  it("plano por negócio respeita a política do segmento (fonte da verdade)", () => {
    expect(referenceImagePlansFor(businessFor("barbearia", "BARBERSHOP"))).toHaveLength(1);
    expect(referenceImagePlansFor(businessFor("tatuagem", "TATTOO_PIERCING"))).toHaveLength(2);
    // Segmento com referência DESLIGADA → nada, mesmo com imagem no catálogo.
    expect(referenceImagePlansFor(businessFor("barbearia", "LAW_FIRM"))).toHaveLength(0);
    // Negócio sem imagem no catálogo → nada.
    expect(referenceImagePlansFor(businessFor("spa", "SPA"))).toHaveLength(0);
  });

  it("ids/public_id determinísticos no namespace d1a0b030 (public_id POR LINHA)", () => {
    const id = referenceImageFixtureId(SHOP_ID, "barba");
    expect(id.startsWith(`${DEMO_REFERENCE_IMAGE_NAMESPACES.referenceImage}-`)).toBe(true);
    expect(referenceImageFixtureId(SHOP_ID, "barba")).toBe(id);
    expect(referenceImageFixtureId(SHOP_ID, "unhas")).not.toBe(id);
    expect(referenceImageFixtureId("outro-shop", "barba")).not.toBe(id);
    // O `public_id` deriva da LINHA (Opção B): um asset por agendamento.
    expect(referenceImageFixturePublicId(SHOP_ID, id)).toBe(
      `agendaja/${SHOP_ID}/reference-images/${id}`,
    );
    expect(referenceImageFixturePublicId(SHOP_ID, id)).toBe(
      referenceImageFixturePublicId(SHOP_ID, id),
    );
    // Linhas distintas ⇒ assets distintos (nunca compartilham).
    const futureRowId = referenceImageFutureFixtureId(
      SHOP_ID,
      "aaaaaaaa-5000-4000-8000-000000000001",
      "barba",
    );
    expect(referenceImageFixturePublicId(SHOP_ID, futureRowId)).not.toBe(
      referenceImageFixturePublicId(SHOP_ID, id),
    );
    // Prefixo do namespace e pasta do produto preservados.
    expect(referenceImageFixturePublicId(SHOP_ID, id)).toContain(
      `agendaja/${SHOP_ID}/reference-images/${DEMO_REFERENCE_IMAGE_NAMESPACES.referenceImage}`,
    );
  });

  it("id da referência futura depende do agendamento (determinístico)", () => {
    const a = referenceImageFutureFixtureId(SHOP_ID, "aaaaaaaa-5000-4000-8000-000000000001", "barba");
    const b = referenceImageFutureFixtureId(SHOP_ID, "aaaaaaaa-5000-4000-8000-000000000002", "barba");
    const c = referenceImageFutureFixtureId(SHOP_ID, "aaaaaaaa-5000-4000-8000-000000000001", "unhas");
    expect(a).toBe(referenceImageFutureFixtureId(SHOP_ID, "aaaaaaaa-5000-4000-8000-000000000001", "barba"));
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
    // A referência concluída (âncora) tem id próprio, sem colisão com a futura.
    expect(referenceImageFixtureId(SHOP_ID, "barba")).not.toBe(a);
  });

  it("formato/mime derivam só da extensão (nenhuma leitura de conteúdo)", () => {
    expect(referenceImageFormat("jpg")).toBe("jpeg");
    expect(referenceImageFormat(".JPEG")).toBe("jpeg");
    expect(referenceImageFormat("png")).toBe("png");
    expect(referenceImageFormat("webp")).toBe("webp");
    expect(referenceImageFormat("gif")).toBeNull();
    expect(referenceImageFormat("heic")).toBeNull();
    expect(referenceImageMimeType("jpg")).toBe("image/jpeg");
    expect(referenceImageMimeType("gif")).toBeNull();
  });

  it("compara assets da fixture: banco × storage precisa bater exatamente", () => {
    const live = [
      "agendaja/loja/reference-images/d1a0b030-1",
      "agendaja/loja/reference-images/d1a0b030-2",
    ];
    expect(compareDemoFixtureAssets(live, [...live, live[0]])).toEqual({
      ok: true,
      missingInStorage: [],
      obsoleteInStorage: [],
    });
    expect(compareDemoFixtureAssets(live, [live[0]])).toEqual({
      ok: false,
      missingInStorage: [live[1]],
      obsoleteInStorage: [],
    });
    expect(
      compareDemoFixtureAssets(live, [
        live[0],
        "agendaja/loja/reference-images/d1a0b030-99",
      ]),
    ).toEqual({
      ok: false,
      missingInStorage: [live[1]],
      obsoleteInStorage: ["agendaja/loja/reference-images/d1a0b030-99"],
    });
  });

  it("encontra a primeira imagem compatível da pasta só pelo nome", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agendai-ref-"));
    try {
      await fs.writeFile(path.join(dir, "b.jpg"), "bytes-opacos");
      await fs.writeFile(path.join(dir, "a.png"), "bytes-opacos");
      await fs.writeFile(path.join(dir, "nota.txt"), "texto");
      const found = await findDemoReferenceImageFile(dir);
      expect(found).toBe(path.join(dir, "a.png"));
      expect(await findDemoReferenceImageFile(path.join(dir, "inexistente"))).toBeNull();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("demoShowcaseReferenceImages — escolha do agendamento âncora", () => {
  const base = {
    date: new Date("2026-11-20T00:00:00.000Z"),
    time: "10:00",
    completedAt: completedAt(5),
  };

  it("escolhe o CONCLUÍDO mais recente e ignora cancelado/confirmado", () => {
    const anchor = pickReferenceImageAppointment(
      [
        { ...base, id: "b", status: "CANCELLED", completedAt: completedAt(1) },
        { ...base, id: "c", status: "CONFIRMED", completedAt: null },
        { ...base, id: "a", status: "COMPLETED", completedAt: completedAt(10) },
        { ...base, id: "d", status: "COMPLETED", completedAt: completedAt(2) },
      ],
      { now: NOW },
    );
    expect(anchor).toBe("d");
  });

  it("ignora conclusão além da folga de retenção e desempata por id", () => {
    const tooOld = completedAt(DEMO_REFERENCE_IMAGE_RETENTION_SAFETY_DAYS + 1);
    expect(
      pickReferenceImageAppointment(
        [{ ...base, id: "velho", status: "COMPLETED", completedAt: tooOld }],
        { now: NOW },
      ),
    ).toBeNull();
    // Mesma conclusão → ordem alfabética do id mantém a escolha determinística.
    expect(
      pickReferenceImageAppointment(
        [
          { ...base, id: "1111", status: "COMPLETED", completedAt: completedAt(3) },
          { ...base, id: "0000", status: "COMPLETED", completedAt: completedAt(3) },
        ],
        { now: NOW },
      ),
    ).toBe("0000");
    expect(
      pickReferenceImageAppointment([{ ...base, id: "x", status: "COMPLETED", completedAt: null }], {
        now: NOW,
      }),
    ).toBe("x");
    expect(pickReferenceImageAppointment([], { now: NOW })).toBeNull();
  });
});

describe("demoShowcaseReferenceImages — cobertura dos agendamentos futuros", () => {
  const entries = referenceImagePlansFor(businessFor("barbearia", "BARBERSHOP"));
  const tatuagemEntries = referenceImagePlansFor(businessFor("tatuagem", "TATTOO_PIERCING"));

  function futureCandidate(index: number) {
    return {
      id: `aaaaaaaa-5000-4000-8000-${String(index).padStart(12, "0")}`,
      date: new Date(`${TODAY}T00:00:00.000Z`),
      time: `${String(8 + Math.floor(index / 4)).padStart(2, "0")}:00`,
      status: index % 5 === 0 ? "CHECKED_IN" : "CONFIRMED",
      completedAt: null,
      staffId: `bbbbbbbb-5000-4000-8000-${String(index % 2).padStart(12, "0")}`,
    };
  }

  it("janela: só entra CONFIRMED/CHECKED_IN dentro de hoje + N dias", () => {
    const candidates = [
      { ...futureCandidate(1), date: new Date("2026-12-04T00:00:00.000Z") },
      { ...futureCandidate(2), date: new Date("2026-12-05T00:00:00.000Z") },
      { ...futureCandidate(3), date: new Date("2026-12-07T00:00:00.000Z") },
      { ...futureCandidate(4), date: new Date("2026-12-08T00:00:00.000Z") },
      { ...futureCandidate(5), date: new Date("2026-12-03T00:00:00.000Z") },
      { ...futureCandidate(6), status: "COMPLETED" },
    ];
    const filtered = filterFutureReferenceCandidates(candidates, { today: TODAY, windowDays: 3 });
    // 12-04, 12-05 e 12-07 entram; 12-08 está fora da janela, 12-03 é passado
    // e o COMPLETED é excluído pelo status.
    expect(filtered.map(row => row.id)).toHaveLength(3);
    expect(filtered.map(row => row.id)).toEqual([
      futureCandidate(1).id,
      futureCandidate(2).id,
      futureCandidate(3).id,
    ]);
  });

  it("cobertura: ~30–40% dos candidatos, 1..3 referências cada, chaves distintas", () => {
    const candidates = Array.from({ length: 20 }, (_, index) => futureCandidate(index + 1));
    const plans = selectFutureReferenceAppointments(candidates, { shopId: SHOP_ID, entries });

    const ratio = plans.length / candidates.length;
    expect(ratio).toBeGreaterThanOrEqual(0.3);
    expect(ratio).toBeLessThanOrEqual(0.4);
    for (const plan of plans) {
      expect(plan.keys.length).toBeGreaterThanOrEqual(1);
      expect(plan.keys.length).toBeLessThanOrEqual(DEMO_REFERENCE_IMAGE_FUTURE_MAX_PER_APPOINTMENT);
      expect(plan.keys.length).toBeLessThanOrEqual(REFERENCE_IMAGES_LIMITS.maxImages);
      expect(new Set(plan.keys).size).toBe(plan.keys.length);
    }
    // Determinístico: mesma entrada ⇒ mesma saída.
    expect(selectFutureReferenceAppointments(candidates, { shopId: SHOP_ID, entries })).toEqual(plans);
    // A ordem do banco não muda o subconjunto.
    const shuffled = [...candidates].reverse();
    expect(
      selectFutureReferenceAppointments(shuffled, { shopId: SHOP_ID, entries }).map(p => p.appointmentId),
    ).toEqual(plans.map(p => p.appointmentId));
  });

  it("a contagem de cobertura cai na faixa 30–40% sempre que cabe um inteiro", () => {
    // Pool com folga: o inteiro existe na faixa → o alvo (~35%) é respeitado.
    for (const poolSize of [9, 10, 17, 18, 20, 30, 47]) {
      const count = selectCoverageCount(poolSize, 0.35);
      expect(count / poolSize).toBeGreaterThanOrEqual(0.3);
      expect(count / poolSize).toBeLessThanOrEqual(0.4);
    }
    // Pool pequeno: nenhum inteiro cabe na faixa → fica o mais próximo da meta.
    expect(selectCoverageCount(7, 0.35)).toBe(2);
    expect(selectCoverageCount(0, 0.35)).toBe(0);
    expect(selectCoverageCount(1, 0.35)).toBe(1);
  });

  it("nunca repete a mesma foto: o limite por agendamento é o nº de arquivos", () => {
    const candidates = Array.from({ length: 20 }, (_, index) => futureCandidate(index + 1));
    // Tatuagem tem 2 arquivos → 1 ou 2 referências, sempre distintas.
    const plans = selectFutureReferenceAppointments(candidates, {
      shopId: SHOP_ID,
      entries: tatuagemEntries,
    });
    for (const plan of plans) {
      expect(plan.keys.length).toBeGreaterThanOrEqual(1);
      expect(plan.keys.length).toBeLessThanOrEqual(tatuagemEntries.length);
      expect(new Set(plan.keys).size).toBe(plan.keys.length);
    }
    expect(plans.some(plan => plan.keys.length === 2)).toBe(true);
    // Um arquivo só → sempre 1 referência.
    const single = selectFutureReferenceAppointments(candidates, { shopId: SHOP_ID, entries });
    expect(single.every(plan => plan.keys.length === 1)).toBe(true);
  });

  it("não escolhe agendamento cancelado/concluído nem agenda vazia", () => {
    expect(
      selectFutureReferenceAppointments(
        [{ ...futureCandidate(1), status: "CANCELLED" }],
        { shopId: SHOP_ID, entries },
      ),
    ).toHaveLength(0);
    expect(selectFutureReferenceAppointments([], { shopId: SHOP_ID, entries })).toHaveLength(0);
  });
});

describe("demoShowcaseReferenceImages — seed (upload opaco + linha ATTACHED)", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "agendai-ref-"));
    const folder = path.join(dir, "exemplo barba");
    await fs.mkdir(folder, { recursive: true });
    // Bytes de texto com extensão de imagem: se alguma coisa decodificasse,
    // o teste quebraria — o pipeline só copia bytes.
    await fs.writeFile(path.join(folder, "foto.jpg"), "nao-e-uma-imagem");
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const anchorAppointments = [
    {
      id: "aaaaaaaa-5000-4000-8000-000000000001",
      date: new Date("2026-11-28T00:00:00.000Z"),
      time: "14:00",
      status: "COMPLETED",
      completedAt: completedAt(4),
    },
  ];

  const futureAppointments = Array.from({ length: 4 }, (_, index) => ({
    id: `cccccccc-5000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    date: new Date(`${TODAY}T00:00:00.000Z`),
    time: `${String(9 + index).padStart(2, "0")}:00`,
    status: "CONFIRMED",
    completedAt: null,
  }));

  it("sobe bytes opacos e grava linha ATTACHED com largura/altura do provedor", async () => {
    const { client, upserts } = makeClient({
      appointments: [...anchorAppointments, ...futureAppointments],
    });
    const storage = makeStorage({ width: 1080, height: 1350, bytes: 16 });

    const summary = await seedDemoReferenceImages({
      client,
      storage,
      business: businessFor("barbearia", "BARBERSHOP"),
      shopId: SHOP_ID,
      examplesDir: dir,
      now: NOW,
    });

    expect(summary.createdCompleted).toBe(1);
    expect(summary.createdFuture).toBeGreaterThanOrEqual(1);
    expect(summary.created).toBe(summary.createdCompleted + summary.createdFuture);
    expect(summary.failed).toBe(0);
    expect(summary.uploads).toBe(summary.created);
    expect(summary.uploadAttempts).toBe(summary.created);
    // Um asset POR LINHA (Opção B): um upload para cada linha criada.
    expect(storage.uploads).toHaveLength(summary.created);
    const uploadedPublicIds = storage.uploads.map(item => item.publicId);
    expect(new Set(uploadedPublicIds).size).toBe(uploadedPublicIds.length);
    for (const upload of storage.uploads) {
      expect(upload.folder).toBe(`agendaja/${SHOP_ID}/reference-images`);
      expect(upload.mimeType).toBe("image/jpeg");
      // Nenhum decode: o buffer enviado é literalmente o arquivo.
      expect(upload.buffer.toString("utf8")).toBe("nao-e-uma-imagem");
    }

    const anchorUpsert = upserts.find(
      row => row.create.appointmentId === anchorAppointments[0].id,
    );
    const rowId = referenceImageFixtureId(SHOP_ID, "barba");
    expect(anchorUpsert.create).toMatchObject({
      id: rowId,
      appointmentId: anchorAppointments[0].id,
      barbershopId: SHOP_ID,
      publicId: referenceImageFixturePublicId(SHOP_ID, rowId),
      status: "ATTACHED",
      format: "jpeg",
      bytes: 16,
      width: 1080,
      height: 1350,
      uploadedBy: "PUBLIC",
      expiresAt: null,
      uploadSessionId: null,
    });

    // As referências futuras ficam em CONFIRMED/CHECKED_IN e respeitam o teto.
    const futureUpserts = upserts.filter(
      row => row.create.appointmentId !== anchorAppointments[0].id,
    );
    expect(futureUpserts.length).toBe(summary.createdFuture);
    const perAppointment = new Map<string, number>();
    for (const row of futureUpserts) {
      perAppointment.set(
        row.create.appointmentId,
        (perAppointment.get(row.create.appointmentId) ?? 0) + 1,
      );
      expect(row.create.status).toBe("ATTACHED");
      expect(row.create.id.startsWith(`${DEMO_REFERENCE_IMAGE_NAMESPACES.referenceImage}-`)).toBe(true);
      // Asset da LINHA: o `public_id` deriva do id da própria linha.
      expect(row.create.publicId).toBe(referenceImageFixturePublicId(SHOP_ID, row.create.id));
      // Nunca compartilha o asset com outra linha (nem com a âncora).
      expect(row.create.publicId).not.toBe(anchorUpsert.create.publicId);
    }
    for (const count of perAppointment.values()) {
      expect(count).toBeGreaterThanOrEqual(1);
      expect(count).toBeLessThanOrEqual(DEMO_REFERENCE_IMAGE_FUTURE_MAX_PER_APPOINTMENT);
    }

    // Antes/depois: 0 assets referenciados → 1 por linha viva (1:1).
    expect(summary.assetsBefore).toBe(0);
    expect(summary.assetsAfter).toBe(summary.created);
    expect(summary.attachedAfter).toBe(summary.created);
    expect(summary.migrated).toBe(0);
    expect(summary.legacyCandidates).toBe(0);
    expect(summary.legacyRemoved).toBe(0);
  });

  it("quando o provedor não devolve dimensões, grava 0 (nunca mede local)", async () => {
    const { client, upserts } = makeClient({ appointments: anchorAppointments });
    const storage = makeStorage();

    await seedDemoReferenceImages({
      client,
      storage,
      business: businessFor("barbearia", "BARBERSHOP"),
      shopId: SHOP_ID,
      examplesDir: dir,
      now: NOW,
    });

    expect(upserts[0].create.width).toBe(0);
    expect(upserts[0].create.height).toBe(0);
    expect(upserts[0].create.bytes).toBe(Buffer.byteLength("nao-e-uma-imagem"));
  });

  it("é idempotente: linha viva no banco → nada lido, nada reenviado", async () => {
    const { client, upserts } = makeClient({
      appointments: anchorAppointments,
      existingIds: [referenceImageFixtureId(SHOP_ID, "barba")],
    });
    const storage = makeStorage();

    const summary = await seedDemoReferenceImages({
      client,
      storage,
      business: businessFor("barbearia", "BARBERSHOP"),
      shopId: SHOP_ID,
      // Diretório com a pasta e o arquivo PRESENTES: se a checagem de banco
      // não viesse antes, o arquivo seria lido, subido e uma linha criada.
      examplesDir: dir,
      now: NOW,
    });

    expect(summary.existing).toBe(1);
    expect(summary.created).toBe(0);
    expect(summary.uploads).toBe(0);
    expect(summary.uploadAttempts).toBe(0);
    expect(storage.uploads).toHaveLength(0);
    expect(upserts).toHaveLength(0);
  });

  it("não ressuscita linha apagada pelo produto (deletedAt preenchido)", async () => {
    const anchorRowId = referenceImageFixtureId(SHOP_ID, "barba");
    const { client, upserts, updates } = makeClient({
      appointments: anchorAppointments,
      existingRows: [
        {
          id: anchorRowId,
          publicId: referenceImageFixturePublicId(SHOP_ID, anchorRowId),
          deletedAt: new Date("2026-12-01T00:00:00.000Z"),
        },
      ],
    });
    const storage = makeStorage();

    const summary = await seedDemoReferenceImages({
      client,
      storage,
      business: businessFor("barbearia", "BARBERSHOP"),
      shopId: SHOP_ID,
      examplesDir: dir,
      now: NOW,
    });

    expect(summary.deletedSkipped).toBe(1);
    expect(summary.created).toBe(0);
    expect(summary.migrated).toBe(0);
    expect(summary.existing).toBe(0);
    // Nem leitura de arquivo, nem upload, nem escrita (o `upsert` limparia
    // o `deletedAt` e ressuscitaria a linha).
    expect(storage.uploads).toHaveLength(0);
    expect(upserts).toHaveLength(0);
    expect(updates).toHaveLength(0);
    expect(summary.notes.join(" ")).toMatch(/não ressuscitada/u);
    expect(storage.deletions).toHaveLength(0);
  });

  it("migra linha viva do public_id legado (compartilhado) para o da própria linha", async () => {
    const anchorRowId = referenceImageFixtureId(SHOP_ID, "barba");
    const plannedPublicId = referenceImageFixturePublicId(SHOP_ID, anchorRowId);
    const legacyPublicId = referenceImageFixturePublicId(
      SHOP_ID,
      "d1a0b030-0000-4000-8000-000000000099",
    );
    expect(legacyPublicId).not.toBe(plannedPublicId);
    const { client, updates } = makeClient({
      appointments: anchorAppointments,
      existingRows: [{ id: anchorRowId, publicId: legacyPublicId }],
    });
    const storage = makeStorage({ width: 100, height: 100, bytes: 10 });

    const summary = await seedDemoReferenceImages({
      client,
      storage,
      business: businessFor("barbearia", "BARBERSHOP"),
      shopId: SHOP_ID,
      examplesDir: dir,
      now: NOW,
    });

    expect(summary.migrated).toBe(1);
    expect(summary.created).toBe(0);
    expect(summary.legacyCandidates).toBe(1);
    expect(updates).toHaveLength(1);
    expect(updates[0].where.id).toBe(anchorRowId);
    expect(updates[0].data.publicId).toBe(plannedPublicId);
    expect(updates[0].data.status).toBe("ATTACHED");
    // O asset da própria linha foi subido uma vez (o legado não é reenviado).
    expect(storage.uploads.map(item => item.publicId)).toEqual([plannedPublicId]);
    // Depois de confirmar a linha `ATTACHED`, o legado sem nenhuma linha viva
    // é apagado do storage.
    expect(summary.legacyRemoved).toBe(1);
    expect(storage.deletions).toEqual([legacyPublicId]);
    // Antes/depois: 1 asset compartilhado → 1 asset da linha (1:1).
    expect(summary.assetsBefore).toBe(1);
    expect(summary.assetsAfter).toBe(1);
    expect(summary.attachedAfter).toBe(1);
  });

  it("mantém o asset legado enquanto alguma linha viva ainda o referencia", async () => {
    const anchorRowId = referenceImageFixtureId(SHOP_ID, "barba");
    const anchorPublicId = referenceImageFixturePublicId(SHOP_ID, anchorRowId);
    const futureRowId = referenceImageFutureFixtureId(
      SHOP_ID,
      futureAppointments[0].id,
      "barba",
    );
    // Legado compartilhado: âncora e futura apontam para o MESMO asset.
    const { client } = makeClient({
      appointments: [anchorAppointments[0], futureAppointments[0]],
      existingRows: [
        { id: anchorRowId, publicId: anchorPublicId },
        { id: futureRowId, publicId: anchorPublicId },
      ],
    });
    const storage = makeStorage();

    const summary = await seedDemoReferenceImages({
      client,
      storage,
      business: businessFor("barbearia", "BARBERSHOP"),
      shopId: SHOP_ID,
      examplesDir: dir,
      now: NOW,
    });

    expect(summary.existing).toBe(1); // âncora intocada (já é da linha)
    expect(summary.migrated).toBe(1); // futura migrou para o asset próprio
    expect(summary.legacyCandidates).toBe(1); // o public_id compartilhado
    expect(storage.uploads.map(item => item.publicId)).toEqual([
      referenceImageFixturePublicId(SHOP_ID, futureRowId),
    ]);
    // A âncora segue viva usando o asset legado → NADA é apagado.
    expect(summary.legacyRemoved).toBe(0);
    expect(storage.deletions).toHaveLength(0);
    // Antes: 1 asset para 2 linhas (compartilhado) → depois: 2 assets / 2 linhas.
    expect(summary.assetsBefore).toBe(1);
    expect(summary.assetsAfter).toBe(2);
    expect(summary.attachedAfter).toBe(2);
  });

  it("limpeza de legados é adiada quando alguma linha prevista falha", async () => {
    const futureRowId = referenceImageFutureFixtureId(
      SHOP_ID,
      futureAppointments[0].id,
      "barba",
    );
    const legacyPublicId = referenceImageFixturePublicId(
      SHOP_ID,
      "d1a0b030-0000-4000-8000-000000000099",
    );
    const { client } = makeClient({
      appointments: [futureAppointments[0]], // sem âncora concluída
      existingRows: [{ id: futureRowId, publicId: legacyPublicId }],
    });
    const storage = makeStorage();
    storage.uploadPrivateBuffer = async () => {
      throw new Error("cloudinary fora do ar");
    };

    const summary = await seedDemoReferenceImages({
      client,
      storage,
      business: businessFor("barbearia", "BARBERSHOP"),
      shopId: SHOP_ID,
      examplesDir: dir,
      now: NOW,
    });

    expect(summary.failed).toBe(1);
    expect(summary.migrated).toBe(0);
    expect(summary.legacyCandidates).toBe(1);
    // Ordem exigida: sem TODAS as linhas confirmadas, nenhum legado é removido.
    expect(summary.legacyRemoved).toBe(0);
    expect(storage.deletions).toHaveLength(0);
    expect(summary.notes.join(" ")).toMatch(/adiada/u);
  });

  it("limpeza global espera TODOS os negócios e só remove legado sem linha viva", async () => {
    const storage = makeStorage();
    const livePublicIds = new Set(["legacy-b"]);
    let cleanupWhere: any = null;
    const client = {
      appointmentReferenceImage: {
        findMany: async (args: any) => {
          cleanupWhere = args.where;
          return [...livePublicIds].map(publicId => ({ id: `row-${publicId}`, publicId }));
        },
      },
    } as any;
    const ready = {
      shopId: "d1a0b001-5000-4000-8000-000000000001",
      summary: {
        businessId: "business-a",
        unresolved: 0,
        legacyPublicIds: ["legacy-a"],
        legacyRemoved: 0,
        notes: [],
      },
    } as any;
    const pending = {
      shopId: "d1a0b001-5000-4000-8000-000000000002",
      summary: {
        businessId: "business-b",
        unresolved: 1,
        legacyPublicIds: ["legacy-b"],
        legacyRemoved: 0,
        notes: [],
      },
    } as any;

    const blocked = await cleanupDemoReferenceImageLegacyAssets(client, storage, [
      ready,
      pending,
    ]);
    expect(blocked.blockedBy).toEqual(["business-b"]);
    expect(blocked.removed).toBe(0);
    expect(storage.deletions).toHaveLength(0);

    pending.summary.unresolved = 0;
    const cleaned = await cleanupDemoReferenceImageLegacyAssets(client, storage, [
      ready,
      pending,
    ]);
    expect(cleaned.removed).toBe(1);
    expect(cleaned.retained).toBe(1);
    expect(storage.deletions).toEqual(["legacy-a"]);
    // A verificação de linha viva é global por `public_id`, não limitada aos
    // tenants selecionados: nenhum legado sai havendo referência em qualquer
    // tenant.
    expect(cleanupWhere).toEqual({
      publicId: { in: ["legacy-a", "legacy-b"] },
      deletedAt: null,
    });
    expect(ready.summary.legacyRemoved).toBe(1);
    expect(pending.summary.legacyRemoved).toBe(0);
  });

  it("reconcilia e apaga asset obsoleto da fixture que ficou sem linha viva", async () => {
    const storage = makeStorage();
    const livePublicId = referenceImageFixturePublicId(
      SHOP_ID,
      "d1a0b030-5000-4000-8000-000000000001",
    );
    const obsoletePublicId = referenceImageFixturePublicId(
      SHOP_ID,
      "d1a0b030-5000-4000-8000-000000000002",
    );
    storage.listPrivateObjectIds = async prefix => {
      expect(prefix).toBe(demoReferenceImageFixturePrefix(SHOP_ID));
      return [livePublicId, obsoletePublicId];
    };
    const client = {
      appointmentReferenceImage: {
        findMany: async () => [{ publicId: livePublicId }],
      },
    } as any;
    const candidate = {
      shopId: SHOP_ID,
      summary: {
        businessId: "barbearia",
        unresolved: 0,
        legacyPublicIds: [],
        legacyRemoved: 0,
        obsoleteCandidates: 0,
        obsoleteRemoved: 0,
        notes: [],
      },
    } as any;

    const result = await cleanupDemoReferenceImageLegacyAssets(client, storage, [
      candidate,
    ]);

    expect(result.removed).toBe(1);
    expect(result.legacyRemoved).toBe(0);
    expect(result.obsoleteRemoved).toBe(1);
    expect(storage.deletions).toEqual([obsoletePublicId]);
    expect(candidate.summary.obsoleteCandidates).toBe(1);
    expect(candidate.summary.obsoleteRemoved).toBe(1);
  });

  it("sem âncora concluída ainda cobre os agendamentos futuros", async () => {
    const { client, upserts } = makeClient({
      appointments: [
        { ...anchorAppointments[0], completedAt: completedAt(120) },
        ...futureAppointments,
      ],
    });
    const storage = makeStorage();

    const summary = await seedDemoReferenceImages({
      client,
      storage,
      business: businessFor("barbearia", "BARBERSHOP"),
      shopId: SHOP_ID,
      examplesDir: dir,
      now: NOW,
    });

    expect(summary.createdCompleted).toBe(0);
    expect(summary.createdFuture).toBeGreaterThanOrEqual(1);
    expect(upserts.length).toBe(summary.created);
  });

  it("desliga por política do salão, storage local e pasta ausente", async () => {
    const storage = makeStorage();

    const off = await seedDemoReferenceImages({
      client: makeClient({ appointments: anchorAppointments, referenceImagesEnabled: false }).client,
      storage,
      business: businessFor("barbearia", "BARBERSHOP"),
      shopId: SHOP_ID,
      examplesDir: dir,
      now: NOW,
    });
    expect(off).toMatchObject({ skipped: 1, created: 0 });
    expect(off.notes.join(" ")).toMatch(/desligou/u);

    const semStorage = await seedDemoReferenceImages({
      client: makeClient({ appointments: anchorAppointments }).client,
      storage: {}, // DemoShowcaseLocalDevStorage não implementa o port privado
      business: businessFor("barbearia", "BARBERSHOP"),
      shopId: SHOP_ID,
      examplesDir: dir,
      now: NOW,
    });
    expect(semStorage).toMatchObject({ skipped: 1, created: 0 });
    expect(semStorage.notes.join(" ")).toMatch(/upload privado/u);

    const semPasta = await seedDemoReferenceImages({
      client: makeClient({ appointments: anchorAppointments }).client,
      storage,
      business: businessFor("barbearia", "BARBERSHOP"),
      shopId: SHOP_ID,
      examplesDir: null,
      now: NOW,
    });
    expect(semPasta).toMatchObject({ skipped: 1, created: 0 });

    const inexistente = await seedDemoReferenceImages({
      client: makeClient({ appointments: anchorAppointments }).client,
      storage,
      business: businessFor("barbearia", "BARBERSHOP"),
      shopId: SHOP_ID,
      examplesDir: path.join(dir, "nao-existe"),
      now: NOW,
    });
    expect(inexistente).toMatchObject({ skipped: 1, created: 0 });
    expect(inexistente.notes.join(" ")).toMatch(/inexistente/u);
    expect(storage.uploads).toHaveLength(0);
  });

  it("falha de upload/gravação vira contagem, não derruba o seed", async () => {
    const { client, upserts } = makeClient({ appointments: anchorAppointments });
    const storage = makeStorage();
    storage.uploadPrivateBuffer = async () => {
      throw new Error("cloudinary fora do ar");
    };
    const uploadFailed = await seedDemoReferenceImages({
      client,
      storage,
      business: businessFor("barbearia", "BARBERSHOP"),
      shopId: SHOP_ID,
      examplesDir: dir,
      now: NOW,
    });
    expect(uploadFailed).toMatchObject({ created: 0, failed: 1 });
    expect(upserts).toHaveLength(0);

    const { client: client2, upserts: upserts2 } = makeClient({
      appointments: anchorAppointments,
      failUpsert: true,
    });
    const dbFailed = await seedDemoReferenceImages({
      client: client2,
      storage: makeStorage(),
      business: businessFor("barbearia", "BARBERSHOP"),
      shopId: SHOP_ID,
      examplesDir: dir,
      now: NOW,
    });
    expect(dbFailed).toMatchObject({ created: 0, failed: 1 });
    expect(upserts2).toHaveLength(0);
  });

  it("asset já existente no storage não vira erro: grava a linha assim mesmo", async () => {
    const { client, upserts } = makeClient({ appointments: anchorAppointments });
    const storage = makeStorage();
    storage.uploadPrivateBuffer = async () => {
      throw new Error("Resource already exists");
    };

    const summary = await seedDemoReferenceImages({
      client,
      storage,
      business: businessFor("barbearia", "BARBERSHOP"),
      shopId: SHOP_ID,
      examplesDir: dir,
      now: NOW,
    });

    expect(summary).toMatchObject({
      created: 1,
      failed: 0,
      reused: 1,
      uploads: 0,
      uploadAttempts: 1,
    });
    expect(upserts[0].create).toMatchObject({ status: "ATTACHED", width: 0, height: 0 });
  });

  it("asset já existente reaproveita os metadados do provedor (dimensões reais)", async () => {
    const { client, upserts } = makeClient({ appointments: anchorAppointments });
    const storage = makeStorage();
    storage.uploadPrivateBuffer = async () => {
      throw new Error("Resource already exists");
    };
    storage.getPrivateObjectInfo = async () => ({ width: 516, height: 640, bytes: 36418 });

    const summary = await seedDemoReferenceImages({
      client,
      storage,
      business: businessFor("barbearia", "BARBERSHOP"),
      shopId: SHOP_ID,
      examplesDir: dir,
      now: NOW,
    });

    expect(summary).toMatchObject({ created: 1, failed: 0, reused: 1 });
    expect(upserts[0].create).toMatchObject({
      status: "ATTACHED",
      width: 516,
      height: 640,
      bytes: 36418,
    });
  });

  it("pré-checagem: asset já no storage é reutilizado SEM chamar upload", async () => {
    const { client, upserts } = makeClient({ appointments: anchorAppointments });
    const storage = makeStorage();
    storage.getPrivateObjectInfo = async () => ({ width: 516, height: 640, bytes: 36418 });
    storage.uploadPrivateBuffer = async () => {
      throw new Error("não deveria reenviar bytes de um asset existente");
    };

    const summary = await seedDemoReferenceImages({
      client,
      storage,
      business: businessFor("barbearia", "BARBERSHOP"),
      shopId: SHOP_ID,
      examplesDir: dir,
      now: NOW,
    });

    expect(summary).toMatchObject({
      created: 1,
      failed: 0,
      reused: 1,
      uploads: 0,
      uploadAttempts: 0,
    });
    expect(storage.uploads).toHaveLength(0);
    expect(upserts[0].create).toMatchObject({
      status: "ATTACHED",
      width: 516,
      height: 640,
      bytes: 36418,
    });
  });
});
