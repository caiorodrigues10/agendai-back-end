/** Grava no histórico o que não é envio direto: teste, resposta de interesse, foto extra e resposta recuperada. */
import { getModuleLogger } from "@/shared/utils/logger";
import { maskPhone, safeText } from "./outreachLog";
import { reportError } from "./errorLog";

const logger = getModuleLogger("outreach:attempt");

export interface Attempt {
  kind: "test" | "followUp" | "photo" | "recovered";
  category: string;
  phone: string;
  providerId?: string | null;
  error?: string | null;
  /** Só para resposta recuperada: o que a pessoa fez. */
  status?: "REPLY" | "OPTOUT";
}

export async function recordAttempt({ kind, category, phone, providerId, error, status }: Attempt): Promise<void> {
  const info = { kind, category, phone: maskPhone(phone), providerId: providerId ?? undefined };
  if (error && !status) logger.warn({ ...info, reason: safeText(error) }, "Envio da divulgação falhou");
  else logger.info(info, status ? "Resposta recuperada registrada" : "Envio da divulgação aceito");
  if (process.env.VITEST) return;
  try {
    const { prisma } = await import("@/libs/prismaClient");
    await prisma.outreachManualSend.create({
      data: {
        kind, category, phone: phone.slice(0, 20),
        providerId: providerId ?? null,
        status: status ?? (error ? "ERROR" : "PENDING"),
        error: error ? safeText(error) : null,
      },
    });
  } catch (err) {
    await reportError("banco", err);
  }
}
