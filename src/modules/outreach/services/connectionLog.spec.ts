import { describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ outreachSetting: { findUnique: vi.fn(), upsert: vi.fn() } }));
vi.mock("@/libs/prismaClient", () => ({ prisma: db }));

import { recordConnection } from "./connectionLog";
import { maskPhone, safeText, webhookReason } from "./outreachLog";

describe("histórico de conexão", () => {
  it("grava só quando muda e ignora número que nunca conectou", async () => {
    db.outreachSetting.findUnique.mockResolvedValue(null);
    await recordConnection(undefined, "close");
    expect(db.outreachSetting.upsert).not.toHaveBeenCalled();
    db.outreachSetting.findUnique.mockResolvedValue({ data: { events: [{ state: "open", at: "x", reason: null }] } });
    await recordConnection(undefined, "open");
    expect(db.outreachSetting.upsert).not.toHaveBeenCalled();
    await recordConnection(undefined, "close", "código 500");
    expect(db.outreachSetting.upsert).toHaveBeenCalledTimes(1);
  });
});

describe("log sem telefone", () => {
  it("mascara o número e lê o motivo quando a Evolution manda", () => {
    expect(maskPhone("5511912345678")).toBe("•••5678");
    expect(safeText("falha em 5511912345678")).toBe("falha em •••5678");
    expect(webhookReason({ messageStubParameters: ["463"] })).toBe("463");
    expect(webhookReason({})).toBeUndefined();
  });
});
