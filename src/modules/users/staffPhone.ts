import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import { requestContext } from "@/shared/infra/http/requestContext";
import { parseExtraPhone } from "@/modules/whatsappOwnerBot/extraNumbers";

/** Normaliza o WhatsApp do funcionário e impede repetir um número já usado. */
export async function resolveStaffPhone(raw: string, userId?: string): Promise<string> {
  const phone = parseExtraPhone(raw);
  if (!phone) throw new AppError("Informe o WhatsApp com DDD", 400);
  // Sem salão no contexto: o conflito pode estar em outro estabelecimento.
  const taken = await requestContext.run({}, async () =>
    prisma.user.findFirst({
      where: { phone, deletedAt: null, ...(userId ? { id: { not: userId } } : {}) },
      select: { id: true },
    })
  );
  if (taken) throw new AppError("Esse WhatsApp já está cadastrado para outra pessoa", 409);
  return phone;
}
