import crypto from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { TaxInvoice } from "@prisma/client";
import type { InvoiceRepository } from "./invoiceRepository";
import type { ResendChannels } from "./invoiceResendChannels";
import type { InvoiceProvider, ProviderStatusResult } from "./providers";
import { InvoiceUseCases } from "./invoiceUseCases";
import {
  InvoiceWebhookController,
  extractInvoiceRef,
  verifyNotaasSignature,
} from "./invoiceWebhook";
import { encrypt } from "@/shared/utils/encryption";

vi.mock("@/libs/prismaClient", () => ({ prisma: {} }));
const publishRealtime = vi.hoisted(() => vi.fn());
vi.mock("@/shared/services/realtimeService", () => ({ publishRealtime }));

process.env.INTEGRATION_ENCRYPTION_KEY = "a".repeat(64);

const SECRET = "s".repeat(40);
const sign = (body: string, secret = SECRET) =>
  crypto.createHmac("sha256", secret).update(body).digest("hex");

describe("verifyNotaasSignature", () => {
  const body = '{"invoiceId":"n1"}';

  it("aceita hex puro, sha256=<hex>, base64 e t=,v1=", () => {
    const hex = sign(body);
    const b64 = crypto.createHmac("sha256", SECRET).update(body).digest("base64");
    expect(verifyNotaasSignature(body, hex, [SECRET])).toBe(true);
    expect(verifyNotaasSignature(body, `sha256=${hex}`, [SECRET])).toBe(true);
    expect(verifyNotaasSignature(body, b64, [SECRET])).toBe(true);
    const ts = "1700000000";
    const tsSig = sign(`${ts}.${body}`);
    expect(verifyNotaasSignature(body, `t=${ts},v1=${tsSig}`, [SECRET])).toBe(true);
  });

  it("recusa assinatura errada, ausente, corpo adulterado ou sem segredo", () => {
    expect(verifyNotaasSignature(body, sign(body, "outro-segredo"), [SECRET])).toBe(false);
    expect(verifyNotaasSignature(body, undefined, [SECRET])).toBe(false);
    expect(verifyNotaasSignature(`${body} `, sign(body), [SECRET])).toBe(false);
    expect(verifyNotaasSignature(body, sign(body), [])).toBe(false);
  });

  it("aceita qualquer um de vários segredos", () => {
    expect(verifyNotaasSignature(body, sign(body, "b".repeat(40)), [SECRET, "b".repeat(40)])).toBe(
      true
    );
  });
});

describe("extractInvoiceRef", () => {
  it("lê o invoiceId plano, aninhado e a referência", () => {
    expect(extractInvoiceRef({ invoiceId: "n1", referencia: "r1" })).toEqual({
      externalId: "n1",
      reference: "r1",
    });
    expect(extractInvoiceRef({ event: "x", data: { invoiceId: "n2" } }).externalId).toBe("n2");
    expect(extractInvoiceRef({ data: { invoice: { id: "n3" } } }).externalId).toBe("n3");
    expect(extractInvoiceRef({ invoice: { id: "n4", referencia: "r4" } })).toEqual({
      externalId: "n4",
      reference: "r4",
    });
  });

  it("não confunde o id do evento (raiz) com o da nota", () => {
    expect(extractInvoiceRef({ id: "evt-1", type: "invoice.issued" }).externalId).toBeNull();
  });

  it("tolera corpo inválido", () => {
    expect(extractInvoiceRef(null)).toEqual({});
    expect(extractInvoiceRef("texto")).toEqual({});
  });
});

const settings = {
  barbershopId: "b1",
  enabled: true,
  provider: "NOTAAS",
  environment: "HOMOLOGATION",
  cnpj: "12345678000190",
  legalName: "Loja",
  municipalRegistration: null,
  serviceCode: "1.01",
  issRate: 5,
  certificateEnc: null,
  certificatePasswordEnc: null,
  notaasApiKeyEnc: encrypt("ntaas_key"),
};

function invoice(over: Partial<TaxInvoice> = {}): TaxInvoice {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    barbershopId: "b1",
    status: "PROCESSING",
    externalId: "notaas-1",
    number: null,
    protocol: null,
    xmlContent: null,
    errorMessage: null,
    issuedAt: null,
    canceledAt: null,
    cancelRequestedAt: null,
    ...over,
  } as TaxInvoice;
}

describe("InvoiceUseCases — webhook e reconciliação", () => {
  let repo: Record<string, ReturnType<typeof vi.fn>>;
  let getStatus: ReturnType<typeof vi.fn>;
  let uc: InvoiceUseCases;

  beforeEach(() => {
    publishRealtime.mockClear();
    repo = {
      getSettings: vi.fn().mockResolvedValue(settings),
      findByExternalId: vi.fn().mockResolvedValue(invoice()),
      findAnyById: vi.fn().mockResolvedValue(null),
      findSyncCandidates: vi.fn().mockResolvedValue([]),
      update: vi.fn().mockImplementation(async (_id, data) => invoice(data as Partial<TaxInvoice>)),
    };
    getStatus = vi.fn();
    const provider = { kind: "NOTAAS", getStatus } as unknown as InvoiceProvider;
    uc = new InvoiceUseCases(
      repo as unknown as InvoiceRepository,
      () => provider,
      {} as ResendChannels
    );
  });

  const authorized: ProviderStatusResult = {
    status: "AUTHORIZED",
    number: "123",
    protocol: "P1",
    issuedAt: new Date("2026-12-16T12:00:00Z"),
  };

  it("PROCESSING → AUTHORIZED: consulta o provedor, grava e avisa a tela", async () => {
    getStatus.mockResolvedValue(authorized);
    await expect(uc.syncFromWebhook({ externalId: "notaas-1" })).resolves.toBe("updated");
    expect(repo.update).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ status: "AUTHORIZED", number: "123" })
    );
    expect(publishRealtime).toHaveBeenCalledWith("b1", "invoices:changed");
  });

  it("o status vem do provedor, não do corpo do webhook", async () => {
    getStatus.mockResolvedValue({ status: "PROCESSING" });
    await expect(uc.syncFromWebhook({ externalId: "notaas-1" })).resolves.toBe("unchanged");
    expect(repo.update).not.toHaveBeenCalled();
    expect(publishRealtime).not.toHaveBeenCalled();
  });

  it("rejeição vira REJECTED com a mensagem do provedor", async () => {
    getStatus.mockResolvedValue({ status: "REJECTED", errorMessage: "CNPJ inválido" });
    await uc.syncFromWebhook({ externalId: "notaas-1" });
    expect(repo.update).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ status: "REJECTED", errorMessage: "CNPJ inválido" })
    );
  });

  it("cancelamento decidido pelo município → CANCELED", async () => {
    repo.findByExternalId.mockResolvedValue(
      invoice({ status: "AUTHORIZED", cancelRequestedAt: new Date() })
    );
    getStatus.mockResolvedValue({ status: "CANCELED" });
    await expect(uc.syncFromWebhook({ externalId: "notaas-1" })).resolves.toBe("updated");
    expect(repo.update).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ status: "CANCELED", cancelRequestedAt: null })
    );
  });

  it("nota desconhecida é ignorada sem consultar o provedor", async () => {
    repo.findByExternalId.mockResolvedValue(null);
    await expect(uc.syncFromWebhook({ externalId: "x" })).resolves.toBe("ignored");
    expect(getStatus).not.toHaveBeenCalled();
  });

  it("webhook que chega antes do externalId ser gravado acha a nota pela referência", async () => {
    repo.findByExternalId.mockResolvedValue(null);
    repo.findAnyById.mockResolvedValue(invoice());
    getStatus.mockResolvedValue(authorized);
    const ref = "11111111-1111-4111-8111-111111111111";
    await expect(uc.syncFromWebhook({ externalId: "x", reference: ref })).resolves.toBe("updated");
    expect(repo.findAnyById).toHaveBeenCalledWith(ref);
  });

  it("referência que não é UUID nunca vai ao banco", async () => {
    repo.findByExternalId.mockResolvedValue(null);
    await uc.syncFromWebhook({ reference: "'; drop table" });
    expect(repo.findAnyById).not.toHaveBeenCalled();
  });

  it("nota já autorizada e sem cancelamento pendente não é reconsultada", async () => {
    repo.findByExternalId.mockResolvedValue(invoice({ status: "AUTHORIZED" }));
    await expect(uc.syncFromWebhook({ externalId: "notaas-1" })).resolves.toBe("unchanged");
    expect(getStatus).not.toHaveBeenCalled();
  });

  it("nota simulada nunca vai ao provedor", async () => {
    repo.findByExternalId.mockResolvedValue(invoice({ externalId: "SIM-1" }));
    await expect(uc.syncFromWebhook({ externalId: "SIM-1" })).resolves.toBe("unchanged");
    expect(getStatus).not.toHaveBeenCalled();
  });

  it("falha do provedor propaga (para o webhook responder 5xx e ser reenviado)", async () => {
    getStatus.mockRejectedValue(new Error("timeout"));
    await expect(uc.syncFromWebhook({ externalId: "notaas-1" })).rejects.toThrow("timeout");
  });

  it("reconciliação: sincroniza pendentes e segue quando uma falha", async () => {
    repo.findSyncCandidates.mockResolvedValue([
      invoice({ id: "a", externalId: "n-a" }),
      invoice({ id: "b", externalId: "n-b" }),
    ]);
    getStatus.mockRejectedValueOnce(new Error("503")).mockResolvedValueOnce(authorized);
    await expect(uc.reconcilePending(new Date("2026-12-16T12:10:00Z"))).resolves.toEqual({
      checked: 2,
      updated: 1,
      failed: 1,
    });
    // Só notas paradas há mais de 1 min entram no lote.
    expect(repo.findSyncCandidates.mock.calls[0][0]).toEqual(new Date("2026-12-16T12:09:00Z"));
  });

  it("reconciliação: consulta o próximo lote mesmo quando o primeiro continua pendente", async () => {
    const firstBatch = Array.from({ length: 50 }, (_, i) =>
      invoice({ id: `pending-${String(i).padStart(2, "0")}` })
    );
    repo.findSyncCandidates
      .mockResolvedValueOnce(firstBatch)
      .mockResolvedValueOnce([invoice({ id: "pending-50" })])
      .mockResolvedValueOnce([]);
    getStatus.mockResolvedValue({ status: "PROCESSING" });
    await uc.reconcilePending();
    await uc.reconcilePending();
    await uc.reconcilePending();
    expect(repo.findSyncCandidates.mock.calls.map((call) => call[2])).toEqual([
      undefined,
      "pending-49",
      undefined,
    ]);
  });
});

describe("InvoiceWebhookController", () => {
  const OLD_ENV = { ...process.env };
  let syncFromWebhook: ReturnType<typeof vi.fn>;
  let controller: InvoiceWebhookController;

  beforeEach(() => {
    process.env = { ...OLD_ENV };
    delete process.env.ALLOW_INSECURE_WEBHOOKS;
    process.env.NOTAAS_WEBHOOK_SECRET = SECRET;
    syncFromWebhook = vi.fn().mockResolvedValue("updated");
    controller = new InvoiceWebhookController({ syncFromWebhook } as unknown as InvoiceUseCases);
  });

  function call(body: unknown, signature?: string, rawBody?: string) {
    const raw = rawBody ?? JSON.stringify(body);
    const request = {
      body,
      rawBody: raw,
      headers: signature ? { "x-notaas-signature": signature } : {},
      log: { error: vi.fn(), warn: vi.fn() },
    } as unknown as FastifyRequest;
    const send = vi.fn();
    const reply = { status: vi.fn().mockReturnValue({ send }) } as unknown as FastifyReply;
    return controller.handle(request, reply).then(() => ({
      status: (reply.status as ReturnType<typeof vi.fn>).mock.calls[0][0] as number,
      body: send.mock.calls[0][0],
    }));
  }

  it("200 e sincroniza com assinatura válida", async () => {
    const body = { invoiceId: "notaas-1" };
    const res = await call(body, sign(JSON.stringify(body)));
    expect(res.status).toBe(200);
    expect(syncFromWebhook).toHaveBeenCalledWith({ externalId: "notaas-1", reference: null });
  });

  it("401 com assinatura inválida ou ausente, sem tocar no banco", async () => {
    expect((await call({ invoiceId: "n" }, "deadbeef")).status).toBe(401);
    expect((await call({ invoiceId: "n" })).status).toBe(401);
    expect(syncFromWebhook).not.toHaveBeenCalled();
  });

  it("503 sem segredo configurado (a não ser em modo inseguro local)", async () => {
    delete process.env.NOTAAS_WEBHOOK_SECRET;
    expect((await call({ invoiceId: "n" })).status).toBe(503);
    process.env.ALLOW_INSECURE_WEBHOOKS = "true";
    expect((await call({ invoiceId: "n" })).status).toBe(200);
  });

  it("200 ignorado quando o corpo não identifica nenhuma nota", async () => {
    const body = { event: "ping" };
    const res = await call(body, sign(JSON.stringify(body)));
    expect(res.status).toBe(200);
    expect(syncFromWebhook).not.toHaveBeenCalled();
  });

  it("502 quando o provedor falha (a Notaas reenvia)", async () => {
    syncFromWebhook.mockRejectedValue(new Error("boom"));
    const body = { invoiceId: "notaas-1" };
    expect((await call(body, sign(JSON.stringify(body)))).status).toBe(502);
  });
});
