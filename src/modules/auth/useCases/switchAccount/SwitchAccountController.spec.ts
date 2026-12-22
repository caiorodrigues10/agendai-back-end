import Fastify from "fastify";
import cookie from "@fastify/cookie";
import { sign, verify } from "jsonwebtoken";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import auth from "@/config/auth";
import { issueAuthSession } from "../../services/issueAuthSession";
import { LogoutUseCase } from "../logout/LogoutUseCase";
import { SwitchAccountController } from "./SwitchAccountController";

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  refreshToken: { findFirst: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
  userSession: { create: vi.fn() },
}));
const checkAccess = vi.hoisted(() => vi.fn());
vi.mock("@/libs/prismaClient", () => ({ prisma: db }));
vi.mock("@/shared/services/accessLogService", () => ({ logAccess: vi.fn() }));
vi.mock("@/modules/subscriptions/utils/checkBarbershopAccess", () => ({
  checkBarbershopAccess: checkAccess,
}));

const user = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "Equipe",
  email: "equipe@example.com",
  role: "EMPLOYEE",
  barbershopId: "shop",
  cpf: null,
  active: true,
  deletedAt: null,
  emailVerified: true,
  permissions: ["agenda"],
};
const savedName = `saved_refresh_${user.id}`;
const device = sign({ sub: user.id, purpose: "remembered_device" }, auth.refreshSecret);

describe("Acessos recentes", () => {
  function buildApp() {
    const server = Fastify();
    server.register(cookie);
    server.post("/api/auth/login", async (_, reply) => issueAuthSession(user, reply));
    server.post("/api/auth/switch-account", new SwitchAccountController().handle);
    return server;
  }
  let app: ReturnType<typeof buildApp>;
  beforeEach(() => {
    vi.resetAllMocks();
    app = buildApp();
    db.user.findUnique.mockResolvedValue(user);
    db.refreshToken.deleteMany.mockResolvedValue({ count: 1 });
    db.refreshToken.create.mockImplementation(({ data }) => ({ ...data, id: data.purpose }));
    db.refreshToken.findFirst.mockResolvedValue({
      id: "remembered_device",
      token: device,
      userId: user.id,
      purpose: "remembered_device",
      expiresAt: new Date(Date.now() + 60_000),
    });
  });
  afterEach(async () => {
    await app.close();
  });

  function openSaved(token?: string) {
    return app.inject({
      method: "POST",
      url: "/api/auth/switch-account",
      payload: { userId: user.id },
      cookies: token ? { [savedName]: token } : {},
    });
  }

  it("reabre a conta após sair, com sessão nova, mesmo dispositivo e permissões atuais", async () => {
    const first = await app.inject({ method: "POST", url: "/api/auth/login" });
    const saved = first.cookies.find((c) => c.name === savedName)!;
    const current = first.cookies.find((c) => c.name === "refresh_token")!;
    expect(saved).toMatchObject({ httpOnly: true, path: "/api/auth" });
    await new LogoutUseCase().execute(user.id, current.value);
    expect(db.refreshToken.deleteMany).toHaveBeenCalledWith({
      where: { token: current.value, userId: user.id, purpose: "session" },
    });
    const row = db.refreshToken.create.mock.calls[1][0].data;
    db.refreshToken.findFirst.mockResolvedValueOnce({ ...row, id: "device-id" });
    const next = await openSaved(saved.value);
    expect(next.statusCode).toBe(200);
    expect(next.json().user).toMatchObject({
      id: user.id,
      emailVerified: true,
      role: "employee",
      permissions: ["agenda"],
    });
    expect(next.json()).not.toHaveProperty("refreshToken");
    expect(checkAccess).toHaveBeenCalledWith("shop", undefined);
    expect(next.cookies).toHaveLength(1);
    expect(next.cookies[0]).toMatchObject({
      name: "refresh_token",
      httpOnly: true,
      path: "/api/auth",
    });
    expect(next.cookies[0].value).not.toBe(current.value);
    const session = db.userSession.create.mock.calls[1][0].data;
    expect(session.rememberedTokenId).toBe("device-id");
    expect(verify(next.cookies[0].value, auth.refreshSecret)).toMatchObject({
      purpose: "session",
      sid: session.id,
      sub: user.id,
    });
    expect(db.refreshToken.create).toHaveBeenCalledTimes(3);
  });

  it.each([
    undefined,
    "invalid",
    sign({ sub: user.id, purpose: "session" }, auth.refreshSecret),
    sign({ sub: "another", purpose: "remembered_device" }, auth.refreshSecret),
    sign({ sub: user.id, purpose: "remembered_device" }, auth.refreshSecret, { expiresIn: -1 }),
  ])("pede login se a credencial está ausente ou inválida (caso %#)", async (token) => {
    const res = await openSaved(token);
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe("SAVED_LOGIN_REQUIRED");
    expect(db.refreshToken.findFirst).not.toHaveBeenCalled();
    expect(db.userSession.create).not.toHaveBeenCalled();
    if (token) expect(res.cookies[0]).toMatchObject({ name: savedName, maxAge: 0 });
    else expect(res.cookies).toHaveLength(0);
  });

  it("não substitui o dispositivo removido por outro recém-conectado", async () => {
    db.refreshToken.findFirst.mockResolvedValueOnce(null);
    expect((await openSaved(device)).statusCode).toBe(401);
    expect(db.refreshToken.findFirst).toHaveBeenCalledTimes(1);
    expect(db.userSession.create).not.toHaveBeenCalled();
  });

  it.each([null, { ...user, active: false }, { ...user, deletedAt: new Date() }])(
    "não reabre conta ausente, inativa ou removida (caso %#)",
    async (account) => {
      db.user.findUnique.mockResolvedValueOnce(account);
      expect((await openSaved(device)).statusCode).toBe(401);
      expect(db.userSession.create).not.toHaveBeenCalled();
    }
  );

  it("preserva o acesso salvo em falhas temporárias do banco", async () => {
    db.user.findUnique.mockRejectedValueOnce(new Error("unavailable"));
    const res = await openSaved(device);
    expect(res.statusCode).toBe(500);
    expect(res.cookies).toHaveLength(0);
  });
});
