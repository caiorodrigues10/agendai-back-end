import { afterEach, expect, it, vi } from "vitest";
import { EvolutionOutreachWhatsAppProvider } from "./EvolutionOutreachWhatsAppProvider";

const original = {
  EVOLUTION_API_URL: process.env.EVOLUTION_API_URL,
  EVOLUTION_API_KEY: process.env.EVOLUTION_API_KEY,
  EVOLUTION_OUTREACH_INSTANCE_NAME: process.env.EVOLUTION_OUTREACH_INSTANCE_NAME,
  EVOLUTION_INSTANCE_NAME: process.env.EVOLUTION_INSTANCE_NAME,
  EVOLUTION_AI_INSTANCE_NAME: process.env.EVOLUTION_AI_INSTANCE_NAME,
  OUTREACH_WEBHOOK_URL: process.env.OUTREACH_WEBHOOK_URL,
  EVOLUTION_WEBHOOK_SECRET: process.env.EVOLUTION_WEBHOOK_SECRET,
  PUBLIC_API_URL: process.env.PUBLIC_API_URL,
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const [key, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

it("não recria a instância quando o Evolution retorna um estado desconhecido", async () => {
  process.env.EVOLUTION_API_URL = "https://evolution.example";
  process.env.EVOLUTION_API_KEY = "test-key";
  process.env.EVOLUTION_OUTREACH_INSTANCE_NAME = "outreach-test";
  const request = vi.fn(async () => new Response(JSON.stringify({ instance: {} })));
  vi.stubGlobal("fetch", request);
  const provider = new EvolutionOutreachWhatsAppProvider();
  await expect(provider.provisionInstance()).rejects.toThrow("Evolution indisponível");
  expect(request).toHaveBeenCalledTimes(1);
});

it("reinicia só a conexão pendente antes de pedir código para o número corrigido", async () => {
  process.env.EVOLUTION_API_URL = "https://evolution.example";
  process.env.EVOLUTION_API_KEY = "test-key";
  process.env.EVOLUTION_OUTREACH_INSTANCE_NAME = "outreach-test";
  delete process.env.EVOLUTION_INSTANCE_NAME;
  delete process.env.EVOLUTION_AI_INSTANCE_NAME;
  delete process.env.OUTREACH_WEBHOOK_URL;
  delete process.env.EVOLUTION_WEBHOOK_SECRET;
  delete process.env.PUBLIC_API_URL;

  const requests: Array<{ url: string; method: string }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    requests.push({ url, method: init?.method ?? "GET" });
    return new Response(JSON.stringify(url.includes("/instance/create") ? { pairingCode: "NEW12345" } : {}), { status: 200 });
  }));
  const provider = new EvolutionOutreachWhatsAppProvider();
  vi.spyOn(provider, "getInstanceStatus").mockResolvedValue({ configured: true, instanceName: "outreach-test", state: "close", webhookUrl: null });

  const result = await provider.provisionInstance({ phoneNumber: "5521987654321", replacePending: true });
  expect(requests.map(r => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
    "DELETE /instance/delete/outreach-test",
    "POST /instance/create",
  ]);
  expect(result.pairingCode).toBe("NEW12345");
});

it("não desconecta um número já conectado ao tentar corrigir o telefone", async () => {
  process.env.EVOLUTION_OUTREACH_INSTANCE_NAME = "outreach-test";
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  const provider = new EvolutionOutreachWhatsAppProvider();
  vi.spyOn(provider, "getInstanceStatus").mockResolvedValue({ configured: true, instanceName: "outreach-test", state: "open", webhookUrl: null });
  await expect(provider.provisionInstance({ phoneNumber: "5521987654321", replacePending: true }))
    .rejects.toThrow("já está conectado");
  expect(fetchMock).not.toHaveBeenCalled();
});
