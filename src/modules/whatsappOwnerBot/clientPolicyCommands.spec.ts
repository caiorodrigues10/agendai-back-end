import { describe, expect, it, vi } from "vitest";
import { OWNER_BOT_COMMANDS } from "./commands/registry";
import { matchOwnerBotCommand } from "./commands/matcher";
import { clientPolicyCommands } from "./commands/clientPolicyCommands";
import { startManage } from "../whatsappAi/whatsappAiManage";
import { buildManageLinkBlock } from "../appointments/services/manageLinkBlock";

const command = clientPolicyCommands[0];

function context(raw: string, confirmed: boolean, role = "OWNER") {
  const actions = {
    clientChangePolicy: vi.fn().mockResolvedValue({ cancel: true, reschedule: true }),
    setClientChangePolicy: vi.fn().mockResolvedValue(undefined),
  };
  const ctx = { actor: { role, barbershopId: "shop", userId: "u" }, confirmed, actions };
  return { actions, run: () => command.run(ctx as never, { raw }) };
}

describe("regra de cancelar e remarcar pelo WhatsApp", () => {
  it.each([
    "desativar cancelamento",
    "desativar remarcação",
    "desativar cancelamento e remarcação",
    "desligar cancelamento",
    "bloquear cliente de desmarcar",
    "não deixar o cliente cancelar",
    "o cliente não pode mais remarcar",
    "ativar cancelamento",
    "liberar remarcação",
    "regras de cancelamento",
    "desativar os dois",
    "ativar os dois",
    "bloquear ambos",
  ])("reconhece %s", (phrase) => {
    expect(matchOwnerBotCommand(phrase, OWNER_BOT_COMMANDS, "BARBERSHOP").best?.command.id).toBe(
      "op.client.changes"
    );
  });

  it.each([
    "cancelar horário",
    "cancelar o João das 15h",
    "remarcar a Maria para amanhã",
    "desmarcar",
    "desativar alertas de cancelamento",
    "como desativar o cancelamento",
  ])("não captura %s", (phrase) => {
    expect(
      matchOwnerBotCommand(phrase, OWNER_BOT_COMMANDS, "BARBERSHOP").best?.command.id
    ).not.toBe("op.client.changes");
  });

  it.each([
    ["desativar cancelamento", { cancel: false }],
    ["desativar remarcação", { reschedule: false }],
    ["desativar cancelamento e remarcação", { cancel: false, reschedule: false }],
    ["ativar cancelamento", { cancel: true }],
    ["desativar os dois", { cancel: false, reschedule: false }],
    ["ativar os dois", { cancel: true, reschedule: true }],
  ])("grava só depois de confirmar: %s", async (phrase, patch) => {
    const asked = context(phrase, false);
    expect((await asked.run()).confirmation).toBeDefined();
    expect(asked.actions.setClientChangePolicy).not.toHaveBeenCalled();
    const done = context(phrase, true);
    await done.run();
    expect(done.actions.setClientChangePolicy).toHaveBeenCalledWith("shop", patch);
  });

  it("funcionário não muda a regra", async () => {
    const attempt = context("desativar cancelamento", true, "EMPLOYEE");
    await attempt.run();
    expect(attempt.actions.setClientChangePolicy).not.toHaveBeenCalled();
  });

  it("robô do salão recusa sem pedir o sim", async () => {
    const gateway = {
      changePolicy: async () => ({ cancel: false, reschedule: true }),
      listAppointments: async () => [{ id: "1" }],
    };
    const reply = await startManage(
      { id: "s", name: "Salão", timezone: "America/Sao_Paulo" },
      "cancel",
      "5511999999999",
      gateway as never
    );
    expect(reply?.booking).toBeNull();
    expect(reply?.reply).toContain("não está disponível");
  });

  it("some com o convite quando tudo está bloqueado", () => {
    expect(buildManageLinkBlock({ id: "a" }, { cancel: false, reschedule: false })).toBe("");
  });
});
