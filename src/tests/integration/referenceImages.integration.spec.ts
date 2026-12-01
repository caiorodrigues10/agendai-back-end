/// <reference types="vitest/globals" />
/**
 * Integração das IMAGENS DE REFERÊNCIA — Postgres real + Cloudinary MOCKADO.
 *
 * O Cloudinary NUNCA é chamado: o container recebe um adapter injetado no
 * token `ReferenceImageStorage` (o port `IPrivateImageStorage`). Assim a rede
 * não é tocada e o teste é determinístico.
 *
 * Cobertura:
 *  · upload → vínculo → listagem com URL assinada → cancelamento → remoção;
 *  · órfã expirada é limpa pelo cron;
 *  · retenção (N dias após a conclusão) é limpa pelo cron;
 *  · falha do Cloudinary NÃO impede o agendamento (o cliente agenda sem imagem);
 *  · IDOR: salão B não vincula, não lista e não apaga a imagem do salão A;
 *  · segmento desligado → 403 `REFERENCE_IMAGES_NOT_AVAILABLE`;
 *  · rate limit por salão;
 *  · PENDING de outra sessão não pode ser vinculado;
 *  · RLS com papel `NOBYPASSRLS` (o papel de dev é superusuário e ignora RLS).
 */
import { randomUUID } from "node:crypto";
import { Client, type PoolClient } from "pg";
import sharp from "sharp";
import { container } from "tsyringe";
import "@/shared/container";
import { prisma } from "@/libs/prismaClient";
import { startPostgresHarness, type PostgresHarness } from "../helpers/postgres";
import type { IPrivateImageStorage } from "@/shared/container/providers/StorageProvider/IPrivateImageStorage";
import { PrismaReferenceImageRepository } from "@/modules/appointments/referenceImages/infra/repositories/PrismaReferenceImageRepository";
import { UploadReferenceImageUseCase } from "@/modules/appointments/referenceImages/useCases/UploadReferenceImageUseCase";
import { DeletePendingReferenceImageUseCase } from "@/modules/appointments/referenceImages/useCases/DeletePendingReferenceImageUseCase";
import { ListAppointmentReferenceImagesUseCase } from "@/modules/appointments/referenceImages/useCases/ListAppointmentReferenceImagesUseCase";
import { DeleteReferenceImageUseCase } from "@/modules/appointments/referenceImages/useCases/DeleteReferenceImageUseCase";
import { CleanupReferenceImagesUseCase } from "@/modules/appointments/referenceImages/useCases/CleanupReferenceImagesUseCase";
import { ReferenceImagesAvailabilityService } from "@/modules/appointments/referenceImages/services/ReferenceImagesAvailabilityService";
import { ReferenceImageDeletionService } from "@/modules/appointments/referenceImages/services/ReferenceImageDeletionService";
import { AppError } from "@/shared/errors/AppError";

const ROLE = "reference_images_rls_probe";
const PROBE_PASSWORD = "refimg_probe_tmp";

/** Adapter mockado do Cloudinary — nenhuma chamada de rede. */
class MockPrivateImageStorage implements IPrivateImageStorage {
  public uploaded: string[] = [];
  public deleted: string[] = [];
  public signed: Array<{ publicId: string; ttl: number }> = [];
  public failUpload = false;
  public failDelete = false;

  async uploadPrivateBuffer(input: {
    folder: string;
    publicId: string;
    buffer: Buffer;
    mimeType: string;
  }): Promise<{ publicId: string; bytes: number }> {
    if (this.failUpload) throw new Error("cloudinary indisponível (mock)");
    this.uploaded.push(input.publicId);
    return { publicId: input.publicId, bytes: input.buffer.byteLength };
  }

  async createSignedImageUrl(
    publicId: string,
    expiresInSeconds: number
  ): Promise<string> {
    this.signed.push({ publicId, ttl: expiresInSeconds });
    return `https://signed.mock/${encodeURIComponent(publicId)}?expires=${expiresInSeconds}`;
  }

  async deletePrivateObject(publicId: string): Promise<void> {
    if (this.failDelete) throw new Error("cloudinary indisponível (mock)");
    this.deleted.push(publicId);
  }
}

async function jpeg(width = 120, height = 90): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 12, g: 34, b: 56 },
    },
  })
    .jpeg()
    .toBuffer();
}

describe("imagens de referência — integração (Postgres real, Cloudinary mockado)", () => {
  let harness: PostgresHarness | undefined;
  const storage = new MockPrivateImageStorage();
  const repository = new PrismaReferenceImageRepository();
  const deletion = new ReferenceImageDeletionService(storage);
  const availability = new ReferenceImagesAvailabilityService(
    // O repositório de salões real é usado; o container resolve o mesmo.
    container.resolve("BarbershopRepository") as any
  );

  let shopA = "";
  let shopB = "";
  let shopSensitive = "";
  let serviceA = "";
  let appointmentA = "";
  let appointmentB = "";

  function uploadUseCase() {
    return new UploadReferenceImageUseCase(repository, storage, availability);
  }

  beforeAll(async () => {
    harness = await startPostgresHarness();

    // Adapter injetado no container (o resto da app continua igual).
    container.registerInstance<IPrivateImageStorage>(
      "ReferenceImageStorage",
      storage
    );

    const shopARow = await prisma.barbershop.create({
      data: {
        name: `RefImg A ${randomUUID()}`,
        whatsapp: "11990000101",
        businessSegment: "NAIL_STUDIO",
        referenceImagesEnabled: null,
      },
    });
    const shopBRow = await prisma.barbershop.create({
      data: {
        name: `RefImg B ${randomUUID()}`,
        whatsapp: "11990000102",
        businessSegment: "NAIL_STUDIO",
        referenceImagesEnabled: null,
      },
    });
    const shopSensitiveRow = await prisma.barbershop.create({
      data: {
        name: `RefImg Sensivel ${randomUUID()}`,
        whatsapp: "11990000103",
        businessSegment: "LAW_FIRM",
        referenceImagesEnabled: null,
      },
    });
    shopA = shopARow.id;
    shopB = shopBRow.id;
    shopSensitive = shopSensitiveRow.id;

    const serviceARow = await prisma.service.create({
      data: {
        barbershopId: shopA,
        name: "Manicure RLS",
        price: 60,
        avgTimeMinutes: 30,
        icon: "scissors",
      },
    });
    const serviceBRow = await prisma.service.create({
      data: {
        barbershopId: shopB,
        name: "Manicure RLS B",
        price: 60,
        avgTimeMinutes: 30,
        icon: "scissors",
      },
    });
    serviceA = serviceARow.id;

    const aptA = await prisma.appointment.create({
      data: {
        barbershopId: shopA,
        serviceId: serviceA,
        customerName: "Cliente RefImg A",
        whatsapp: "11990000111",
        date: new Date("2026-12-02T00:00:00.000Z"),
        time: "10:00",
        status: "CONFIRMED",
      },
    });
    const aptB = await prisma.appointment.create({
      data: {
        barbershopId: shopB,
        serviceId: serviceBRow.id,
        customerName: "Cliente RefImg B",
        whatsapp: "11990000112",
        date: new Date("2026-12-02T00:00:00.000Z"),
        time: "11:00",
        status: "CONFIRMED",
      },
    });
    appointmentA = aptA.id;
    appointmentB = aptB.id;
  }, 180_000);

  afterAll(async () => {
    try {
      await prisma.appointmentReferenceImage.deleteMany({
        where: { barbershopId: { in: [shopA, shopB, shopSensitive] } },
      });
      await prisma.appointment.deleteMany({
        where: { barbershopId: { in: [shopA, shopB, shopSensitive] } },
      });
      await prisma.service.deleteMany({
        where: { barbershopId: { in: [shopA, shopB, shopSensitive] } },
      });
      await prisma.barbershop.deleteMany({
        where: { id: { in: [shopA, shopB, shopSensitive] } },
      });
    } catch {
      /* best-effort */
    }
    await harness?.stop();
  });

  it("upload → anexo → lista com URL assinada → cancelamento → remoção", async () => {
    const uploaded = await uploadUseCase().execute({
      barbershopId: shopA,
      buffer: await jpeg(),
      mimeType: "image/jpeg",
      caption: "referência",
      uploadedBy: "PUBLIC",
      phone: "11990000111",
    });

    expect(uploaded.id).toBeTruthy();
    expect(storage.uploaded).toHaveLength(1);
    expect(storage.uploaded[0]).toMatch(
      new RegExp(`^agendaja/${shopA}/reference-images/`)
    );

    // Vínculo (mesma sessão + mesmo telefone).
    const { attachReferenceImagesInTx } = await import(
      "@/modules/appointments/referenceImages/services/attachReferenceImages"
    );
    await prisma.$transaction(async (tx) => {
      await attachReferenceImagesInTx(tx as any, {
        barbershopId: shopA,
        appointmentId: appointmentA,
        imageIds: [uploaded.id],
      });
    });

    const attached = await prisma.appointmentReferenceImage.findUnique({
      where: { id: uploaded.id },
    });
    expect(attached?.status).toBe("ATTACHED");
    expect(attached?.appointmentId).toBe(appointmentA);
    expect(attached?.expiresAt).toBeNull();

    // Listagem (painel) — URL assinada de curta duração.
    const listUseCase = new ListAppointmentReferenceImagesUseCase(
      repository,
      container.resolve("AppointmentRepository") as any,
      storage
    );
    const images = await listUseCase.execute(appointmentA, {
      role: "OWNER",
      barbershopId: shopA,
    });
    expect(images).toHaveLength(1);
    expect(images[0]!.url).toContain("https://signed.mock/");
    expect(storage.signed[0]!.ttl).toBeGreaterThan(0);
    expect(storage.signed[0]!.ttl).toBeLessThanOrEqual(600);

    // Cancelamento → remoção imediata.
    await prisma.appointment.update({
      where: { id: appointmentA },
      data: { status: "CANCELLED", canceledAt: new Date() },
    });
    const cleanup = new CleanupReferenceImagesUseCase(repository, deletion);
    const result = await cleanup.execute(new Date());
    expect(result.cancelledDeleted).toBeGreaterThanOrEqual(1);
    expect(storage.deleted).toContain(
      attached!.publicId
    );

    const deletedRow = await prisma.appointmentReferenceImage.findUnique({
      where: { id: uploaded.id },
    });
    expect(deletedRow?.status).toBe("DELETED");
    expect(deletedRow?.deletedAt).toBeInstanceOf(Date);

    // Restaura o agendamento para os próximos testes.
    await prisma.appointment.update({
      where: { id: appointmentA },
      data: { status: "CONFIRMED", canceledAt: null },
    });
  });

  it("órfã expirada é removida pelo cleanup", async () => {
    const uploaded = await uploadUseCase().execute({
      barbershopId: shopA,
      buffer: await jpeg(),
      mimeType: "image/jpeg",
      uploadedBy: "PUBLIC",
    });

    // Expira a órfã.
    await prisma.appointmentReferenceImage.update({
      where: { id: uploaded.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const cleanup = new CleanupReferenceImagesUseCase(repository, deletion);
    const result = await cleanup.execute(new Date());
    expect(result.orphansDeleted).toBeGreaterThanOrEqual(1);

    const row = await prisma.appointmentReferenceImage.findUnique({
      where: { id: uploaded.id },
    });
    expect(row?.status).toBe("DELETED");
    expect(storage.deleted).toContain(row!.publicId);
  });

  it("retenção: imagem de atendimento concluído há N dias é removida", async () => {
    const uploaded = await uploadUseCase().execute({
      barbershopId: shopA,
      buffer: await jpeg(),
      mimeType: "image/jpeg",
      uploadedBy: "PUBLIC",
    });

    const { attachReferenceImagesInTx } = await import(
      "@/modules/appointments/referenceImages/services/attachReferenceImages"
    );
    await prisma.$transaction(async (tx) => {
      await attachReferenceImagesInTx(tx as any, {
        barbershopId: shopA,
        appointmentId: appointmentA,
        imageIds: [uploaded.id],
      });
    });

    // Concluído há 120 dias (retention padrão = 90).
    await prisma.appointment.update({
      where: { id: appointmentA },
      data: {
        status: "COMPLETED",
        completedAt: new Date(Date.now() - 120 * 24 * 60 * 60 * 1000),
      },
    });

    const cleanup = new CleanupReferenceImagesUseCase(repository, deletion);
    const result = await cleanup.execute(new Date());
    expect(result.retentionDeleted).toBeGreaterThanOrEqual(1);

    const row = await prisma.appointmentReferenceImage.findUnique({
      where: { id: uploaded.id },
    });
    expect(row?.status).toBe("DELETED");

    await prisma.appointment.update({
      where: { id: appointmentA },
      data: { status: "CONFIRMED", completedAt: null },
    });
  });

  it("falha do Cloudinary no upload devolve erro claro e NÃO impede o agendamento", async () => {
    storage.failUpload = true;
    try {
      await uploadUseCase().execute({
        barbershopId: shopA,
        buffer: await jpeg(),
        mimeType: "image/jpeg",
        uploadedBy: "PUBLIC",
      });
      throw new Error("deveria ter lançado");
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).statusCode).toBe(503);
      expect((err as AppError).message).toMatch(/continue sem imagem/i);
    } finally {
      storage.failUpload = false;
    }

    // O agendamento sem imagens continua funcionando (nenhuma imagem involved).
    const appointment = await prisma.appointment.create({
      data: {
        barbershopId: shopA,
        serviceId: serviceA,
        customerName: "Cliente sem imagem",
        whatsapp: "11990000199",
        date: new Date("2026-12-03T00:00:00.000Z"),
        time: "10:00",
        status: "CONFIRMED",
      },
    });
    expect(appointment.id).toBeTruthy();
    await prisma.appointment.delete({ where: { id: appointment.id } });
  });

  it("segmento desligado recusa o upload com 403 REFERENCE_IMAGES_NOT_AVAILABLE", async () => {
    try {
      await uploadUseCase().execute({
        barbershopId: shopSensitive,
        buffer: await jpeg(),
        mimeType: "image/jpeg",
        uploadedBy: "PUBLIC",
      });
      throw new Error("deveria ter lançado");
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).statusCode).toBe(403);
      expect((err as AppError).code).toBe("REFERENCE_IMAGES_NOT_AVAILABLE");
    }
  });

  it("IDOR: salão B não lista, não apaga e não vincula a imagem do salão A", async () => {
    const uploaded = await uploadUseCase().execute({
      barbershopId: shopA,
      buffer: await jpeg(),
      mimeType: "image/jpeg",
      uploadedBy: "PUBLIC",
    });

    const listUseCase = new ListAppointmentReferenceImagesUseCase(
      repository,
      container.resolve("AppointmentRepository") as any,
      storage
    );

    // Listar o agendamento do salão A como dono do salão B → 403.
    await expect(
      listUseCase.execute(appointmentA, { role: "OWNER", barbershopId: shopB })
    ).rejects.toThrowError(/Acesso negado/i);

    // Apagar a imagem do salão A como dono do salão B → 403 (o agendamento
    // pertence a outro tenant; o dono B nem chega na imagem).
    const deleteUseCase = new DeleteReferenceImageUseCase(
      repository,
      container.resolve("AppointmentRepository") as any,
      deletion
    );
    await expect(
      deleteUseCase.execute({
        appointmentId: appointmentA,
        imageId: uploaded.id,
        requestingUser: { role: "OWNER", barbershopId: shopB, id: randomUUID() },
      })
    ).rejects.toThrowError(/Acesso negado/i);

    // Vincular a PENDING do salão A a um agendamento do salão B → 400.
    const { assertReferenceImagesAttachable } = await import(
      "@/modules/appointments/referenceImages/services/attachReferenceImages"
    );
    await expect(
      assertReferenceImagesAttachable({
        barbershopId: shopB,
        imageIds: [uploaded.id],
        uploadSessionId: uploaded.uploadSessionId,
        tx: prisma as any,
      })
    ).rejects.toThrowError(/não foram encontradas/i);

    const stillPending = await prisma.appointmentReferenceImage.findUnique({
      where: { id: uploaded.id },
    });
    expect(stillPending?.status).toBe("PENDING");
    expect(stillPending?.barbershopId).toBe(shopA);
  });

  it("não vincula PENDING de outra sessão de upload", async () => {
    const uploaded = await uploadUseCase().execute({
      barbershopId: shopA,
      buffer: await jpeg(),
      mimeType: "image/jpeg",
      uploadedBy: "PUBLIC",
    });

    const { assertReferenceImagesAttachable } = await import(
      "@/modules/appointments/referenceImages/services/attachReferenceImages"
    );
    await expect(
      assertReferenceImagesAttachable({
        barbershopId: shopA,
        imageIds: [uploaded.id],
        uploadSessionId: randomUUID(),
        phone: "11900000000",
        tx: prisma as any,
      })
    ).rejects.toThrowError(/não pertence a este agendamento/i);
  });

  it("apagar PENDING exige o token da sessão", async () => {
    const uploaded = await uploadUseCase().execute({
      barbershopId: shopA,
      buffer: await jpeg(),
      mimeType: "image/jpeg",
      uploadedBy: "PUBLIC",
    });

    const deletePending = new DeletePendingReferenceImageUseCase(
      repository,
      deletion
    );

    await expect(
      deletePending.execute({
        barbershopId: shopA,
        id: uploaded.id,
        uploadToken: "token-errado",
      })
    ).rejects.toThrowError(/Sessão de upload inválida/i);

    await deletePending.execute({
      barbershopId: shopA,
      id: uploaded.id,
      uploadToken: uploaded.uploadToken,
    });

    const row = await prisma.appointmentReferenceImage.findUnique({
      where: { id: uploaded.id },
    });
    expect(row?.status).toBe("DELETED");
    expect(storage.deleted).toContain(row!.publicId);
  });

  it("DI: o container resolve os use cases com TODAS as dependências injetadas", async () => {
    // Regressão: `tsx`/esbuild NÃO emite metadata de decorator, então uma
    // dependência de classe (ex.: `ReferenceImagesAvailabilityService`)
    // precisa de `@inject(Classe)` explícito — sem isso o tsyringe injeta
    // `undefined` e a rota quebra com 500 em tempo de execução.
    const resolvedUpload = container.resolve(UploadReferenceImageUseCase);
    expect(resolvedUpload).toBeInstanceOf(UploadReferenceImageUseCase);
    expect((resolvedUpload as any).availability).toBeInstanceOf(
      ReferenceImagesAvailabilityService
    );
    expect((resolvedUpload as any).storage).toBeInstanceOf(
      MockPrivateImageStorage
    );

    const resolvedCleanup = container.resolve(CleanupReferenceImagesUseCase);
    expect((resolvedCleanup as any).deletion).toBeInstanceOf(
      ReferenceImageDeletionService
    );

    const resolvedDeletePending = container.resolve(
      DeletePendingReferenceImageUseCase
    );
    expect((resolvedDeletePending as any).deletion).toBeInstanceOf(
      ReferenceImageDeletionService
    );

    const resolvedDelete = container.resolve(DeleteReferenceImageUseCase);
    expect((resolvedDelete as any).deletion).toBeInstanceOf(
      ReferenceImageDeletionService
    );
  });

  it("rate limit por salão (PENDINGS acumulados)", async () => {
    // 50 PENDINGs no salão B → o upload seguinte é recusado.
    await prisma.appointmentReferenceImage.createMany({
      data: Array.from({ length: 50 }, () => ({
        barbershopId: shopB,
        publicId: `agendaja/${shopB}/reference-images/${randomUUID()}`,
        caption: null,
        width: 10,
        height: 10,
        bytes: 100,
        format: "jpeg",
        status: "PENDING" as const,
        uploadedBy: "PUBLIC" as const,
        uploadSessionId: randomUUID(),
        uploadPhone: null,
        uploadTokenHash: null,
        expiresAt: new Date(Date.now() + 3_600_000),
      })),
    });

    try {
      await uploadUseCase().execute({
        barbershopId: shopB,
        buffer: await jpeg(),
        mimeType: "image/jpeg",
        uploadedBy: "PUBLIC",
      });
      throw new Error("deveria ter lançado");
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).statusCode).toBe(429);
    } finally {
      await prisma.appointmentReferenceImage.deleteMany({
        where: { barbershopId: shopB, status: "PENDING" },
      });
    }
  });

  it("RLS: a tabela tem RLS FORÇADA e o papel NOBYPASSRLS só vê o próprio tenant", async () => {
    // Cria o papel probe (o papel de dev é superusuário e ignora RLS).
    await prisma.$executeRawUnsafe(
      `DO $$ BEGIN
         IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN
           CREATE ROLE ${ROLE} NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION LOGIN PASSWORD '${PROBE_PASSWORD}';
         END IF;
       END $$;`
    );
    await prisma.$executeRawUnsafe(
      `GRANT USAGE ON SCHEMA public TO ${ROLE}`
    );
    await prisma.$executeRawUnsafe(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON appointment_reference_images TO ${ROLE}`
    );

    const [probe] = await prisma.$queryRawUnsafe<
      { rolsuper: boolean; rolbypassrls: boolean }[]
    >(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = '${ROLE}'`);
    expect(probe.rolsuper).toBe(false);
    expect(probe.rolbypassrls).toBe(false);

    const [rls] = await prisma.$queryRawUnsafe<
      { relrowsecurity: boolean; relforcerowsecurity: boolean }[]
    >(
      `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'appointment_reference_images'`
    );
    expect(rls.relrowsecurity).toBe(true);
    expect(rls.relforcerowsecurity).toBe(true);

    const uploadedA = await uploadUseCase().execute({
      barbershopId: shopA,
      buffer: await jpeg(),
      mimeType: "image/jpeg",
      uploadedBy: "PUBLIC",
    });
    const uploadedB = await uploadUseCase().execute({
      barbershopId: shopB,
      buffer: await jpeg(),
      mimeType: "image/jpeg",
      uploadedBy: "PUBLIC",
    });

    const url = new URL(process.env.DATABASE_URL!);
    const client = new Client({
      host: url.hostname,
      port: Number(url.port || 5432),
      database: url.pathname.replace(/^\//, "") || "agendai_db",
      user: ROLE,
      password: PROBE_PASSWORD,
    });
    await client.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `SELECT set_config('app.current_barbershop_id', $1, true)`,
        [shopA]
      );
      const visible = await client.query(
        `SELECT id::text AS id FROM appointment_reference_images`
      );
      const ids = visible.rows.map((r: { id: string }) => r.id);
      expect(ids).toContain(uploadedA.id);
      expect(ids).not.toContain(uploadedB.id);
      await client.query("ROLLBACK");
    } finally {
      await client.end();
    }

    await prisma.appointmentReferenceImage.deleteMany({
      where: { id: { in: [uploadedA.id, uploadedB.id] } },
    });
  });

  it("cleanup do dono apaga a imagem e registra auditoria", async () => {
    const uploaded = await uploadUseCase().execute({
      barbershopId: shopA,
      buffer: await jpeg(),
      mimeType: "image/jpeg",
      uploadedBy: "PUBLIC",
    });

    const { attachReferenceImagesInTx } = await import(
      "@/modules/appointments/referenceImages/services/attachReferenceImages"
    );
    await prisma.$transaction(async (tx) => {
      await attachReferenceImagesInTx(tx as any, {
        barbershopId: shopA,
        appointmentId: appointmentA,
        imageIds: [uploaded.id],
      });
    });

    const owner = await prisma.user.create({
      data: {
        barbershopId: shopA,
        name: "Dono RefImg",
        email: `refimg-${randomUUID()}@example.com`,
        password: "x",
        role: "OWNER",
      },
    });

    const deleteUseCase = new DeleteReferenceImageUseCase(
      repository,
      container.resolve("AppointmentRepository") as any,
      deletion
    );
    await deleteUseCase.execute({
      appointmentId: appointmentA,
      imageId: uploaded.id,
      requestingUser: { role: "OWNER", barbershopId: shopA, id: owner.id },
    });

    const row = await prisma.appointmentReferenceImage.findUnique({
      where: { id: uploaded.id },
    });
    expect(row?.status).toBe("DELETED");

    const audit = await prisma.auditLog.findFirst({
      where: { resourceId: uploaded.id, action: "REFERENCE_IMAGE_DELETED" },
    });
    expect(audit).toBeTruthy();

    await prisma.user.delete({ where: { id: owner.id } });
  });
});
