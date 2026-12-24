import { describe, expect, it, vi } from "vitest";
import { buildOutreachMessage, isInterestText } from "./outreachText";
import { followUpMessage, HandleOutreachInboundUseCase } from "../useCases/HandleOutreachInboundUseCase";
import { getOutreachConfig } from "./outreachConfig";

describe("imagens para lead interessado", () => {
  it.each(["sim", "Quero conhecer", "como funciona?", "qual o valor?", "pode mandar"])("interesse: %s", (text) =>
    expect(isInterestText(text)).toBe(true)
  );
  it.each(["oi", "agora não", "quem é?", "obrigado pelo contato, já respondemos"])("sem interesse: %s", (text) =>
    expect(isInterestText(text)).toBe(false)
  );

  it("manda uma única vez", async () => {
    vi.stubEnv("EVOLUTION_OUTREACH_INSTANCE_NAME", "divulgacao");
    let claimed = false;
    const sendMessage = vi.fn(async () => ({ ok: true as const, providerId: null }));
    const leads = { findByAnyPhone: async () => ({ id: "l1", phone: "5511999999999", status: "SENT" }), markReplied: vi.fn() };
    const provider = {
      sendMessage,
      isOutboundPaused: async () => false,
      claimFollowUp: async () => !claimed && (claimed = true),
    };
    const useCase = new HandleOutreachInboundUseCase(leads as any, provider as any);
    const message = { instanceName: getOutreachConfig().instanceName!, phone: "5511999999999", text: "quero", messageId: "1" };
    await useCase.execute(message as any);
    await useCase.execute(message as any);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ followUp: true }));
    vi.unstubAllEnvs();
  });
});

describe("link do site", () => {
  it("só leva o link do site, mesmo que o modelo tenha outro", () => {
    expect(buildOutreachMessage("Veja {{link}} https://i.ibb.co/x.png", {}, "SAIR")).toBe(
      "Veja https://agendaja.dev.br/ https://agendaja.dev.br/\n\nSAIR"
    );
    expect(followUpMessage()).toContain("\nhttps://agendaja.dev.br/");
  });
});
