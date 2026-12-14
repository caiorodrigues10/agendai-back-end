import { beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { AppError } from "@/shared/errors/AppError";
import { MockBarbershopRepository } from "@/modules/barbershops/infra/repositories/mocks/MockBarbershopRepository";
import { ReferenceImagesAvailabilityService } from "../services/ReferenceImagesAvailabilityService";
import { UploadReferenceImageUseCase } from "./UploadReferenceImageUseCase";
import type { IReferenceImageRepository, ICreateReferenceImageInput } from "../repositories/IReferenceImageRepository";
import type { IPrivateImageStorage } from "@/shared/container/providers/StorageProvider/IPrivateImageStorage";

const SHOP_ID = "11111111-1111-1111-1111-111111111111";

async function jpeg(): Promise<Buffer> {
  return sharp({
    create: { width: 120, height: 90, channels: 3, background: { r: 1, g: 2, b: 3 } },
  })
    .jpeg()
    .toBuffer();
}

function makeRepository(overrides: Partial<IReferenceImageRepository> = {}) {
  return {
    create: vi.fn(async (data: ICreateReferenceImageInput) => ({
      id: "img-1",
      appointmentId: null,
      barbershopId: data.barbershopId,
      publicId: data.publicId,
      caption: data.caption,
      width: data.width,
      height: data.height,
      bytes: data.bytes,
      format: data.format,
      status: "PENDING" as const,
      uploadedBy: data.uploadedBy,
      uploadSessionId: data.uploadSessionId,
      uploadPhone: data.uploadPhone,
      uploadTokenHash: data.uploadTokenHash,
      expiresAt: data.expiresAt,
      deletedAt: null,
      createdAt: new Date(),
    })),
    findById: vi.fn(async () => null),
    findManyByIds: vi.fn(async () => []),
    listByAppointment: vi.fn(async () => []),
    attach: vi.fn(async () => 0),
    markDeleted: vi.fn(async () => undefined),
    updateCaption: vi.fn(async () => undefined),
    findSession: vi.fn(async () => null),
    findExpiredOrphans: vi.fn(async () => []),
    findRetentionDue: vi.fn(async () => []),
    findAttachedToCancelled: vi.fn(async () => []),
    countPendingByBarbershop: vi.fn(async () => 0),
    countPendingByPhone: vi.fn(async () => 0),
    findByStatus: vi.fn(async () => []),
    ...overrides,
  } satisfies IReferenceImageRepository;
}

function makeStorage(overrides: Partial<IPrivateImageStorage> = {}) {
  return {
    uploadPrivateBuffer: vi.fn(async () => ({ publicId: "x", bytes: 1 })),
    createSignedImageUrl: vi.fn(async () => "https://signed.example/img"),
    deletePrivateObject: vi.fn(async () => undefined),
    ...overrides,
  } satisfies IPrivateImageStorage;
}

function makeAvailability(enabled = true) {
  const shops = new MockBarbershopRepository();
  vi.spyOn(shops, "findReferenceImagesSettings").mockResolvedValue({
    businessSegment: "BARBERSHOP",
    referenceImagesEnabled: enabled,
  });
  return new ReferenceImagesAvailabilityService(shops);
}

describe("UploadReferenceImageUseCase", () => {
  let repository: IReferenceImageRepository;
  let storage: IPrivateImageStorage;

  beforeEach(() => {
    repository = makeRepository();
    storage = makeStorage();
  });

  it("recusa o upload quando o salão não aceita imagens (403)", async () => {
    const useCase = new UploadReferenceImageUseCase(
      repository,
      storage,
      makeAvailability(false)
    );

    await expect(
      useCase.execute({
        barbershopId: SHOP_ID,
        buffer: await jpeg(),
        mimeType: "image/jpeg",
        uploadedBy: "PUBLIC",
      })
    ).rejects.toThrowError(AppError);
  });

  it("sobe a imagem privada, grava a linha PENDING e devolve o token da sessão", async () => {
    const useCase = new UploadReferenceImageUseCase(
      repository,
      storage,
      makeAvailability()
    );

    const result = await useCase.execute({
      barbershopId: SHOP_ID,
      buffer: await jpeg(),
      mimeType: "image/jpeg",
      caption: "  unha, natural  ",
      uploadedBy: "PUBLIC",
      phone: "(11) 98888-7777",
    });

    expect(storage.uploadPrivateBuffer).toHaveBeenCalledTimes(1);
    const uploadArg = vi.mocked(storage.uploadPrivateBuffer).mock.calls[0][0];
    // Pasta do tenant + id gerado pelo backend (nunca o nome do cliente).
    expect(uploadArg.publicId).toMatch(
      new RegExp(`^agendaja/${SHOP_ID}/reference-images/[0-9a-f-]{36}$`)
    );
    expect(uploadArg.buffer.length).toBeGreaterThan(0);

    expect(repository.create).toHaveBeenCalledTimes(1);
    const created = vi.mocked(repository.create).mock.calls[0][0];
    expect(created).not.toHaveProperty("status"); // status é PENDING no repositório
    expect(created.caption).toBe("unha, natural");
    expect(created.uploadPhone).toBe("11988887777");
    expect(created.uploadTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(created.expiresAt).toBeInstanceOf(Date);

    expect(result.uploadSessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.uploadToken.length).toBeGreaterThan(20);
  });

  it("continua a mesma sessão quando o cliente apresenta id + token", async () => {
    const session = {
      id: "img-0",
      appointmentId: null,
      barbershopId: SHOP_ID,
      publicId: "old",
      caption: null,
      width: 1,
      height: 1,
      bytes: 1,
      format: "jpeg",
      status: "PENDING" as const,
      uploadedBy: "PUBLIC" as const,
      uploadSessionId: "22222222-2222-2222-2222-222222222222",
      uploadPhone: null,
      uploadTokenHash: null,
      expiresAt: new Date(),
      deletedAt: null,
      createdAt: new Date(),
    };
    const { hashUploadToken } = await import("../services/referenceImageTokens");
    const repo = makeRepository({
      findSession: vi.fn(async () => ({
        ...session,
        uploadTokenHash: hashUploadToken("token-secreto"),
      })),
    });

    const useCase = new UploadReferenceImageUseCase(repo, storage, makeAvailability());
    const result = await useCase.execute({
      barbershopId: SHOP_ID,
      buffer: await jpeg(),
      mimeType: "image/jpeg",
      uploadedBy: "PUBLIC",
      uploadSessionId: session.uploadSessionId,
      uploadToken: "token-secreto",
    });

    expect(result.uploadSessionId).toBe(session.uploadSessionId);
    expect(result.uploadToken).toBe("token-secreto");
  });

  it("recusa sessão com token errado (403) e não cria outra sessão", async () => {
    const { hashUploadToken } = await import("../services/referenceImageTokens");
    const repo = makeRepository({
      findSession: vi.fn(async () => ({
        id: "img-0",
        appointmentId: null,
        barbershopId: SHOP_ID,
        publicId: "old",
        caption: null,
        width: 1,
        height: 1,
        bytes: 1,
        format: "jpeg",
        status: "PENDING" as const,
        uploadedBy: "PUBLIC" as const,
        uploadSessionId: "22222222-2222-2222-2222-222222222222",
        uploadPhone: null,
        uploadTokenHash: hashUploadToken("token-certo"),
        expiresAt: new Date(),
        deletedAt: null,
        createdAt: new Date(),
      })),
    });

    const useCase = new UploadReferenceImageUseCase(repo, storage, makeAvailability());
    await expect(
      useCase.execute({
        barbershopId: SHOP_ID,
        buffer: await jpeg(),
        mimeType: "image/jpeg",
        uploadedBy: "PUBLIC",
        uploadSessionId: "22222222-2222-2222-2222-222222222222",
        uploadToken: "token-errado",
      })
    ).rejects.toThrowError(/Sessão de upload inválida/i);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("recusa legenda acima de 140 caracteres", async () => {
    const useCase = new UploadReferenceImageUseCase(
      repository,
      storage,
      makeAvailability()
    );
    await expect(
      useCase.execute({
        barbershopId: SHOP_ID,
        buffer: await jpeg(),
        mimeType: "image/jpeg",
        uploadedBy: "PUBLIC",
        caption: "x".repeat(141),
      })
    ).rejects.toThrowError(/140 caracteres/i);
  });

  it("quando o storage falha, a mensagem é clara e nada é gravado", async () => {
    const storageWithError = makeStorage({
      uploadPrivateBuffer: vi.fn(async () => {
        throw new Error("cloudinary fora do ar");
      }),
    });
    const useCase = new UploadReferenceImageUseCase(
      repository,
      storageWithError,
      makeAvailability()
    );

    try {
      await useCase.execute({
        barbershopId: SHOP_ID,
        buffer: await jpeg(),
        mimeType: "image/jpeg",
        uploadedBy: "PUBLIC",
      });
      throw new Error("deveria ter lançado");
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).statusCode).toBe(503);
      expect((err as AppError).message).toMatch(/continue sem imagem/i);
    }
    expect(repository.create).not.toHaveBeenCalled();
  });

  it("remove o asset do storage quando a gravação da linha falha", async () => {
    const repo = makeRepository({
      create: vi.fn(async () => {
        throw new Error("db fora");
      }),
    });
    const storageOk = makeStorage();
    const useCase = new UploadReferenceImageUseCase(repo, storageOk, makeAvailability());

    await expect(
      useCase.execute({
        barbershopId: SHOP_ID,
        buffer: await jpeg(),
        mimeType: "image/jpeg",
        uploadedBy: "PUBLIC",
      })
    ).rejects.toThrowError(/db fora/);

    expect(storageOk.deletePrivateObject).toHaveBeenCalledTimes(1);
  });

  it("aplica o rate limit por salão (PENDINGS acumulados)", async () => {
    const repo = makeRepository({
      countPendingByBarbershop: vi.fn(async () => 50),
    });
    const useCase = new UploadReferenceImageUseCase(repo, storage, makeAvailability());

    await expect(
      useCase.execute({
        barbershopId: SHOP_ID,
        buffer: await jpeg(),
        mimeType: "image/jpeg",
        uploadedBy: "PUBLIC",
      })
    ).rejects.toThrowError(/muitas imagens/i);
  });

  it("aplica o rate limit por telefone", async () => {
    const repo = makeRepository({
      countPendingByPhone: vi.fn(async () => 10),
    });
    const useCase = new UploadReferenceImageUseCase(repo, storage, makeAvailability());

    await expect(
      useCase.execute({
        barbershopId: SHOP_ID,
        buffer: await jpeg(),
        mimeType: "image/jpeg",
        uploadedBy: "PUBLIC",
        phone: "11988887777",
      })
    ).rejects.toThrowError(/muitas imagens/i);
  });
});
