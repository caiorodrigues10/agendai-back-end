import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import fastify from "fastify";
import { z } from "zod";
import type { WhatsAppAiRepository } from "../src/modules/whatsappAi/whatsappAiRepository";
import type { OwnerBotRepository } from "../src/modules/whatsappOwnerBot/ownerBotRepository";
import type { OwnerBotActions } from "../src/modules/whatsappOwnerBot/ownerBotActions";
import type { BookingGateway } from "../src/modules/whatsappAi/whatsappAiBooking";
import type { AiSalonContext } from "../src/modules/whatsappAi/whatsappAi.types";

const host = "127.0.0.1";
const port = 3344;
const baseUrl = `http://${host}:${port}`;
const clientInstance = "sandbox-cliente";
const ownerInstance = "sandbox-dono";
const clientPhone = "5511000000001";
const ownerPhone = "5511000000002";
const shop = { id: "sandbox", name: "Estúdio Horizonte", active: true, whatsapp: ownerPhone };
const services = [
  { id: "corte", name: "Corte", price: 60, avgTimeMinutes: 30 },
  { id: "barba", name: "Barba", price: 35, avgTimeMinutes: 30 },
];
const salon: AiSalonContext = {
  ...shop,
  address: "Rua Exemplo, 100",
  city: "Cidade Demo",
  latitude: null,
  longitude: null,
  timezone: "America/Sao_Paulo",
  businessSegment: "BARBERSHOP",
  openingMode: "SCHEDULE",
  manualStatus: "AUTO",
  schedules: Array.from({ length: 7 }, (_, dayOfWeek) => ({
    dayOfWeek,
    isOpen: dayOfWeek !== 0,
    openTime: "09:00",
    closeTime: "18:00",
  })),
  services,
};

async function main() {
  // As dependências de infraestrutura são carregadas pelo grafo dos serviços.
  // Sobrescrevemos as conexões antes do import e injetamos somente fakes.
  Object.assign(process.env, {
    NODE_ENV: "test",
    VITEST: "1",
    DATABASE_URL: "postgresql://sandbox:sandbox@127.0.0.1:1/unused",
    DIRECT_URL: "postgresql://sandbox:sandbox@127.0.0.1:1/unused",
    REDIS_URL: "redis://127.0.0.1:1",
    ALLOW_TEST_REDIS: "0",
    EVOLUTION_API_URL: "",
    EVOLUTION_API_KEY: "",
    EVOLUTION_AI_INSTANCE_NAME: clientInstance,
    EVOLUTION_INSTANCE_NAME: ownerInstance,
    OWNER_BOT_ENABLED: "true",
  });

  const { WhatsAppAiService } = await import("../src/modules/whatsappAi/whatsappAiService");
  const { InMemoryWhatsAppAiStore } = await import("../src/modules/whatsappAi/whatsappAiStore");
  const { OwnerBotService } = await import("../src/modules/whatsappOwnerBot/ownerBotService");
  const { InMemoryOwnerBotStore } = await import("../src/modules/whatsappOwnerBot/ownerBotStore");
  const html = await readFile(resolve(__dirname, "whatsapp-sandbox.html"), "utf8");
  const noop = async () => undefined;
  const allowed = async () => true;

  function createScenario() {
    const outbound: string[] = [];
    const appointments: Array<Parameters<BookingGateway["create"]>[0]> = [];
    const conversation = { id: "sandbox-conversation", barbershopId: shop.id };
    let transferred = false;
    const messenger = {
      send: async (_phone: string, text: string) => {
        outbound.push(text);
        return true;
      },
    };
    const aiRepo = {
      getAiSettings: async () => ({ ...shop, whatsappAiEnabled: true }),
      getSalonContext: async () => salon,
      resolveSalonsByPhone: async () => [shop],
      findOrCreateConversation: async () => conversation,
      createMessage: async () => ({ id: randomUUID() }),
      updateConversationLastMessage: noop,
      createIntentLog: noop,
      findTransferredConversation: async () => transferred ? conversation : null,
      transferToHuman: async () => { transferred = true; },
      returnToBot: async () => { transferred = false; },
    } as unknown as WhatsAppAiRepository;
    const clientStore = new InMemoryWhatsAppAiStore();
    clientStore.allowReply = allowed;
    const client = new WhatsAppAiService({
      repo: aiRepo,
      store: clientStore,
      messenger,
      hasAccess: allowed,
      booking: {
        isBookingEnabled: allowed,
        findClientName: async () => "Cliente Demo",
        listServices: async () => services,
        listSlots: async (_shopId, _serviceId, date) =>
          ["10:00", "14:00", "15:30"].filter(
            (time) => !appointments.some((item) => item.date === date && item.time === time)
          ),
        create: async (appointment) => { appointments.push(appointment); },
      },
    });
    const link = {
      id: "sandbox-owner-link",
      userId: "sandbox-owner",
      barbershopId: shop.id,
      normalizedPhone: ownerPhone,
      linkedAt: new Date(),
      user: { id: "sandbox-owner", name: "Dono Demo", active: true, role: "OWNER" },
      barbershop: { ...shop, businessSegment: salon.businessSegment, timezone: salon.timezone },
    };
    const ownerRepo = {
      findActiveLinksByPhone: async () => [link],
      findActiveLinksByUser: async () => [link],
      getPreferences: async () => null,
      touchLink: noop,
      logAction: async () => randomUUID(),
    } as unknown as OwnerBotRepository;
    const demoActions = {
      listServices: async () => services,
      listAppointments: async (_shopId: string, date: string) =>
        appointments.filter((item) => item.date === date).map((item, index) => ({
          ...item, id: String(index), status: "CONFIRMED",
          serviceName: services.find((service) => service.id === item.serviceId)?.name,
        })),
    };
    const actions = new Proxy(demoActions, {
      get(target, key) {
        if (key in target) return Reflect.get(target, key);
        return async () => { throw new Error("Comando fora dos dados deste cenário local"); };
      },
    }) as unknown as OwnerBotActions;
    const owner = new OwnerBotService({
      repo: ownerRepo,
      store: new InMemoryOwnerBotStore(),
      actions,
      messenger,
      isPaused: async () => false,
      hasAccess: allowed,
    });
    return { client, owner, outbound, appointments };
  }

  let scenario = createScenario();
  let busy = false;
  const app = fastify({ bodyLimit: 4096 });
  app.addHook("onRequest", async (request, reply) => {
    if (request.headers.host !== `${host}:${port}`) {
      return reply.code(403).send({ error: "Acesse pelo endereço local exibido no terminal." });
    }
    if (request.method === "POST" && request.headers.origin !== baseUrl) {
      return reply.code(403).send({ error: "Abra o simulador para enviar mensagens." });
    }
  });
  app.get("/", async (_request, reply) => reply.type("text/html; charset=utf-8").send(html));
  app.post("/reset", async (_request, reply) => {
    if (busy) return reply.code(409).send({ error: "Aguarde a resposta atual." });
    scenario = createScenario();
    return { ok: true };
  });
  app.post("/chat", async (request, reply) => {
    const parsed = z.object({
      bot: z.enum(["client", "owner"]),
      text: z.string().trim().min(1).max(500),
    }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Digite até 500 caracteres." });
    if (busy) return reply.code(409).send({ error: "Aguarde a resposta atual." });
    busy = true;
    scenario.outbound.length = 0;
    try {
      const { bot, text } = parsed.data;
      const message = { messageId: randomUUID(), text };
      const result = bot === "client"
        ? await scenario.client.handleIncoming({ ...message, phone: clientPhone, instanceName: clientInstance })
        : await scenario.owner.handleIncoming({ ...message, phone: ownerPhone, instanceName: ownerInstance });
      return {
        replies: [...scenario.outbound],
        status: result?.status ?? "processed",
        appointments: scenario.appointments.length,
      };
    } catch (error) {
      console.error("Falha no cenário do bot", error);
      return reply.code(500).send({ error: "O cenário falhou. Veja o terminal do simulador." });
    } finally {
      busy = false;
    }
  });
  await app.listen({ host, port });
  console.log(`Simulador dos bots do AgendAI disponível em ${baseUrl}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
