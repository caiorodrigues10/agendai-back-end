import { createHash } from "node:crypto";
import { AppError } from "@/shared/errors/AppError";
import { getApiRedisConnection } from "@/shared/infra/queue/redisConnection";

/** Cota de envio de código, independente do IP de quem pede. */
export const OTP_SEND_LIMITS = {
  phone: [
    { max: 3, windowSeconds: 10 * 60 },
    { max: 10, windowSeconds: 24 * 60 * 60 },
  ],
  salon: [
    { max: 30, windowSeconds: 60 * 60 },
    { max: 150, windowSeconds: 24 * 60 * 60 },
  ],
};

// INCR + EXPIRE na mesma operação: a chave nunca fica sem validade.
const HIT_SCRIPT = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return n
`;

export type OtpCounter = (key: string, windowSeconds: number) => Promise<number>;

const redisCounter: OtpCounter = async (key, windowSeconds) =>
  Number(await getApiRedisConnection().eval(HIT_SCRIPT, 1, key, windowSeconds));

/** Com ou sem o 55 é o mesmo aparelho e precisa cair na mesma cota. */
function phoneKey(phone: string): string {
  let digits = phone.replace(/\D/g, "").replace(/^0+/, "");
  if (digits.length >= 12 && digits.startsWith("55")) digits = digits.slice(2);
  return createHash("sha256").update(digits).digest("hex");
}

export async function assertOtpSendAllowed(
  phone: string,
  salonId: string | undefined,
  count: OtpCounter = redisCounter
): Promise<void> {
  // O telefone é checado primeiro: um número bloqueado não gasta a cota do salão.
  const buckets = [
    { id: `phone:${phoneKey(phone)}`, limits: OTP_SEND_LIMITS.phone },
    { id: `salon:${salonId?.toLowerCase() ?? "platform"}`, limits: OTP_SEND_LIMITS.salon },
  ];

  for (const { id, limits } of buckets) {
    for (const { max, windowSeconds } of limits) {
      let hits: number;
      try {
        hits = await count(`otp-send:${id}:${windowSeconds}`, windowSeconds);
      } catch {
        // Sem contador não há como limitar: não envia.
        throw new AppError("Envio de código indisponível. Tente novamente em instantes.", 503);
      }
      if (hits > max) {
        throw new AppError("Muitos códigos solicitados. Tente novamente mais tarde.", 429);
      }
    }
  }
}
