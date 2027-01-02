import { occupiedMinutes, OCCUPANCY_SELECT } from "@/modules/appointments/utils/occupiedMinutes";
import { AppError } from "@/shared/errors/AppError";
import { getModuleLogger } from "@/shared/utils/logger";
import type { AppTx } from "@/libs/prismaClient";
import { debitClientPackageInTx } from "@/modules/packages/utils/clientPackageCredits";
import { upsertSalonClientRecord } from "@/modules/clients/utils/ensureSalonClient";
import { resolvePetSnapshot } from "@/modules/clients/utils/resolvePetSnapshot";
import { resolveCaseSnapshot } from "@/modules/clients/utils/resolveCaseSnapshot";
import {
  buildAppointmentItems,
  buildPricingSnapshot,
  consumePromotionUsages,
  priceAppointment,
} from "@/modules/pricingEngine/appointmentPricing";
import type { PricingChannel } from "@/modules/pricingEngine/types";
import {
  assertReferenceImagesAttachable,
  attachReferenceImagesInTx,
} from "../referenceImages/services/attachReferenceImages";
import { assertReferenceImagesAvailable } from "@/shared/segments/referenceImagesPolicy";
import { loadAddonSelection, mirrorAddons } from "../utils/addonSelection";
import type { ICreateAppointmentDTO, IAppointmentResponseDTO } from "../dtos/IAppointmentDTO";
import type { IAppointmentRepository } from "../repositories/IAppointmentRepository";
import { createdAppointmentInclude, mapCreatedAppointment } from "../mappers/mapCreatedAppointment";
import { publishAppointmentChange } from "../services/publishAppointmentChange";
import { notifyClientSchedule } from "../services/notifyClientSchedule";
import { type AppointmentAtomicDeps, runAppointmentTransaction, UNIT_TEST_ATOMIC_DEPS } from "./appointmentAtomic";

const referenceImagesLogger = getModuleLogger("appointments:reference-images");

async function createProductReservationsInTx(
  tx: AppTx,
  input: {
    barbershopId: string;
    appointmentId: string;
    items?: Array<{ productId: string; quantity: number }>;
  }
): Promise<void> {
  const items = input.items ?? [];
  if (!items.length) return;

  const quantities = new Map<string, number>();
  for (const item of items) {
    quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity);
  }

  const products = await tx.product.findMany({
    where: {
      barbershopId: input.barbershopId,
      id: { in: [...quantities.keys()] },
      active: true,
      type: { in: ["RETAIL", "BOTH"] },
    },
    select: {
      id: true,
      name: true,
      salePrice: true,
      imageUrl: true,
      trackStock: true,
      stockQty: true,
    },
  });

  if (products.length !== quantities.size) {
    throw new AppError("Um dos produtos selecionados nÃ£o estÃ¡ disponÃ­vel para reserva", 400);
  }

  for (const product of products) {
    const quantity = quantities.get(product.id) ?? 0;
    if (product.trackStock && product.stockQty < quantity) {
      throw new AppError(`Estoque insuficiente para ${product.name}`, 409, undefined, "PRODUCT_STOCK_UNAVAILABLE");
    }
  }

  await tx.appointmentProductReservation.createMany({
    data: products.map((product) => ({
      barbershopId: input.barbershopId,
      appointmentId: input.appointmentId,
      productId: product.id,
      productName: product.name,
      quantity: quantities.get(product.id) ?? 1,
      unitPrice: product.salePrice,
      imageUrl: product.imageUrl,
    })),
  });
}

export async function createAppointmentAtomic(
  data: ICreateAppointmentDTO,
  fallbackRepo: IAppointmentRepository,
  deps?: AppointmentAtomicDeps
): Promise<IAppointmentResponseDTO> {
  // Snapshot do pet (MVP petshop): valida no tenant e grava o nome do
  // banco. Sem petId retorna imediato (não toca no Prisma), então os
  // testes de unidade existentes seguem sem Postgres.
  const pet = await resolvePetSnapshot(data.barbershopId, data.petId);
  data = { ...data, ...pet };

  // Snapshot do caso/processo (LAW_FIRM): mesmo contrato do pet — o apelido
  // vem do banco e o caso precisa ser do mesmo cliente do atendimento.
  const clientCase = await resolveCaseSnapshot(
    data.barbershopId,
    data.caseId,
    data.clientId
  );
  data = { ...data, ...clientCase };

  const created = deps === UNIT_TEST_ATOMIC_DEPS
    ? await fallbackRepo.create(data)
    : await persistAppointment(data, deps);

  publishAppointmentChange("created", created);
  if (deps !== UNIT_TEST_ATOMIC_DEPS) void notifyClientSchedule(created.id, "confirmation");
  return created;
}

function persistAppointment(data: ICreateAppointmentDTO, deps?: AppointmentAtomicDeps) {
  return runAppointmentTransaction(data.barbershopId, data.date, deps, async (tx, bookable) => {
    // ─── Imagens de referência (opcional) ───────────────────────────────
    // Validado DENTRO da transação: só as imagens PENDING do MESMO salão,
    // não expiradas e com posse provada (mesma sessão de upload ou mesmo
    // telefone) são vinculadas. Sem imagens, o agendamento segue normal.
    //
    // A referência é um recurso **opcional**: qualquer problema com ela
    // (sessão expirada, imagem já usada, salão que desligou o recurso
    // entre a tela e o envio) NÃO impede o agendamento — o cliente agenda
    // sem imagem e a imagem órfã expira pelo cron. O que é recusado com
    // 403/400 é o **upload** (aí a recusa é explícita).
    let referenceImageIds = data.referenceImageIds ?? [];
    if (referenceImageIds.length > 0) {
      try {
        const shop = await tx.barbershop.findUnique({
          where: { id: data.barbershopId },
          select: { businessSegment: true, referenceImagesEnabled: true },
        });
        assertReferenceImagesAvailable(
          shop?.businessSegment ?? null,
          shop?.referenceImagesEnabled ?? null
        );
        await assertReferenceImagesAttachable({
          barbershopId: data.barbershopId,
          imageIds: referenceImageIds,
          uploadSessionId: data.referenceImageUploadSessionId ?? null,
          phone: data.whatsapp,
          tx,
        });
      } catch (err) {
        referenceImagesLogger.warn(
          { err, barbershopId: data.barbershopId, referenceImageIds },
          "Imagens de referência não puderam ser anexadas — agendamento criado sem elas"
        );
        referenceImageIds = [];
      }
    }

    const { durationMinutes } = await bookable(data, tx);
    let resolvedStaffId = data.staffId ?? null;

    // A escolha "qualquer profissional" precisa ser materializada antes do
    // INSERT. Assim o atendimento não fica sem dono e a decisão permanece
    // protegida pelo mesmo lock transacional da validação de conflito.
    if (!resolvedStaffId) {
      const eligibleStaff = await tx.user.findMany({
        where: {
          barbershopId: data.barbershopId,
          active: true,
          role: { in: ['OWNER', 'EMPLOYEE'] },
        },
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      const day = new Date(data.date);
      const next = new Date(day);
      next.setUTCDate(next.getUTCDate() + 1);
      const confirmed = await tx.appointment.findMany({
        where: { barbershopId: data.barbershopId, date: { gte: day, lt: next }, status: 'CONFIRMED' },
        select: { staffId: true, time: true, ...OCCUPANCY_SELECT },
      });
      const toMinutes = (value: string) => { const [h, m] = value.split(':').map(Number); return h * 60 + m; };
      const start = toMinutes(data.time);
      const hasConflict = (staffId: string) => confirmed.some((item) => {
        if (item.staffId !== staffId && item.staffId !== null) return false;
        const otherStart = toMinutes(item.time);
        const otherDuration = occupiedMinutes(item);
        return start < otherStart + otherDuration && otherStart < start + durationMinutes;
      });
      const available = eligibleStaff.filter((member: { id: string }) => !hasConflict(member.id));
      if (!available.length) throw new AppError('Horário indisponível (todos os profissionais ocupados)', 409, undefined, 'SLOT_UNAVAILABLE');
      const load = new Map<string, number>();
      for (const member of available) load.set(member.id, confirmed.filter((item) => item.staffId === member.id).length);
      resolvedStaffId = [...available].sort((a: { id: string }, b: { id: string }) => (load.get(a.id)! - load.get(b.id)!) || a.id.localeCompare(b.id))[0].id;
    }

    let clientId = data.clientId ?? null;
    if (data.clientPackageId) {
      if (!data.serviceId) {
        throw new AppError('Pacote de cliente exige um serviço avulso', 400);
      }
      // O módulo de pacotes ainda declara o cliente sem a extensão RLS.
      const credited = await debitClientPackageInTx(tx, {
        clientPackageId: data.clientPackageId,
        barbershopId: data.barbershopId,
        serviceId: data.serviceId,
        count: 1,
      });
      clientId = credited.clientId;
    }

    if (!clientId) {
      const salon = await upsertSalonClientRecord(
        tx,
        data.barbershopId,
        // Dependente: o cadastro é o do responsável, nunca o nome da criança.
        data.responsibleName || data.customerName,
        (data.responsibleName && data.responsibleWhatsapp) || data.whatsapp
      );
      clientId = salon?.id ?? null;
    }

    // ─── Preço (sempre no servidor) ─────────────────────────────────────
    // O motor roda dentro da transação: promoções são travadas (`FOR UPDATE`)
    // e o consumo do limite é gravado na mesma transação do agendamento.
    const channel: PricingChannel = data.source === "PUBLIC" ? "PUBLIC" : "OWNER";
    const pricing = await priceAppointment(tx, {
      barbershopId: data.barbershopId,
      serviceId: data.serviceId ?? null,
      comboId: data.comboId ?? null,
      couponCode: data.couponCode ?? null,
      date: String(data.date).slice(0, 10),
      time: data.time,
      staffId: resolvedStaffId,
      clientId,
      channel,
    });

    if (data.addonIds?.length && data.clientPackageId) {
      throw new AppError("Adicionais não entram em sessão de pacote", 400);
    }
    const addons = data.addonIds?.length
      ? await loadAddonSelection(
          tx, data.barbershopId, pricing.primaryServiceId, data.addonIds, data.source === "PUBLIC"
        )
      : [];
    const addonCents = addons.reduce((total, addon) => total + Math.round(addon.unitPrice * 100), 0);
    const withAddons = (value: number) => (Math.round(value * 100) + addonCents) / 100;

    const pricingSnapshot = buildPricingSnapshot(pricing);
    const primaryOffer = pricing.result.lines.flatMap((line) => line.appliedOffers)[0] ?? null;

    const record = await tx.appointment.create({
      data: {
        barbershopId: data.barbershopId,
        serviceId: pricing.primaryServiceId,
        staffId: resolvedStaffId,
        customerName: data.customerName,
        responsibleName: data.responsibleName ?? null,
        whatsapp: data.whatsapp,
        date: new Date(data.date),
        time: data.time,
        status: "CONFIRMED",
        clientId,
        clientPackageId: data.clientPackageId ?? null,
        petId: data.petId ?? null,
        petName: data.petName ?? null,
        caseId: data.caseId ?? null,
        caseName: data.caseName ?? null,
        practiceArea: data.practiceArea ?? null,
        modality: data.modality ?? "IN_PERSON",
        meetingLink: data.meetingLink ?? null,
        source: data.source ?? "APP",
        // ─── Snapshot de preço (imutável) ───────────────────────────────
        listPrice: withAddons(pricing.result.listTotal),
        discountAmount: pricing.result.discountTotal,
        totalPrice: withAddons(pricing.result.total),
        comboId: pricing.combo?.id ?? null,
        comboName: pricing.combo?.name ?? null,
        promotionId: pricing.result.appliedPromotions[0]?.promotionId ?? null,
        promotionName: pricing.result.appliedPromotions[0]?.promotionName ?? null,
        promotionCode: pricing.result.appliedPromotions[0]?.promotionCode ?? null,
        promotionRule: primaryOffer?.rule ?? null,
        pricingSnapshot: pricingSnapshot as any,
      },
      include: {
        service: { select: { name: true, price: true } },
        staff: { select: { name: true } },
        barbershop: { select: { name: true } },
        productReservations: true,
      },
    });

    // Linhas com o snapshot de preço (combo expandido ou serviço avulso).
    const itemRows = buildAppointmentItems(pricing, record.id, data.barbershopId);
    if (itemRows.length > 0) {
      await tx.appointmentItem.createMany({
        data: itemRows.map((row) => ({
          appointmentId: record.id,
          barbershopId: data.barbershopId,
          kind: row.kind,
          serviceId: row.serviceId,
          comboId: row.comboId,
          name: row.name,
          unitListPrice: row.unitListPrice,
          quantity: row.quantity,
          listPrice: row.listPrice,
          discountAmount: row.discountAmount,
          finalPrice: row.finalPrice,
          durationMinutes: row.durationMinutes,
          promotionId: row.promotionId,
          promotionName: row.promotionName,
          promotionCode: row.promotionCode,
          promotionRule: row.promotionRule as any,
          commissionPercent: row.commissionPercent,
          commissionAmount: row.commissionAmount,
          sortOrder: row.sortOrder,
        })),
      });
    }

    if (addons.length) {
      await mirrorAddons(tx, data.barbershopId, addons);
      await tx.appointmentAddon.createMany({
        data: addons.map((addon) => ({
          barbershopId: data.barbershopId,
          appointmentId: record.id,
          addonId: addon.addonId,
          nameSnapshot: addon.name,
          unitPrice: addon.unitPrice,
          durationMinutes: addon.durationMinutes,
          commissionable: addon.commissionable,
        })),
      });
    }

    // Consumo atômico do limite de usos das promoções aplicadas.
    await consumePromotionUsages(tx, {
      barbershopId: data.barbershopId,
      appointmentId: record.id,
      clientId,
      pricing,
    });

    await createProductReservationsInTx(tx, {
      barbershopId: data.barbershopId,
      appointmentId: record.id,
      items: data.reservedProducts,
    });

    // Vínculo das imagens de referência — na MESMA transação do create.
    if (referenceImageIds.length > 0) {
      await attachReferenceImagesInTx(tx, {
        barbershopId: data.barbershopId,
        appointmentId: record.id,
        imageIds: referenceImageIds,
      });
    }

    const withReservations = await tx.appointment.findUniqueOrThrow({
      where: { id: record.id },
      include: createdAppointmentInclude,
    });
    return mapCreatedAppointment(withReservations);
  });
}