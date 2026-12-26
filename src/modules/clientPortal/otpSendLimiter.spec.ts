/// <reference types="vitest/globals" />
import { assertOtpSendAllowed, type OtpCounter } from "./otpSendLimiter";

function memoryCounter(): OtpCounter {
  const hits = new Map<string, number>();
  return async (key) => {
    hits.set(key, (hits.get(key) ?? 0) + 1);
    return hits.get(key)!;
  };
}

describe("assertOtpSendAllowed", () => {
  it("limita por telefone, com ou sem o 55", async () => {
    const count = memoryCounter();
    await assertOtpSendAllowed("11999999999", "s1", count);
    await assertOtpSendAllowed("+55 11 99999-9999", "s2", count);
    await assertOtpSendAllowed("11999999999", "s3", count);

    await expect(assertOtpSendAllowed("5511999999999", "s4", count)).rejects.toMatchObject({
      statusCode: 429,
    });
  });

  it("limita por salão mesmo trocando de telefone", async () => {
    const count = memoryCounter();
    for (let i = 0; i < 30; i++) {
      await assertOtpSendAllowed(`119000000${String(i).padStart(2, "0")}`, "s1", count);
    }

    await expect(assertOtpSendAllowed("11911111111", "s1", count)).rejects.toMatchObject({
      statusCode: 429,
    });
  });

  it("não envia se o contador falhar", async () => {
    const offline: OtpCounter = async () => Promise.reject(new Error("offline"));
    await expect(assertOtpSendAllowed("11999999999", "s1", offline)).rejects.toMatchObject({
      statusCode: 503,
    });
  });
});
