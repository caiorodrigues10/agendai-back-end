import type { FastifyReply, FastifyRequest } from "fastify";
import { sign } from "jsonwebtoken";
import { describe, it, expect, vi, beforeEach } from "vitest";
import auth from "@/config/auth";
import { LogoutController } from "./LogoutController";

const refreshToken = vi.hoisted(() => ({ findFirst: vi.fn(), deleteMany: vi.fn() }));
vi.mock("@/libs/prismaClient", () => ({ prisma: { refreshToken } }));

describe("LogoutController.forgetAccount", () => {
  const controller = new LogoutController();
  const saved = sign({ sub: "user-1", purpose: "remembered_device" }, auth.refreshSecret, {
    expiresIn: "5m",
  });

  beforeEach(() => vi.resetAllMocks());

  async function forget(cookie?: string) {
    const reply = { status: vi.fn().mockReturnThis(), send: vi.fn(), setCookie: vi.fn() };
    await controller.forgetAccount(
      {
        body: { userId: "user-1" },
        cookies: { "saved_refresh_user-1": cookie },
      } as unknown as FastifyRequest,
      reply as unknown as FastifyReply
    );
    return reply;
  }

  it("remove só o acesso salvo apresentado e limpa seu cookie", async () => {
    refreshToken.findFirst.mockResolvedValue({
      userId: "user-1",
      purpose: "remembered_device",
      token: saved,
      expiresAt: new Date(Date.now() + 60000),
    });
    refreshToken.deleteMany.mockResolvedValue({ count: 1 });
    const reply = await forget(saved);

    expect(reply.status).toHaveBeenCalledWith(200);
    expect(refreshToken.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", token: saved, purpose: "remembered_device" },
    });
    expect(reply.setCookie).toHaveBeenCalledTimes(1);
    expect(reply.setCookie).toHaveBeenCalledWith(
      "saved_refresh_user-1",
      "",
      expect.objectContaining({ maxAge: 0, path: "/api/auth" })
    );
  });

  it("recusa o cookie revogado mesmo se outro dispositivo acabou de entrar", async () => {
    refreshToken.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({
      userId: "user-1",
      purpose: "remembered_device",
      token: "another-device",
      expiresAt: new Date(Date.now() + 60000),
    });
    const reply = await forget(saved);

    expect(reply.status).toHaveBeenCalledWith(403);
    expect(refreshToken.deleteMany).not.toHaveBeenCalled();
    expect(reply.setCookie).not.toHaveBeenCalled();
  });

  it("exige o cookie da conta antes de acessar o banco", async () => {
    const reply = await forget();
    expect(reply.status).toHaveBeenCalledWith(403);
    expect(refreshToken.findFirst).not.toHaveBeenCalled();
    expect(refreshToken.deleteMany).not.toHaveBeenCalled();
  });
});
