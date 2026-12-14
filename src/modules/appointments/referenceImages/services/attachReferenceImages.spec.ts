import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import type { IReferenceImageRecord } from "../dtos/IReferenceImageDTO";
import { AppError } from "@/shared/errors/AppError";
import {
  assertReferenceImagesAttachable,
  attachReferenceImagesInTx,
} from "./attachReferenceImages";

const SHOP_A = "11111111-1111-1111-1111-111111111111";
const SESSION_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const SESSION_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

type PendingRow = Pick<IReferenceImageRecord,
  "id" | "status" | "appointmentId" | "uploadSessionId" | "uploadPhone" | "expiresAt"
>;

function row(overrides: Partial<PendingRow> = {}): PendingRow {
  return {
    id: "img-1",
    status: "PENDING",
    appointmentId: null,
    uploadSessionId: SESSION_A,
    uploadPhone: null,
    expiresAt: new Date(Date.now() + 60_000),
    ...overrides,
  };
}

function makeTx(rows: PendingRow[]) {
  return {
    appointmentReferenceImage: {
      findMany: vi.fn(async () => rows),
      updateMany: vi.fn(async (_args: Prisma.AppointmentReferenceImageUpdateManyArgs) => ({ count: rows.length })),
    },
  };
}

describe("assertReferenceImagesAttachable", () => {
  it("aceita imagem da mesma sessão de upload", async () => {
    const tx = makeTx([row()]);
    await expect(
      assertReferenceImagesAttachable({
        barbershopId: SHOP_A,
        imageIds: ["img-1"],
        uploadSessionId: SESSION_A,
        tx,
      })
    ).resolves.toBeUndefined();
  });

  it("aceita imagem do mesmo telefone do agendamento", async () => {
    const tx = makeTx([row({ uploadSessionId: null, uploadPhone: "11988887777" })]);
    await expect(
      assertReferenceImagesAttachable({
        barbershopId: SHOP_A,
        imageIds: ["img-1"],
        phone: "11988887777",
        tx,
      })
    ).resolves.toBeUndefined();
  });

  it("recusa imagem de OUTRA sessão de upload e outro telefone", async () => {
    const tx = makeTx([row()]);
    await expect(
      assertReferenceImagesAttachable({
        barbershopId: SHOP_A,
        imageIds: ["img-1"],
        uploadSessionId: SESSION_B,
        phone: "11900000000",
        tx,
      })
    ).rejects.toThrowError(/não pertence a este agendamento/i);
  });

  it("recusa imagem de outro salão (não encontrada no filtro do tenant)", async () => {
    const tx = makeTx([]); // o where filtra por barbershopId → nada volta
    await expect(
      assertReferenceImagesAttachable({
        barbershopId: SHOP_A,
        imageIds: ["img-1"],
        uploadSessionId: SESSION_A,
        tx,
      })
    ).rejects.toThrowError(/não foram encontradas/i);
  });

  it("recusa imagem já anexada a outro agendamento", async () => {
    const tx = makeTx([
      row({ status: "ATTACHED", appointmentId: "outro-agendamento" }),
    ]);
    await expect(
      assertReferenceImagesAttachable({
        barbershopId: SHOP_A,
        imageIds: ["img-1"],
        uploadSessionId: SESSION_A,
        tx,
      })
    ).rejects.toThrowError(/já foi usada/i);
  });

  it("recusa imagem expirada (órfã vencida)", async () => {
    const tx = makeTx([row({ expiresAt: new Date(Date.now() - 1000) })]);
    await expect(
      assertReferenceImagesAttachable({
        barbershopId: SHOP_A,
        imageIds: ["img-1"],
        uploadSessionId: SESSION_A,
        tx,
      })
    ).rejects.toThrowError(/expirou/i);
  });

  it("recusa mais de 5 imagens", async () => {
    const tx = makeTx([]);
    try {
      await assertReferenceImagesAttachable({
        barbershopId: SHOP_A,
        imageIds: ["1", "2", "3", "4", "5", "6"],
        uploadSessionId: SESSION_A,
        tx,
      });
      throw new Error("deveria ter lançado");
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe("REFERENCE_IMAGE_LIMIT_EXCEEDED");
    }
  });

  it("não faz nada quando não há imagens", async () => {
    const tx = makeTx([]);
    await expect(
      assertReferenceImagesAttachable({
        barbershopId: SHOP_A,
        imageIds: [],
        tx,
      })
    ).resolves.toBeUndefined();
    expect(tx.appointmentReferenceImage.findMany).not.toHaveBeenCalled();
  });
});

describe("attachReferenceImagesInTx", () => {
  it("vincula apenas as imagens PENDING do mesmo salão", async () => {
    const tx = makeTx([]);
    const count = await attachReferenceImagesInTx(tx, {
      barbershopId: SHOP_A,
      appointmentId: "appt-1",
      imageIds: ["img-1", "img-2"],
    });

    expect(count).toBe(0); // o mock devolve o número de rows, não do update
    const call = tx.appointmentReferenceImage.updateMany.mock.calls[0][0];
    expect(call.where).toMatchObject({
      id: { in: ["img-1", "img-2"] },
      barbershopId: SHOP_A,
      status: "PENDING",
      appointmentId: null,
    });
    expect(call.data).toMatchObject({
      appointmentId: "appt-1",
      status: "ATTACHED",
      expiresAt: null,
    });
  });

  it("não chama o banco quando não há imagens", async () => {
    const tx = makeTx([]);
    const count = await attachReferenceImagesInTx(tx, {
      barbershopId: SHOP_A,
      appointmentId: "appt-1",
      imageIds: [],
    });
    expect(count).toBe(0);
    expect(tx.appointmentReferenceImage.updateMany).not.toHaveBeenCalled();
  });
});
