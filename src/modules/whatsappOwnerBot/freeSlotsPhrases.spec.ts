import { describe, expect, it } from "vitest";
import { OWNER_BOT_COMMANDS, matchOwnerBotCommand } from "./commands/registry";
import { OWNER_BOT_MESSAGES } from "./messages";

describe("horários livres", () => {
  it.each([
    "horários livres",
    "horários livres hoje",
    "horários livres amanhã",
    "horários livres sexta",
    "horários livres dia 28",
    "vagas",
    "tem vaga hoje?",
  ])("%s cai no comando de vagas", (text) => {
    expect(matchOwnerBotCommand(text, OWNER_BOT_COMMANDS).best?.command.id).toBe("agenda.free");
  });

  it("agenda de hoje continua sendo a agenda", () => {
    expect(matchOwnerBotCommand("agenda de hoje", OWNER_BOT_COMMANDS).best?.command.id).toBe("agenda.today");
  });

  it("as boas-vindas ensinam o comando", () => {
    expect(OWNER_BOT_MESSAGES.welcome("Loja", "Ana")).toContain("*horários livres*");
  });
});
