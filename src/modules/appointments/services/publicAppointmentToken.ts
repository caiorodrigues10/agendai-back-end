import { createHmac, timingSafeEqual } from "node:crypto";
import { sign, verify, type Secret, type SignOptions } from "jsonwebtoken";
import auth from "@/config/auth";
import { AppError } from "@/shared/errors/AppError";

type PublicPurpose = "manage" | "session";

interface PublicAppointmentPayload {
  sub: string;
  barbershopId: string;
  version: number;
  purpose: PublicPurpose;
}

export function createPublicAppointmentToken(
  appointmentId: string,
  barbershopId: string,
  version: number,
  purpose: PublicPurpose = "manage",
  expiresIn: SignOptions["expiresIn"] = purpose === "manage" ? "14d" : "15m",
): string {
  return sign(
    { sub: appointmentId, barbershopId, version, purpose },
    auth.secret as Secret,
    { expiresIn, audience: "public-appointment" },
  );
}

export function readPublicAppointmentToken(token: string, purpose: PublicPurpose): PublicAppointmentPayload {
  try {
    const payload = verify(token, auth.secret as Secret, {
      audience: "public-appointment",
    }) as Partial<PublicAppointmentPayload>;
    if (
      typeof payload.sub !== "string" ||
      typeof payload.barbershopId !== "string" ||
      typeof payload.version !== "number" ||
      payload.purpose !== purpose
    ) throw new Error("invalid payload");
    return payload as PublicAppointmentPayload;
  } catch {
    throw new AppError("Link de agendamento inválido ou expirado", 401, undefined, "INVALID_APPOINTMENT_TOKEN");
  }
}

/*
 * Código curto dos links enviados por WhatsApp: id do agendamento (16 bytes) +
 * assinatura (12 bytes), em base64url. A assinatura inclui a versão de acesso,
 * então remarcar invalida o link antigo.
 */
const signShort = (appointmentId: string, version: number) =>
  createHmac("sha256", auth.secret as string)
    .update(`public-appointment:short:${appointmentId}:${version}`)
    .digest()
    .subarray(0, 12);

export function createShortManageCode(appointmentId: string, version: number): string {
  const id = Buffer.from(appointmentId.replace(/-/g, ""), "hex");
  return Buffer.concat([id, signShort(appointmentId, version)]).toString("base64url");
}

/** null quando o texto não tem o formato de um código curto. */
export function readShortManageCode(code: string) {
  if (!/^[A-Za-z0-9_-]{38}$/.test(code)) return null;
  const bytes = Buffer.from(code, "base64url");
  const appointmentId = bytes
    .subarray(0, 16)
    .toString("hex")
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  const signature = bytes.subarray(16);
  return {
    appointmentId,
    matches: (version: number) => timingSafeEqual(signature, signShort(appointmentId, version)),
  };
}
