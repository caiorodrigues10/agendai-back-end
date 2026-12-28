import { beforeEach, describe, expect, it, vi } from "vitest";
import * as categoryLimits from "../services/categoryLimit";
import "reflect-metadata";
import { AppError } from "@/shared/errors/AppError";
import type { IOutreachWhatsAppProvider, OutreachSendOutcome } from "@/shared/container/providers/OutreachWhatsAppProvider/IOutreachWhatsAppProvider";
import { MockOutreachCampaignRepository } from "../infra/repositories/mocks/MockOutreachCampaignRepository";
import { MockOutreachLeadRepository } from "../infra/repositories/mocks/MockOutreachLeadRepository";
import { CancelCampaignUseCase } from "./CancelCampaignUseCase";
import { HandleOutreachInboundUseCase } from "./HandleOutreachInboundUseCase";
import { ImportLeadsUseCase } from "./ImportLeadsUseCase";
import { OptOutLeadUseCase } from "./OptOutLeadUseCase";
import { ProcessOutreachTickUseCase } from "./ProcessOutreachTickUseCase";
import { StartCampaignUseCase } from "./StartCampaignUseCase";

vi.mock("@/shared/infra/queue/outreachQueue", () => ({
  enqueueOutreachCampaign: vi.fn(async () => undefined),
  removeOutreachCampaignJob: vi.fn(async () => undefined),
}));

// segunda-feira, 12h em Brasília (dentro da janela padrão)
const MONDAY_NOON = new Date("2026-12-14T15:00:00Z");
// segunda-feira, 20h em Brasília (fora da janela)
const MONDAY_NIGHT = new Date("2026-12-14T23:00:00Z");

function makeProvider(overrides: Partial<IOutreachWhatsAppProvider> = {}): IOutreachWhatsAppProvider & {
  sent: Array<{ phone: string; text: string }>;
} {
  const sent: Array<{ phone: string; text: string }> = [];
  return {
    sent,
    getInstanceStatus: async () => ({
      configured: true,
      instanceName: "divulgacao",
      state: "open",
      webhookUrl: null,
    }),
    provisionInstance: async () => ({
      instanceName: "divulgacao",
      state: "open",
      qrBase64: null,
      pairingCode: null,
      webhookRegistered: true,
    }),
    fetchQr: async () => null,
    logout: async () => undefined,
    checkNumbers: async (phones: string[]) => new Map(phones.map((phone) => [phone, true])),
    sendMessage: async (input): Promise<OutreachSendOutcome> => {
      sent.push({ phone: input.phone, text: input.text });
      return { ok: true, providerId: "msg-1" };
    },
    isOutboundPaused: async () => false,
    acquireSendSlot: async () => 0,
    releaseSendSlot: async () => undefined,
    ...overrides,
  };
}

let leads: MockOutreachLeadRepository;
let campaigns: MockOutreachCampaignRepository;

beforeEach(() => {
  process.env.EVOLUTION_OUTREACH_INSTANCE_NAME = "divulgacao";
  process.env.OUTREACH_RECONTACT_DAYS = "30";
  process.env.OUTREACH_BREAKER_FAILURES = "3";
  leads = new MockOutreachLeadRepository();
  campaigns = new MockOutreachCampaignRepository(leads);
  leads.attach(campaigns);
});

async function runningCampaign(phones: string[]) {
  const created = phones.map((phone) => leads.seed({ phone }));
  const campaign = await campaigns.create({
    name: "Teste",
    message: "Olá {{nome}}! Conheça o Agendai.",
    imageUrl: null,
    createdById: "admin-1",
  });
  await campaigns.addRecipients(campaign.id, created.map((lead) => lead.id));
  await campaigns.start(campaign.id, created.length);
  return { campaign, created };
}

describe("ImportLeadsUseCase", () => {
  it("normaliza, deduplica e ignora números inválidos e descadastrados", async () => {
    leads.seed({ phone: "5511911112222", status: "OPTED_OUT" });
    leads.seed({ phone: "5511933334444" });

    const result = await new ImportLeadsUseCase(leads).execute({
      leads: [
        { phone: "(11) 91111-2222" }, // descadastrado
        { phone: "(11) 93333-4444" }, // já existe
        { phone: "(21) 98888-7777", name: "Ana" },
        { phone: "21988887777" }, // duplicado no lote
        { phone: "123" }, // inválido
      ],
      source: "planilha",
    });

    expect(result).toEqual({
      received: 5,
      imported: 1,
      alreadyExisted: 1,
      optedOutIgnored: 1,
      invalid: 1,
    });
    expect(leads.leads.find((lead) => lead.phone === "5521988887777")?.source).toBe("planilha");
  });
});

describe("OptOutLeadUseCase", () => {
  it("bloqueia o lead e pula os envios pendentes dele", async () => {
    const { campaign, created } = await runningCampaign(["5511911112222"]);
    const lead = await new OptOutLeadUseCase(leads).execute(created[0]!.id);

    expect(lead.status).toBe("OPTED_OUT");
    expect(campaigns.recipients.find((r) => r.campaignId === campaign.id)?.status).toBe("SKIPPED");
  });

  it("404 quando o lead não existe", async () => {
    await expect(new OptOutLeadUseCase(leads).execute("nao-existe")).rejects.toBeInstanceOf(AppError);
  });
});

describe("StartCampaignUseCase", () => {
  it("congela os leads NEW e muda a campanha para RUNNING", async () => {
    leads.seed({ phone: "5511911112222" });
    leads.seed({ phone: "5511933334444", status: "OPTED_OUT" });
    const campaign = await campaigns.create({ name: "C", message: "m".repeat(30), imageUrl: null, createdById: "a" });

    const detail = await new StartCampaignUseCase(campaigns, leads, makeProvider()).execute(campaign.id, {});

    expect(detail.status).toBe("RUNNING");
    expect(detail.recipientCount).toBe(1);
  });

  it("recusa iniciar com a instância desconectada", async () => {
    leads.seed({ phone: "5511911112222" });
    const campaign = await campaigns.create({ name: "C", message: "m".repeat(30), imageUrl: null, createdById: "a" });
    const provider = makeProvider({
      getInstanceStatus: async () => ({ configured: true, instanceName: "divulgacao", state: "close", webhookUrl: null }),
    });

    await expect(new StartCampaignUseCase(campaigns, leads, provider).execute(campaign.id, {})).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it("recusa iniciar sem leads elegíveis", async () => {
    const campaign = await campaigns.create({ name: "C", message: "m".repeat(30), imageUrl: null, createdById: "a" });
    await expect(new StartCampaignUseCase(campaigns, leads, makeProvider()).execute(campaign.id, {})).rejects.toMatchObject({
      statusCode: 409,
    });
  });
});

describe("CancelCampaignUseCase", () => {
  it("cancela e pula os pendentes", async () => {
    const { campaign } = await runningCampaign(["5511911112222"]);
    const detail = await new CancelCampaignUseCase(campaigns).execute(campaign.id);
    expect(detail.status).toBe("CANCELED");
    expect(detail.progress.SKIPPED).toBe(1);
  });
});

describe("ProcessOutreachTickUseCase", () => {
  it("envia uma mensagem sem rodapé e reagenda", async () => {
    const { campaign, created } = await runningCampaign(["5511911112222", "5511933334444"]);
    leads.leads[0]!.name = "maria silva";
    const provider = makeProvider();

    const result = await new ProcessOutreachTickUseCase(campaigns, provider).execute(campaign.id, MONDAY_NOON);

    expect(result.action).toBe("reschedule");
    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0]!.text).toContain("Olá Maria!");
    expect(provider.sent[0]!.text).not.toContain("SAIR");
    expect(created[0]!.status).toBe("SENT");
    expect(campaigns.campaigns[0]!.sentCount).toBe(1);
  });

  it("no modo contínuo, envia para quem foi cadastrado depois do início", async () => {
    const { campaign } = await runningCampaign(["5511911112222"]);
    const provider = makeProvider();
    const useCase = new ProcessOutreachTickUseCase(campaigns, provider, leads);
    await useCase.execute(campaign.id, MONDAY_NOON);
    await leads.createMany([{ phone: "5511933334444", name: null, source: null }]);

    const pulled = await useCase.execute(campaign.id, MONDAY_NOON);
    await useCase.execute(campaign.id, MONDAY_NOON);

    expect(pulled).toMatchObject({ action: "reschedule", reason: "novos contatos" });
    expect(provider.sent).toHaveLength(2);
    expect(campaigns.campaigns[0]!.status).toBe("RUNNING");
  });

  it("não envia fora da janela comercial", async () => {
    const { campaign } = await runningCampaign(["5511911112222"]);
    const provider = makeProvider();
    const result = await new ProcessOutreachTickUseCase(campaigns, provider).execute(campaign.id, MONDAY_NIGHT);

    expect(result).toMatchObject({ action: "reschedule", reason: "fora da janela de envio" });
    expect(provider.sent).toHaveLength(0);
  });

  it("para na cota diária", async () => {
    vi.spyOn(categoryLimits, "getCategoryLimit").mockResolvedValue(1);
    const { campaign } = await runningCampaign(["5511911112222", "5511933334444"]);
    const provider = makeProvider();
    const useCase = new ProcessOutreachTickUseCase(campaigns, provider);

    await useCase.execute(campaign.id, MONDAY_NOON);
    const second = await useCase.execute(campaign.id, MONDAY_NOON);

    expect(provider.sent).toHaveLength(1);
    expect(second).toMatchObject({ action: "reschedule", reason: "limite diário da categoria atingido" });
    vi.restoreAllMocks();
  });

  it("respeita a pausa global de envios", async () => {
    const { campaign } = await runningCampaign(["5511911112222"]);
    const provider = makeProvider({ isOutboundPaused: async () => true });
    const result = await new ProcessOutreachTickUseCase(campaigns, provider).execute(campaign.id, MONDAY_NOON);

    expect(result).toMatchObject({ action: "reschedule", reason: "envios pausados globalmente" });
    expect(provider.sent).toHaveLength(0);
  });

  it("pula descadastrados e quem foi contatado há pouco", async () => {
    const { campaign, created } = await runningCampaign(["5511911112222", "5511933334444", "5511955556666"]);
    created[0]!.status = "OPTED_OUT";
    created[1]!.lastContactedAt = new Date(MONDAY_NOON.getTime() - 24 * 3_600_000);
    const provider = makeProvider();

    await new ProcessOutreachTickUseCase(campaigns, provider).execute(campaign.id, MONDAY_NOON);

    expect(provider.sent.map((item) => item.phone)).toEqual(["5511955556666"]);
  });

  it("marca como inválido o número sem WhatsApp, sem enviar", async () => {
    const { campaign, created } = await runningCampaign(["5511911112222"]);
    const provider = makeProvider({ checkNumbers: async () => new Map([["5511911112222", false]]) });

    await new ProcessOutreachTickUseCase(campaigns, provider).execute(campaign.id, MONDAY_NOON);

    expect(provider.sent).toHaveLength(0);
    expect(created[0]!.status).toBe("INVALID");
  });

  it("falha transitória devolve o destinatário para a fila", async () => {
    const { campaign } = await runningCampaign(["5511911112222"]);
    const provider = makeProvider({
      sendMessage: async () => ({ ok: false, errorCode: "EVOLUTION_UNAVAILABLE", error: "fora do ar" }),
    });

    const result = await new ProcessOutreachTickUseCase(campaigns, provider).execute(campaign.id, MONDAY_NOON);

    expect(result.action).toBe("reschedule");
    expect(campaigns.recipients[0]!.status).toBe("PENDING");
  });

  it("pausa a campanha após falhas seguidas (disjuntor)", async () => {
    const { campaign } = await runningCampaign(["5511911112222", "5511933334444", "5511955556666", "5511977778888"]);
    const provider = makeProvider({
      sendMessage: async () => ({ ok: false, errorCode: "EVOLUTION_HTTP_400", error: "inválido" }),
    });
    const useCase = new ProcessOutreachTickUseCase(campaigns, provider);

    let result = await useCase.execute(campaign.id, new Date(MONDAY_NOON.getTime()));
    result = await useCase.execute(campaign.id, new Date(MONDAY_NOON.getTime() + 1_000));
    result = await useCase.execute(campaign.id, new Date(MONDAY_NOON.getTime() + 2_000));

    expect(result).toMatchObject({ action: "done", reason: "disjuntor acionado" });
    expect(campaigns.campaigns[0]!.status).toBe("PAUSED");
  });

  it("conclui a campanha quando não há mais pendentes", async () => {
    const { campaign } = await runningCampaign([]);
    const result = await new ProcessOutreachTickUseCase(campaigns, makeProvider()).execute(campaign.id, MONDAY_NOON);

    expect(result).toMatchObject({ action: "done" });
    expect(campaigns.campaigns[0]!.status).toBe("COMPLETED");
  });

  it("encerra o relógio quando a campanha não está RUNNING", async () => {
    const { campaign } = await runningCampaign(["5511911112222"]);
    await campaigns.pause(campaign.id, "manual");
    const result = await new ProcessOutreachTickUseCase(campaigns, makeProvider()).execute(campaign.id, MONDAY_NOON);

    expect(result).toMatchObject({ action: "done", reason: "campanha PAUSED" });
  });
});

describe("HandleOutreachInboundUseCase", () => {
  const message = (text: string, phone = "5511911112222", instanceName = "divulgacao") => ({
    instanceName,
    phone,
    text,
  });

  it("SAIR descadastra e cancela pendentes, sem responder", async () => {
    const { campaign, created } = await runningCampaign(["5511911112222"]);
    const provider = makeProvider();

    const result = await new HandleOutreachInboundUseCase(leads, provider).execute(message("SAIR"));

    expect(result).toEqual({ action: "opted_out" });
    expect(created[0]!.status).toBe("OPTED_OUT");
    expect(campaigns.recipients.find((r) => r.campaignId === campaign.id)?.status).toBe("SKIPPED");
    expect(provider.sent).toHaveLength(0);
  });

  it("acha o lead mesmo com o número sem o nono dígito", async () => {
    leads.seed({ phone: "5511991112222" });
    const result = await new HandleOutreachInboundUseCase(leads, makeProvider()).execute(
      message("parar", "551191112222")
    );
    expect(result).toEqual({ action: "opted_out" });
  });

  it("quem pede para sair e não está na base entra já bloqueado", async () => {
    const result = await new HandleOutreachInboundUseCase(leads, makeProvider()).execute(
      message("não quero", "5521988887777")
    );
    expect(result).toEqual({ action: "opted_out_unknown" });
    expect(leads.leads[0]).toMatchObject({ phone: "5521988887777", status: "OPTED_OUT" });
  });

  it("resposta de interesse marca REPLIED sem responder", async () => {
    const lead = leads.seed({ phone: "5511911112222", status: "SENT" });
    const provider = makeProvider();

    const result = await new HandleOutreachInboundUseCase(leads, provider).execute(message("Tenho interesse!"));

    expect(result).toEqual({ action: "replied" });
    expect(lead.status).toBe("REPLIED");
    expect(provider.sent).toHaveLength(0);
  });

  it("ignora mensagens de outra instância", async () => {
    leads.seed({ phone: "5511911112222" });
    const result = await new HandleOutreachInboundUseCase(leads, makeProvider()).execute(
      message("SAIR", "5511911112222", "outra-instancia")
    );
    expect(result).toMatchObject({ action: "ignored" });
  });
});
