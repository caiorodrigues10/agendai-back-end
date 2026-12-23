import { destravarWorker } from "@/shared/infra/queue/destravarWorker";
import { Queue, Worker } from "bullmq";
import { prisma } from "@/libs/prismaClient";
import { getRedisConnection, getQueueRedisConnection } from "@/shared/infra/queue/redisConnection";
import { runWorkerJob } from "@/shared/infra/queue/workerConcurrency";
import { getModuleLogger } from "@/shared/utils/logger";
import { issueInvoiceSchema } from "./invoiceSchema";
import { InvoiceUseCases, readAutoStatus, withAutoStatus, type AutoChannel } from "./invoiceUseCases";
import { invoiceResendChannels } from "./invoiceResendChannels";
import type { FiscalTask, Prisma } from "@prisma/client";

const log = getModuleLogger("fiscal-worker");
const name = "fiscal-v1";
const useCases = new InvoiceUseCases();
let worker: Worker | undefined;
let queue: Queue | undefined;
let timer: NodeJS.Timeout | undefined;
let pumping = false;
let nextExpiry = 0;

async function expiryAlerts() {
  await prisma.$executeRaw`
 INSERT INTO fiscal_tasks(id,"barbershopId","sourceId",kind)
 SELECT 'expiry-'||id||'-'||extract(epoch from "certificateExpiresAt")::bigint||'-'||CASE WHEN "certificateExpiresAt" <= now()+interval '7 days' THEN '7' ELSE '30' END,
 "barbershopId",id,'expiry' FROM tax_invoice_settings WHERE enabled AND provider='NOTAAS' AND "certificateExpiresAt" BETWEEN now() AND now()+interval '30 days'
 ON CONFLICT DO NOTHING`;
}

async function processTask(t: FiscalTask) {
  const { barbershopId: shop, sourceId: id, kind } = t;
  if (kind === "issue") {
    await useCases.processIssue(shop, id, Number(t.id.split("-").at(-1)));
    return;
  }
  const settings = await prisma.taxInvoiceSettings.findUnique({
    where: { barbershopId: shop },
    select: {
      enabled: true,
      provider: true,
      autoIssue: true,
      autoEmail: true,
      autoWhatsapp: true,
      certificateExpiresAt: true,
    },
  });
  // Envio automático: fora do limite de reenvio manual e ANTES do gate de emissão —
  // o que manda aqui é o toggle do canal. Sem ele (ou com a emissão desativada),
  // limpa o PENDING da nota e conclui a tarefa sem enviar.
  if (kind === "EMAIL" || kind === "WHATSAPP") {
    const toggle = kind === "EMAIL" ? settings?.autoEmail : settings?.autoWhatsapp;
    if (!settings?.enabled || settings.provider === "SIMULATED" || !toggle) {
      await clearAutoPending(shop, id, kind);
      return;
    }
    await useCases.autoResend(shop, id, kind);
    return;
  }
  if (!settings?.enabled || settings.provider === "SIMULATED") return;
  if (kind === "OWNER_WHATSAPP") {
    await useCases.sendOwnerCopy(shop, id);
    return;
  }
  if (kind === "paid" && settings.autoIssue) {
    const a = await prisma.appointment.findFirst({
      where: {
        id,
        barbershopId: shop,
        status: "COMPLETED",
        clientPackageId: null,
        paymentMethod: { in: ["cash", "pix", "credit_card", "debit_card"] },
      },
      select: {
        customerName: true,
        finalPrice: true,
        completedAt: true,
        barbershop: { select: { timezone: true } },
        serviceId: true,
        service: { select: { name: true } },
        items: { where: { barbershopId: shop }, select: { name: true, kind: true } },
        comboId: true,
      },
    });
    if (!a?.finalPrice || a.finalPrice <= 0 || !a.completedAt) return;
    if (a.comboId || a.items.some((r) => r.kind !== "SERVICE"))
      throw new Error("Revisão fiscal de combo necessária");
    const existing = await prisma.taxInvoice.findFirst({
      where: {
        appointmentId: id,
        barbershopId: shop,
        OR: [{ externalId: null }, { NOT: { externalId: { startsWith: "SIM-" } } }],
      },
      select: { id: true },
    });
    if (existing) return;
    await useCases.issue(
      shop,
      issueInvoiceSchema.parse({
        appointmentId: id,
        customerName: a.customerName,
        competence: new Intl.DateTimeFormat("sv-SE", {
          timeZone: a.barbershop.timezone,
        }).format(a.completedAt),
        items: [
          {
            serviceId: a.serviceId,
            description: (a.items.map((r) => r.name).join("; ") || a.service.name).slice(0, 200),
            quantity: 1,
            unitAmountCents: Math.round(a.finalPrice * 100),
          },
        ],
      }),
      t.id,
      t.issuer
    );
  }
  if (kind === "expiry" && settings.provider === "NOTAAS" && settings.certificateExpiresAt) {
    const expiry = settings.certificateExpiresAt;
    if (!t.id.includes("-" + Math.round(expiry.getTime() / 1000) + "-")) return;
    const owner = await prisma.user.findFirst({
      where: {
        barbershopId: shop,
        active: true,
        role: "OWNER",
        deletedAt: null,
        emailVerified: true,
      },
      select: { email: true },
    });
    if (!owner) throw new Error("Responsável sem e-mail verificado");
    const text =
      "Seu certificado A1 vence em " +
      expiry.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) +
      ". Envie o novo certificado em Configurações fiscais para manter a emissão de NFS-e.";
    const result = await invoiceResendChannels.sendEmail({
      to: owner.email,
      subject: "Renove o certificado fiscal A1",
      html: "<p>" + text + "</p>",
      text,
      template: "invoice_resent",
      idempotencyKey: t.id,
    });
    if (!result.ok) throw new Error("Falha no alerta fiscal");
  }
}

export async function handleFiscalTask(id: string) {
  const lease = new Date(Date.now() + 180000);
  const claimed = await prisma.fiscalTask.updateMany({
    where: { id, completedAt: null, attempts: { lt: 5 }, availableAt: { lte: new Date() } },
    data: { availableAt: lease },
  });
  if (!claimed.count) return;
  const t = await prisma.fiscalTask.findUniqueOrThrow({ where: { id } });
  try {
    await processTask(t);
    await prisma.fiscalTask.updateMany({
      where: { id, availableAt: lease },
      data: { completedAt: new Date() },
    });
  } catch {
    const attempts = t.attempts + 1;
    // Envio automático espaça em HORAS: WhatsApp desconectado ou PDF indisponível
    // não pode esgotar as 5 tentativas em minutos. Emissão mantém o backoff curto.
    const automatic = ["EMAIL", "WHATSAPP", "OWNER_WHATSAPP"].includes(t.kind);
    const nextIn = automatic ? 3600000 * attempts : 30000 * 2 ** attempts;
    let definitive = false;
    await prisma.$transaction(async (tx) => {
      const changed = await tx.fiscalTask.updateMany({
        where: { id, availableAt: lease },
        data: { attempts, availableAt: new Date(Date.now() + nextIn) },
      });
      if (!changed.count) return;
      if (attempts === 5 && automatic) {
        // Falha definitiva do envio automático: grava o estado para a tela
        // (pendente → falhou) e deixa o aviso ao dono pronto — uma única vez.
        let channel = t.kind as AutoChannel;
        const invoice = await tx.taxInvoice.findFirst({
          where: { id: t.sourceId, barbershopId: t.barbershopId },
          select: { autoDelivery: true },
        });
        // PDF já entregue ao dono: o que falhou foi o XML.
        if (channel === "OWNER_WHATSAPP" && readAutoStatus(invoice, channel) === "SENT")
          channel = "OWNER_XML";
        if (invoice && readAutoStatus(invoice, channel) !== "SENT") {
          await tx.taxInvoice.update({
            where: { id: t.sourceId },
            data: {
              autoDelivery: withAutoStatus(invoice, channel, "FAILED") as Prisma.InputJsonObject,
            },
          });
          definitive = true;
        }
      }
      if (attempts === 5 && t.kind === "issue") {
        await tx.taxInvoice.updateMany({
          where: {
            id: t.sourceId,
            barbershopId: t.barbershopId,
            status: "PROCESSING",
            externalId: null,
            providerAttempt: Number(id.split("-").at(-1)),
          },
          data: {
            status: "ERROR",
            errorMessage:
              "Emissão sem confirmação. Confira o vínculo, ambiente, certificado e disponibilidade da Notaas antes de tentar novamente.",
          },
        });
      }
    });
    // A 5ª falha não é mais reprocessada (o claim exige attempts < 5): o aviso
    // roda exatamente uma vez por tarefa, com a chave de idempotência dela.
    if (definitive) await notifyAutoSendFailure(t);
    log.warn({ taskId: id, attempts }, "Falha na tarefa fiscal");
  }
}

/**
 * Toggle desligado/emissão desativada: não há envio a fazer. Remove o PENDING do
 * canal para a tela não prometer um envio que não vai acontecer (o SENT/FAILED
 * já gravado é preservado) e a tarefa conclui sem disparar nada.
 */
async function clearAutoPending(shop: string, invoiceId: string, channel: "EMAIL" | "WHATSAPP") {
  const invoice = await prisma.taxInvoice.findFirst({
    where: { id: invoiceId, barbershopId: shop },
    select: { autoDelivery: true },
  });
  if (readAutoStatus(invoice, channel) !== "PENDING") return;
  await prisma.taxInvoice.update({
    where: { id: invoiceId },
    data: { autoDelivery: withAutoStatus(invoice, channel, null) },
  });
}

/**
 * Aviso único ao dono quando o envio automático desiste (5ª falha): mensagem
 * genérica, sem detalhes internos, pelo mesmo mecanismo do alerta de certificado
 * (e-mail do dono verificado, com a chave de idempotência da tarefa).
 */
async function notifyAutoSendFailure(t: FiscalTask) {
  try {
    const owner = await prisma.user.findFirst({
      where: {
        barbershopId: t.barbershopId,
        active: true,
        role: "OWNER",
        deletedAt: null,
        emailVerified: true,
      },
      select: { email: true },
    });
    if (!owner) {
      log.warn({ taskId: t.id }, "Sem e-mail verificado do dono para avisar da falha automática");
      return;
    }
    const canal =
      t.kind === "EMAIL" ? "e-mail" : t.kind === "WHATSAPP" ? "WhatsApp" : "WhatsApp (sua cópia)";
    const text =
      `Não foi possível enviar a nota fiscal por ${canal} automaticamente após cinco tentativas. ` +
      "Confira a conexão do WhatsApp do salão, o e-mail e o telefone do cliente e a disponibilidade " +
      "do PDF em Faturas. Quando quiser, reenvie a nota manualmente.";
    const result = await invoiceResendChannels.sendEmail({
      to: owner.email,
      subject: "Envio automático da nota fiscal falhou",
      html: "<p>" + text + "</p>",
      text,
      template: "invoice_resent",
      idempotencyKey: t.id,
    });
    if (!result.ok) log.warn({ taskId: t.id }, "Aviso de falha automática não enviado");
  } catch {
    log.warn({ taskId: t.id }, "Aviso de falha automática não enviado");
  }
}

async function pump() {
  if (pumping || !queue) return;
  pumping = true;
  try {
    if (Date.now() >= nextExpiry) {
      await expiryAlerts();
      nextExpiry = Date.now() + 3600000;
    }
    const rows = await prisma.fiscalTask.findMany({
      where: { completedAt: null, attempts: { lt: 5 }, availableAt: { lte: new Date() } },
      orderBy: [{ availableAt: "asc" }, { id: "asc" }],
      take: 50,
      select: { id: true },
    });
    if (rows.length)
      await queue.addBulk(
        rows.map(({ id }) => ({
          name: "fiscal",
          data: { id },
          opts: { jobId: id, removeOnFail: true, removeOnComplete: true },
        }))
      );
  } catch {
    log.error({}, "Falha ao despachar tarefas fiscais");
  } finally {
    pumping = false;
  }
}

export function startFiscalWorker() {
  if (worker) return;
  queue = new Queue(name, { connection: getQueueRedisConnection() });
  worker = new Worker<{ id: string }>(
    name,
    (job) => runWorkerJob(job.data.id, () => handleFiscalTask(job.data.id)),
    { connection: getRedisConnection(), concurrency: 1, skipVersionCheck: true }
  );
  destravarWorker(worker);
  worker.on("error", () => log.error({}, "Falha no worker fiscal"));
  queue.on("error", () => log.error({}, "Fila fiscal indisponível"));
  timer = setInterval(() => void pump(), 15000);
  timer.unref();
  void pump();
}
export async function stopFiscalWorker() {
  clearInterval(timer);
  await worker?.close();
  await queue?.close();
  worker = undefined;
  queue = undefined;
}
