/// <reference types="vitest/globals" />
import { hash } from "bcryptjs";
import { ClientPortalRepositoryInstance } from "./clientPortalUseCases";

vi.mock("@/libs/prismaClient", () => ({ prisma: {} }));

describe("verifyOtp", () => {
  it("não passa de 5 tentativas com pedidos simultâneos", async () => {
    const codeHash = await hash("123456", 4);
    let attempts = 0;
    const repo = {
      findLatestPendingOtp: async () => ({ id: "c1", attempts: 0, codeHash, identityId: "i1" }),
      claimOtpAttempt: async (_id: string, max: number) => {
        if (attempts >= max) return false;
        attempts += 1;
        return true;
      },
      markOtpFailed: async () => ({}),
    };
    const useCases = new ClientPortalRepositoryInstance(repo as any);

    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => useCases.verifyOtp("11999999999", "000000"))
    );

    const codes = results.map((r) => (r as PromiseRejectedResult).reason.statusCode);
    expect(codes.filter((c) => c === 400)).toHaveLength(5);
    expect(codes.filter((c) => c === 429)).toHaveLength(7);
  });
});
