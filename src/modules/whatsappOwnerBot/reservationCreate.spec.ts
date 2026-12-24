import { describe, expect, it, vi } from "vitest";
import { matchOwnerBotCommand } from "./commands/matcher";
import { ownerBotCommandsForSegment } from "./commands/catalog";
import { OWNER_BOT_COMMANDS } from "./commands/registry";
import { parseReservationRequest, reservationCreateCommand } from "./commands/reservationCreateCommand";

vi.mock("@/libs/prismaClient", () => ({ prisma: {} }));

const commands = ownerBotCommandsForSegment(OWNER_BOT_COMMANDS, "BARBERSHOP");
const best = (text: string) => matchOwnerBotCommand(text, commands, "BARBERSHOP").best?.command.id;

function ctx(confirmed = false, clients = [{ id: "c1", name: "Maria Silva", whatsapp: "5511999998888" }]) {
  const actions = {
    listReservableProducts: vi.fn().mockResolvedValue([
      { id: "p1", name: "Pomada", price: 30, available: 5 },
      { id: "p2", name: "Óleo para barba", price: 40, available: null },
    ]),
    listClients: vi.fn().mockResolvedValue(clients),
    createReservation: vi.fn().mockResolvedValue({ id: "r1", expiresAt: new Date("2030-01-03T12:00:00Z") }),
  };
  return { actions, confirmed, timezone: "America/Sao_Paulo", actor: { barbershopId: "shop" } } as never as
    Parameters<typeof reservationCreateCommand.run>[0] & { actions: typeof actions };
}

describe("dono cria reserva pelo bot", () => {
  it.each(["separar 2 pomada para maria", "reservar pomada pra joao", "reserva pomada para maria",
    "separar produto", "nova reserva"])("%s → reservation.create", (text) =>
    expect(best(text)).toBe("reservation.create"));

  it.each(["agendar", "reservar horario para maria", "reservar um corte para joao", "reservas",
    "cancelar reserva maria", "retirou maria"])("não rouba %s", (text) =>
    expect(best(text)).not.toBe("reservation.create"));

  it("lê quantidade, produto, nome e ignora o telefone", () => {
    expect(parseReservationRequest("separar 2 pomada para maria 11 99999-8888"))
      .toEqual({ quantity: 2, product: "pomada", name: "maria" });
  });

  it("usa o cadastro, pede confirmação e só então grava", async () => {
    const entities = { raw: "separar 2 pomada para maria" };
    const context = ctx();
    const asked = await reservationCreateCommand.run(context, entities);
    expect(asked.confirmation?.destinatario).toBe("Maria Silva");
    expect(context.actions.createReservation).not.toHaveBeenCalled();

    const confirmed = ctx(true);
    await reservationCreateCommand.run(confirmed, { ...entities, raw: "sim" });
    expect(confirmed.actions.createReservation).toHaveBeenCalledWith("shop", "p1",
      { customerName: "Maria Silva", whatsapp: "11999998888", quantity: 2 });
  });

  it("pede o WhatsApp de quem não tem cadastro", async () => {
    const out = await reservationCreateCommand.run(ctx(false, []), { raw: "separar pomada para joao" });
    expect(out.flow?.pendingField).toBe("phone");
  });

  it("não confunde o 'para' do nome do produto com o cliente", async () => {
    const out = await reservationCreateCommand.run(ctx(), { raw: "separar oleo para barba" });
    expect(out.flow?.pendingField).toBe("clientName");
  });

  it("recusa acima do estoque", async () => {
    const out = await reservationCreateCommand.run(ctx(), { raw: "separar 8 pomada para maria" });
    expect(out.text).toContain("Estoque insuficiente");
  });
});
