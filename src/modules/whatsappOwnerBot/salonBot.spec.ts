import { beforeEach, describe, expect, it, vi } from "vitest";

const findFirst = vi.hoisted(() => vi.fn());
vi.mock("@/libs/prismaClient", () => ({ prisma: { salonBot: { findFirst } } }));

import { asSelfChat, BOT_MARK, findSalonScope, isStaffOnlyPhone, salonScope, shopAllowsPhone } from "./salonBot";

const self = (text: string, to = "5511911112222") => ({
  sender: "5511911112222@s.whatsapp.net",
  data: { key: { fromMe: true, remoteJid: `${to}@s.whatsapp.net`, id: "1" }, message: { conversation: text } },
});

describe("bot no número do salão", () => {
  beforeEach(() => {
    findFirst.mockReset();
    findFirst.mockResolvedValue({ barbershopId: "b1", ownerPhone: "5511911112222", guestPhone: "5511933334444" });
  });

  it("reconhece dono e segundo número, e ignora os demais", async () => {
    expect((await findSalonScope("shop-b1", "5511911112222"))?.role).toBe("owner");
    expect((await findSalonScope("shop-b1", "5511933334444"))?.role).toBe("guest");
    expect(await findSalonScope("shop-b1", "5511955556666")).toBeNull();
    expect(await findSalonScope("plataforma", "5511911112222")).toBeNull();
  });

  it("aceita o número sem o nono dígito", async () => {
    expect((await findSalonScope("shop-b1", "551111112222"))?.role).toBe("owner");
  });

  it("limita o segundo número à agenda", () => {
    salonScope.run({ barbershopId: "b1", instanceName: "shop-b1", role: "guest" }, () => {
      expect(shopAllowsPhone({}, "x")).toBe(true);
      expect(isStaffOnlyPhone({}, "x")).toBe(true);
    });
  });

  it("libera só a conversa consigo mesmo", () => {
    expect((asSelfChat(self("menu")) as any).data.key.fromMe).toBe(false);
    const other = self("menu", "5511955556666");
    expect(asSelfChat(other)).toBe(other);
  });

  it("não responde à própria resposta", () => {
    const echo = self(`${BOT_MARK}Olá!`);
    expect(asSelfChat(echo)).toBe(echo);
  });
});

describe("bot sem número do dono", () => {
  it("atende o segundo número só como convidado e ignora os demais", async () => {
    findFirst.mockResolvedValue({ barbershopId: "b1", ownerPhone: "", guestPhone: "5511933334444" });
    expect((await findSalonScope("shop-b1", "5511933334444"))?.role).toBe("guest");
    expect(await findSalonScope("shop-b1", "5511911112222")).toBeNull();
  });
});
