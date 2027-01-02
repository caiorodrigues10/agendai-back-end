import type { AppTx } from '@/libs/prismaClient';
import { AppError } from '@/shared/errors/AppError';

/**
 * Resolução do combo no momento da reserva.
 *
 * Regras do produto:
 *  · combo = **2+ serviços ativos** do mesmo salão;
 *  · duração = `durationMinutes` do combo ou, na falta, a **soma** das
 *    durações dos serviços;
 *  · profissionais elegíveis = **todos**, a menos que o dono limite
 *    `eligibleProfessionalIds` no combo.
 */

export interface ResolvedComboBooking {
  id: string;
  name: string;
  /** Serviço principal gravado em `appointments.serviceId` (1º por sortOrder). */
  primaryServiceId: string;
  /** Duração total em minutos. */
  durationMinutes: number;
  /** Serviços do combo, na ordem do `sortOrder`. */
  services: Array<{ id: string; name: string; avgTimeMinutes: number; price: number }>;
  /** Ids dos profissionais elegíveis. Vazio = todos. */
  eligibleStaffIds: string[];
}

/**
 * Combo de um agendamento que já existe (remarcação). Não revalida validade
 * nem status: o cliente já reservou.
 */
export async function loadBookedCombo(tx: AppTx, barbershopId: string, comboId: string) {
  const combo = await tx.serviceCombo.findFirst({
    where: { id: comboId, barbershopId },
    select: {
      durationMinutes: true,
      eligibleProfessionalIds: true,
      items: { select: { service: { select: { id: true, avgTimeMinutes: true, area: true } } } },
    },
  });
  if (!combo?.items.length) return null;
  return {
    durationMinutes:
      combo.durationMinutes ??
      combo.items.reduce((total, item) => total + item.service.avgTimeMinutes, 0),
    serviceIds: combo.items.map((item) => item.service.id),
    areas: combo.items.map((item) => item.service.area),
    eligibleStaffIds: [...combo.eligibleProfessionalIds],
  };
}

/**
 * Carrega e valida o combo para a reserva.
 *
 * `at` é o instante do atendimento (fuso do salão) — usado para a validade.
 */
export async function resolveComboBooking(
  tx: AppTx,
  barbershopId: string,
  comboId: string,
  at: Date
): Promise<ResolvedComboBooking> {
  const combo = await tx.serviceCombo.findFirst({
    where: { id: comboId, barbershopId },
    select: {
      id: true,
      name: true,
      durationMinutes: true,
      validFrom: true,
      validUntil: true,
      eligibleProfessionalIds: true,
      isActive: true,
      deletedAt: true,
      items: {
        select: {
          serviceId: true,
          sortOrder: true,
          service: {
            select: { id: true, name: true, avgTimeMinutes: true, price: true, active: true },
          },
        },
        orderBy: { sortOrder: 'asc' },
      },
    },
  });

  if (!combo || combo.deletedAt) {
    throw new AppError('Combo não encontrado', 404, undefined, 'COMBO_NOT_FOUND');
  }
  if (!combo.isActive) {
    throw new AppError('Combo indisponível', 400, undefined, 'COMBO_INACTIVE');
  }
  if (combo.validFrom && at.getTime() < combo.validFrom.getTime()) {
    throw new AppError('Combo ainda não disponível', 400, undefined, 'COMBO_NOT_STARTED');
  }
  if (combo.validUntil && at.getTime() > combo.validUntil.getTime()) {
    throw new AppError('Combo expirado', 400, undefined, 'COMBO_EXPIRED');
  }
  if (combo.items.length < 2) {
    throw new AppError(
      'O combo precisa de pelo menos 2 serviços',
      400,
      undefined,
      'COMBO_INVALID'
    );
  }

  const inactive = combo.items.find((item) => !item.service.active);
  if (inactive) {
    throw new AppError(
      `O serviço "${inactive.service.name}" do combo está indisponível`,
      400,
      undefined,
      'COMBO_SERVICE_UNAVAILABLE'
    );
  }

  const services = combo.items.map((item) => ({
    id: item.service.id,
    name: item.service.name,
    avgTimeMinutes: item.service.avgTimeMinutes,
    price: item.service.price,
  }));

  const durationMinutes =
    combo.durationMinutes ??
    services.reduce((acc, service) => acc + service.avgTimeMinutes, 0);

  // Todos os profissionais atendem o combo; só restringe quando o dono limitou
  // explicitamente os profissionais do combo (lista vazia = todos).
  const eligibleStaffIds = [...combo.eligibleProfessionalIds];

  return {
    id: combo.id,
    name: combo.name,
    primaryServiceId: services[0].id,
    durationMinutes,
    services,
    eligibleStaffIds,
  };
}
