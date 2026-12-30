import { instanceForPhone } from "@/shared/services/platformNumbers";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezonePlugin from "dayjs/plugin/timezone";
import { container } from "tsyringe";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";
import type { IPrivateImageStorage } from "@/shared/container/providers/StorageProvider/IPrivateImageStorage";
import type { IReferenceImageRepository } from "@/modules/appointments/referenceImages/repositories/IReferenceImageRepository";
import {
  normalizeWhatsAppPhone,
  sendWhatsAppMedia,
  sendWhatsAppMessage,
} from "@/shared/services/evolutionApiService";
import { getPlatformWhatsAppSettings } from "@/shared/services/platformWhatsAppSettings";
import { getModuleLogger } from "@/shared/utils/logger";
import { staffPhonesSelect, type ShopPhones } from "./authorizedPhones";
import { hasOwnerBotAccess } from "./ownerBotSubscription";
import { ownerBotSafeLogError } from "./ownerBotPrivacy";
import { processNotice, type TeamNotice } from "./teamNotice";

dayjs.extend(utc);
dayjs.extend(timezonePlugin);

/** A partir desta hora (fuso do salão) os atendimentos do dia são avisados. */
const SEND_FROM_HOUR = 7;

const logger = getModuleLogger("owner-bot:team-reminder");

/** Dono, números conectados e funcionários, sem repetir. */
export function teamPhones(shop: ShopPhones): string[] {
  const off = new Set(
    (shop.extraWhatsappNumbers ?? [])
      .filter((item) => item.disconnectedAt)
      .map((item) => item.normalizedPhone)
  );
  const all = [
    normalizeWhatsAppPhone(shop.whatsapp ?? ""),
    ...(shop.extraWhatsappNumbers ?? []).map((item) => item.normalizedPhone),
    ...(shop.users ?? []).map((user) => user.phone ?? ""),
  ];
  return [...new Set(all)].filter((phone) => phone && !off.has(phone));
}

async function loadPhotos(barbershopId: string, appointmentId: string) {
  const repository = container.resolve<IReferenceImageRepository>("ReferenceImageRepository");
  const storage = container.resolve<IPrivateImageStorage>("ReferenceImageStorage");
  const records = await repository.listByAppointment(barbershopId, appointmentId);
  const cache = new Map<string, { base64: string; mimeType: string }>();
  /** Baixa só quando alguém ainda precisa da foto. */
  const download = async (id: string) => {
    const cached = cache.get(id);
    if (cached) return cached;
    const record = records.find((item) => item.id === id);
    if (!record) return null;
    const format = record.format === "jpeg" ? "jpg" : record.format;
    const url = await storage.createSignedImageUrl(record.publicId, 300, format);
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const photo = {
      base64: Buffer.from(await response.arrayBuffer()).toString("base64"),
      mimeType: `image/${record.format}`,
    };
    cache.set(id, photo);
    return photo;
  };
  return { ids: records.map((record) => record.id), download };
}

export async function runTeamReminders(now: Date = new Date()): Promise<number> {
  const settings = await getPlatformWhatsAppSettings();
  if (settings.outboundPaused || !settings.ownerBotGloballyEnabled) return 0;

  const appointments = await prisma.appointment.findMany({
    where: {
      status: { in: ["CONFIRMED", "CANCELLED"] },
      source: { not: "IMPORT" },
      date: { gte: dayjs(now).subtract(2, "day").toDate() },
      barbershop: { active: true },
      OR: [
        // Do dia (o "hoje" exato é conferido no fuso de cada salão).
        { date: { lte: dayjs(now).add(1, "day").toDate() } },
        // Já avisados: podem ter sido remarcados para longe.
        { teamReminderSentAt: { not: null } },
        // Marcados ou remarcados há pouco, para qualquer dia.
        { updatedAt: { gte: dayjs(now).subtract(1, "day").toDate() } },
        { status: "CANCELLED", updatedAt: { gte: dayjs(now).subtract(1, "day").toDate() } },
      ],
    },
    orderBy: { time: "asc" },
    select: {
      id: true,
      barbershopId: true,
      status: true,
      cancellationSource: true,
      teamNotice: true,
      teamReminderSentAt: true,
      date: true,
      time: true,
      createdAt: true,
      customerName: true,
      service: { select: { name: true } },
      staff: { select: { name: true } },
      barbershop: {
        select: {
          timezone: true,
          whatsapp: true,
          extraWhatsappNumbers: { select: { normalizedPhone: true, disconnectedAt: true } },
          users: staffPhonesSelect,
          OwnerBotPreference: { select: { enabled: true, blocked: true } },
        },
      },
    },
  });

  let sent = 0;
  for (const item of appointments) {
    try {
      const shop = item.barbershop;
      if (shop.OwnerBotPreference?.blocked || shop.OwnerBotPreference?.enabled === false) continue;
      if (!(await hasOwnerBotAccess(item.barbershopId))) continue;

      const local = dayjs(now).tz(shop.timezone || "America/Sao_Paulo");
      const team = teamPhones(shop);
      const photos = await loadPhotos(item.barbershopId, item.id);
      const previous = item.teamNotice as Partial<TeamNotice> | null;
      let delivered = 0;

      const state = await processNotice(
        {
          status: item.status,
          cancellationSource: item.cancellationSource,
          day: item.date.toISOString().slice(0, 10),
          time: item.time,
          customerName: item.customerName,
          serviceName: item.service?.name,
          staffName: item.staff?.name,
          isNew: item.createdAt >= dayjs(now).subtract(1, "day").toDate(),
        },
        previous,
        {
          today: local.format("YYYY-MM-DD"),
          nowTime: local.format("HH:mm"),
          morning: local.hour() >= SEND_FROM_HOUR,
          team,
          staff: (shop.users ?? []).map((user) => user.phone ?? "").filter(Boolean),
          photoIds: photos.ids,
          async sendText(phone, text) {
            const ok = await sendWhatsAppMessage(phone, text, { platform: true, instanceName: await instanceForPhone(phone) });
            if (ok) delivered += 1;
            return ok;
          },
          async sendPhoto(phone, id) {
            try {
              const photo = await photos.download(id);
              if (!photo) return false;
              const ok = await sendWhatsAppMedia(
                phone,
                photo.base64,
                `Foto de referência: ${item.customerName} (${item.time})`,
                { platform: true, instanceName: await instanceForPhone(phone) },
                photo.mimeType
              );
              if (ok) delivered += 1;
              return ok;
            } catch (err) {
              logger.warn(
                { err: ownerBotSafeLogError(err), appointmentId: item.id },
                "Foto não enviada"
              );
              return false;
            }
          },
        }
      );

      const changed =
        delivered > 0 || (previous !== null && JSON.stringify(previous) !== JSON.stringify(state));
      if (!changed) continue;
      await prisma.appointment.update({
        where: { id: item.id },
        data: {
          teamNotice: state as unknown as Prisma.InputJsonValue,
          ...(state.told.length && !item.teamReminderSentAt ? { teamReminderSentAt: now } : {}),
        },
      });
      if (delivered > 0) sent += 1;
    } catch (err) {
      logger.warn(
        { err: ownerBotSafeLogError(err), appointmentId: item.id },
        "Falha ao avisar a equipe"
      );
    }
  }
  return sent;
}
