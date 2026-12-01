import { AppError } from "@/shared/errors/AppError";
import { prisma } from "@/libs/prismaClient";
import { REFERENCE_IMAGES_LIMITS } from "@/shared/segments/referenceImagesPolicy";
import type { IReferenceImageRecord } from "../dtos/IReferenceImageDTO";
import { normalizeReferenceUploadPhone } from "./referenceImageTokens";

/** Cliente mínimo do Prisma (global ou transacional). */
type DbLike = {
  appointmentReferenceImage: {
    findMany(args: any): Promise<any[]>;
    updateMany(args: any): Promise<{ count: number }>;
  };
};

export interface IAttachReferenceImagesInput {
  barbershopId: string;
  /** IDs das imagens PENDING informadas pelo cliente (≤ 5). */
  imageIds: string[];
  /** Sessão de upload declarada no agendamento (prova de posse). */
  uploadSessionId?: string | null;
  /** Telefone do agendamento (prova alternativa de posse). */
  phone?: string | null;
  /** Transação em curso (o create do agendamento). */
  tx?: DbLike;
}

/**
 * Valida que as imagens informadas podem ser anexadas a um agendamento.
 *
 * Regras (todas obrigatórias):
 *  1. no máximo `REFERENCE_IMAGES_LIMITS.maxImages` imagens;
 *  2. todas as IDs existem **no mesmo salão** (IDOR bloqueado aqui e pela RLS);
 *  3. todas estão `PENDING` (nada de re-anexar ou sequestrar imagem já
 *     vinculada a outro agendamento);
 *  4. nenhuma expirou (órfã vencida não é anexável);
 *  5. a posse é provada: a imagem pertence à **mesma sessão de upload** ou ao
 *     **mesmo telefone** do agendamento.
 *
 * Lança `AppError` (400) com mensagem clara quando algo não bate.
 */
export async function assertReferenceImagesAttachable(
  input: IAttachReferenceImagesInput
): Promise<void> {
  const ids = [...new Set(input.imageIds)];
  if (!ids.length) return;

  if (ids.length > REFERENCE_IMAGES_LIMITS.maxImages) {
    throw new AppError(
      `No máximo ${REFERENCE_IMAGES_LIMITS.maxImages} imagens de referência por agendamento.`,
      400,
      undefined,
      "REFERENCE_IMAGE_LIMIT_EXCEEDED"
    );
  }

  const db: DbLike = (input.tx ?? prisma) as unknown as DbLike;
  const rows = (await db.appointmentReferenceImage.findMany({
    where: { id: { in: ids }, barbershopId: input.barbershopId },
    select: {
      id: true,
      status: true,
      appointmentId: true,
      uploadSessionId: true,
      uploadPhone: true,
      expiresAt: true,
    },
  })) as Array<{
    id: string;
    status: string;
    appointmentId: string | null;
    uploadSessionId: string | null;
    uploadPhone: string | null;
    expiresAt: Date | null;
  }>;

  if (rows.length !== ids.length) {
    throw new AppError(
      "Uma ou mais imagens de referência não foram encontradas.",
      400,
      undefined,
      "REFERENCE_IMAGE_NOT_FOUND"
    );
  }

  const sessionId = input.uploadSessionId ?? null;
  const phone = normalizeReferenceUploadPhone(input.phone);
  const now = new Date();

  for (const row of rows) {
    if (row.status !== "PENDING" || row.appointmentId) {
      throw new AppError(
        "Uma das imagens de referência já foi usada em outro agendamento.",
        400,
        undefined,
        "REFERENCE_IMAGE_ALREADY_ATTACHED"
      );
    }
    if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) {
      throw new AppError(
        "Uma das imagens de referência expirou. Envie a imagem novamente.",
        400,
        undefined,
        "REFERENCE_IMAGE_EXPIRED"
      );
    }

    const sessionMatch = Boolean(
      sessionId && row.uploadSessionId && row.uploadSessionId === sessionId
    );
    const phoneMatch = Boolean(
      phone && row.uploadPhone && row.uploadPhone === phone
    );
    if (!sessionMatch && !phoneMatch) {
      throw new AppError(
        "Uma das imagens de referência não pertence a este agendamento.",
        400,
        undefined,
        "REFERENCE_IMAGE_NOT_OWNED"
      );
    }
  }
}

/**
 * Anexa (vincula) as imagens ao agendamento — dentro da MESMA transação do
 * create, para que agendamento e vínculo nunca fiquem inconsistentes.
 */
export async function attachReferenceImagesInTx(
  tx: DbLike,
  input: {
    barbershopId: string;
    appointmentId: string;
    imageIds: string[];
  }
): Promise<number> {
  const ids = [...new Set(input.imageIds)];
  if (!ids.length) return 0;
  const result = await tx.appointmentReferenceImage.updateMany({
    where: {
      id: { in: ids },
      barbershopId: input.barbershopId,
      status: "PENDING",
      appointmentId: null,
    },
    data: {
      appointmentId: input.appointmentId,
      status: "ATTACHED",
      // Vinculada: a expiração de órfã deixa de valer; a retenção passa a
      // contar a partir da conclusão do atendimento.
      expiresAt: null,
    },
  });
  return result.count;
}

/** Reexporta o tipo da linha para os testes. */
export type { IReferenceImageRecord };
