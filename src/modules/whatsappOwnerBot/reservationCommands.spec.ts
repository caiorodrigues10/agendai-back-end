import { describe, expect, it, vi } from "vitest";
import { matchOwnerBotCommand } from "./commands/matcher";
import { ownerBotCommandsForSegment } from "./commands/catalog";
import { OWNER_BOT_COMMANDS } from "./commands/registry";
import { reservationCommands } from "./commands/reservationCommands";

// Nada aqui usa banco: evita conexão real na máquina de quem roda o teste.
vi.mock("@/libs/prismaClient", () => ({ prisma: {} }));

const commands = ownerBotCommandsForSegment(OWNER_BOT_COMMANDS, "BARBERSHOP");
const best = (text: string) => matchOwnerBotCommand(text, commands, "BARBERSHOP").best?.command.id;
const item = (id: string, customerName: string) => ({
  id, customerName, productName: "Pomada", quantity: 2, unitPrice: 30,
  expiresAt: new Date("2030-01-01T12:00:00Z"), updatedAt: new Date("2029-12-30T12:00:00Z"),
});
function ctx(confirmed = false) {
  const actions = {
    listReservations: vi.fn().mockResolvedValue([item("a", "Maria Silva"), item("b", "João")]),
    finalizeReservation: vi.fn(),
  };
  return {
    actions, confirmed, now: new Date("2029-12-31T00:00:00Z"), timezone: "America/Sao_Paulo",
    actor: { barbershopId: "shop" },
  } as never as Parameters<(typeof reservationCommands)[number]["run"]>[0] & { actions: typeof actions };
}
const run = (id: string, context: ReturnType<typeof ctx>, raw: string, extra = {}) =>
  reservationCommands.find((c) => c.id === id)!.run(context, { raw, ...extra });

describe("reservas pelo bot", () => {
  it.each([
    ["reservas", "reservation.list"],
    ["produtos reservados", "reservation.list"],
    ["quem reservou", "reservation.list"],
    ["retiradas", "reservation.picked"],
    ["produtos retirados", "reservation.picked"],
    ["retirou Maria", "reservation.pickup"],
    ["a Maria retirou", "reservation.pickup"],
    ["entreguei a reserva da Maria", "reservation.pickup"],
    ["cancelar reserva Maria", "reservation.cancel"],
    ["cancela a reserva", "reservation.cancel"],
  ])("%s → %s", (text, id) => expect(best(text)).toBe(id));

  it.each(["agenda", "cancelar", "tirar da fila", "estoque", "agendar", "menu"])(
    "não rouba %s",
    (text) => expect(best(text) ?? "").not.toMatch(/^reservation\./)
  );

  it("pede confirmação antes de alterar e fixa a reserva", async () => {
    const context = ctx();
    const entities = { raw: "retirou maria pix" } as { raw: string; reservationId?: string };
    const out = await reservationCommands[2].run(context, entities);
    expect(out.confirmation?.destinatario).toBe("Maria Silva");
    expect(entities.reservationId).toBe("a");
    expect(context.actions.finalizeReservation).not.toHaveBeenCalled();
  });

  it("grava depois de confirmado", async () => {
    const context = ctx(true);
    await run("reservation.cancel", context, "cancelar reserva joao");
    expect(context.actions.finalizeReservation).toHaveBeenCalledWith("shop", "b", "CANCELED", undefined);
  });

  it("pergunta a forma de pagamento antes de registrar a retirada", async () => {
    const context = ctx(true);
    const out = await run("reservation.pickup", context, "retirou maria");
    expect(out.list?.items.map((i) => i.id)).toContain("pix");
    expect(context.actions.finalizeReservation).not.toHaveBeenCalled();
  });

  it("sem nome e com várias reservas, pergunta qual", async () => {
    const out = await run("reservation.pickup", ctx(), "retirou");
    expect(out.list?.items).toHaveLength(2);
    expect(out.confirmation).toBeUndefined();
  });

  it("não altera reserva que já saiu da lista", async () => {
    const context = ctx(true);
    await run("reservation.pickup", context, "1", { reservationId: "x" });
    expect(context.actions.finalizeReservation).not.toHaveBeenCalled();
  });
});

describe("menu", () => {
  const menu = OWNER_BOT_COMMANDS.find((c) => c.id === "help.menu")!;
  const open = async (segment: string, staffOnly = false) =>
    (
      await menu.run(
        { segment, link: { ownerName: "Ana", role: "OWNER", staffOnly } } as never,
        { raw: "menu" }
      )
    ).text;

  it("ensina as reservas para quem tem estoque", async () => {
    expect(await open("BARBERSHOP")).toContain("cancelar reserva Maria");
  });

  it("não ensina para funcionário nem para segmento sem estoque", async () => {
    expect(await open("BARBERSHOP", true)).not.toContain("Produtos reservados");
    expect(await open("LAW_FIRM")).not.toContain("Produtos reservados");
  });
});
