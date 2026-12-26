import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { MockOutreachCampaignRepository } from "../infra/repositories/mocks/MockOutreachCampaignRepository";
import { MockOutreachLeadRepository } from "../infra/repositories/mocks/MockOutreachLeadRepository";
import { CancelCampaignUseCase } from "./CancelCampaignUseCase";
import { ResumeCampaignUseCase } from "./ResumeCampaignUseCase";

describe("continuar campanha cancelada", () => {
  it("mantém os destinatários cancelados enquanto outra categoria está ativa", async () => {
    const leads = new MockOutreachLeadRepository();
    const campaigns = new MockOutreachCampaignRepository(leads);
    const campaign = await campaigns.create({
      name: "Pet shop",
      category: "cat-petshop",
      message: "Mensagem de teste da campanha",
      imageUrl: null,
      createdById: "admin-1",
    });
    await campaigns.addRecipients(campaign.id, [leads.seed({ phone: "5511911112222" }).id]);
    await campaigns.start(campaign.id, 1);
    await new CancelCampaignUseCase(campaigns).execute(campaign.id);
    await expect(new ResumeCampaignUseCase(campaigns).execute(campaign.id)).rejects.toThrow("Ative a categoria");
    expect(campaign.status).toBe("CANCELED");
    expect(campaigns.recipients[0]?.status).toBe("SKIPPED");
  });

  it("restaura só quem foi pulado pelo cancelamento", async () => {
    const leads = new MockOutreachLeadRepository();
    const campaigns = new MockOutreachCampaignRepository(leads);
    const leadIds = ["5511911112222", "5511933334444", "5511955556666"].map(
      (phone) => leads.seed({ phone }).id
    );
    const campaign = await campaigns.create({
      name: "Envio automático",
      message: "Mensagem da campanha",
      imageUrl: null,
      createdById: "admin-1",
    });
    await campaigns.addRecipients(campaign.id, leadIds);
    await campaigns.start(campaign.id, leadIds.length);
    const [sent, remaining, unrelatedSkip] = campaigns.recipients;
    await campaigns.markRecipientSent({
      recipientId: sent!.id,
      leadId: sent!.leadId,
      providerId: "message-1",
      sentAt: new Date(),
      leadWasNew: true,
    });
    await campaigns.markRecipientSkipped(unrelatedSkip!.id, "Contatado recentemente");
    await new CancelCampaignUseCase(campaigns).execute(campaign.id);
    expect(remaining!.status).toBe("SKIPPED");

    const resumed = await new ResumeCampaignUseCase(campaigns).execute(campaign.id);
    expect(resumed.status).toBe("RUNNING");
    expect(resumed.sentCount).toBe(1);
    expect(resumed.skippedCount).toBe(1);
    expect(sent!.status).toBe("SENT");
    expect(remaining!.status).toBe("PENDING");
    expect(remaining!.error).toBeNull();
    expect(unrelatedSkip!.status).toBe("SKIPPED");
    expect(await campaigns.findNextPendingRecipient(campaign.id)).toMatchObject({
      id: remaining!.id,
    });
  });

  it("reabre como rascunho quando a campanha nunca foi iniciada", async () => {
    const campaigns = new MockOutreachCampaignRepository(new MockOutreachLeadRepository());
    const campaign = await campaigns.create({
      name: "Rascunho",
      message: "Mensagem da campanha",
      imageUrl: null,
      createdById: "admin-1",
    });
    await new CancelCampaignUseCase(campaigns).execute(campaign.id);
    const reopened = await new ResumeCampaignUseCase(campaigns).execute(campaign.id);
    expect(reopened.status).toBe("DRAFT");
  });
});
