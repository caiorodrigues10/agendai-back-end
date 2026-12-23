import { inject, injectable } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import { IFiadoRepository } from "../repositories/IFiadoRepository";
import { IBarbershopRepository } from "@/modules/barbershops/repositories/IBarbershopRepository";
import { ISalonClientRepository } from "@/modules/clients/repositories/ISalonClientRepository";
import { recordFiadoCreated, recordFiadoPayment } from "@/modules/crm/services/crmLedger";
import { prisma } from "@/libs/prismaClient";
import { enqueueWhatsApp } from "@/shared/infra/queue";
import { getShopTimezone, shopDateKey } from "@/modules/financial/ledger/shopTime";
import {
  ICreateFiadoDTO,
  ICreateFiadoPaymentDTO,
  IUpdateFiadoDTO,
  IFiadoResponseDTO,
  IFiadoListQuery,
  IFiadoSummary,
  IFiadoPaymentResponseDTO,
} from "../dtos/IFiadoDTO";

// ─── Create ───────────────────────────────────────────────────────────────────

@injectable()
export class CreateFiadoUseCase {
  constructor(
    @inject("FiadoRepository")
    private fiadoRepository: IFiadoRepository,
    @inject("SalonClientRepository") private clients?: ISalonClientRepository
  ) {}

  async execute(
    data: ICreateFiadoDTO,
    requestingUser: { role: string; barbershopId?: string }
  ): Promise<IFiadoResponseDTO> {
    if (
      requestingUser.role !== "MASTER_ADMIN" &&
      data.barbershopId !== requestingUser.barbershopId
    ) {
      throw new AppError("Acesso negado: você não pertence a este salão", 403);
    }

    let clientId = data.clientId ?? null;
    if (!clientId) {
      const client = await this.clients?.upsertFromVisit(
        data.barbershopId,
        data.customerName,
        data.whatsapp
      );
      clientId = client?.id ?? null;
    }
    const created = await this.fiadoRepository.create({ ...data, clientId });
    await recordFiadoCreated(created.id);
    return created;
  }
}

// ─── Get ──────────────────────────────────────────────────────────────────────

@injectable()
export class GetFiadoUseCase {
  constructor(
    @inject("FiadoRepository")
    private fiadoRepository: IFiadoRepository
  ) {}

  async execute(
    id: string,
    requestingUser: { role: string; barbershopId?: string }
  ): Promise<IFiadoResponseDTO> {
    const fiado = await this.fiadoRepository.findById(id);
    if (!fiado) throw new AppError("Fiado não encontrado", 404);

    if (
      requestingUser.role !== "MASTER_ADMIN" &&
      fiado.barbershopId !== requestingUser.barbershopId
    ) {
      throw new AppError("Acesso negado: você não pertence a este salão", 403);
    }

    return fiado;
  }
}

// ─── List ─────────────────────────────────────────────────────────────────────

@injectable()
export class ListFiadosUseCase {
  constructor(
    @inject("FiadoRepository")
    private fiadoRepository: IFiadoRepository
  ) {}

  async execute(
    query: IFiadoListQuery & { barbershopId: string },
    requestingUser: { role: string; barbershopId?: string }
  ): Promise<{ data: IFiadoResponseDTO[]; total: number }> {
    if (
      requestingUser.role !== "MASTER_ADMIN" &&
      query.barbershopId !== requestingUser.barbershopId
    ) {
      throw new AppError("Acesso negado: você não pertence a este salão", 403);
    }

    return this.fiadoRepository.list(query);
  }
}

// ─── Update ───────────────────────────────────────────────────────────────────

@injectable()
export class UpdateFiadoUseCase {
  constructor(
    @inject("FiadoRepository")
    private fiadoRepository: IFiadoRepository
  ) {}

  async execute(
    id: string,
    data: IUpdateFiadoDTO,
    requestingUser: { id: string; role: string; barbershopId?: string }
  ): Promise<IFiadoResponseDTO> {
    const fiado = await this.fiadoRepository.findById(id);
    if (!fiado) throw new AppError("Fiado não encontrado", 404);

    if (
      requestingUser.role !== "MASTER_ADMIN" &&
      fiado.barbershopId !== requestingUser.barbershopId
    ) {
      throw new AppError("Acesso negado: você não pertence a este salão", 403);
    }

    if (fiado.status === "PAID" && data.status !== "FORGIVEN") {
      throw new AppError("Fiado já quitado não pode ser editado", 400);
    }

    return this.fiadoRepository.update(id, { ...data, updatedById: requestingUser.id });
  }
}

// ─── Delete ───────────────────────────────────────────────────────────────────

@injectable()
export class DeleteFiadoUseCase {
  constructor(
    @inject("FiadoRepository")
    private fiadoRepository: IFiadoRepository
  ) {}

  async execute(
    id: string,
    requestingUser: { role: string; barbershopId?: string }
  ): Promise<void> {
    const fiado = await this.fiadoRepository.findById(id);
    if (!fiado) throw new AppError("Fiado não encontrado", 404);

    if (
      requestingUser.role !== "MASTER_ADMIN" &&
      fiado.barbershopId !== requestingUser.barbershopId
    ) {
      throw new AppError("Acesso negado: você não pertence a este salão", 403);
    }

    await this.fiadoRepository.delete(id);
    await prisma.crmFinancialEvent
      .deleteMany({
        where: { sourceType: "fiado", sourceId: id },
      })
      .catch(() => {});
  }
}

// ─── Add Payment ──────────────────────────────────────────────────────────────

@injectable()
export class AddFiadoPaymentUseCase {
  constructor(
    @inject("FiadoRepository")
    private fiadoRepository: IFiadoRepository
  ) {}

  async execute(
    data: ICreateFiadoPaymentDTO,
    requestingUser: { role: string; barbershopId?: string }
  ): Promise<IFiadoPaymentResponseDTO> {
    const fiado = await this.fiadoRepository.findById(data.fiadoId);
    if (!fiado) throw new AppError("Fiado não encontrado", 404);

    if (
      requestingUser.role !== "MASTER_ADMIN" &&
      fiado.barbershopId !== requestingUser.barbershopId
    ) {
      throw new AppError("Acesso negado: você não pertence a este salão", 403);
    }

    // A regra de fiado encerrado fica dentro do repositório, depois da
    // consulta idempotente. Assim, um retry do mesmo `operationId` encontra
    // o pagamento já persistido e devolve o mesmo resultado, mesmo quando o
    // primeiro pagamento quitou o fiado.
    const payment = await this.fiadoRepository.addPayment(data);
    await recordFiadoPayment(payment.id);
    return payment;
  }
}

export function buildFiadoChargeMessage(
  customerName: string,
  remainingAmount: number,
  description: string,
  payment: { pixKey?: string; cardPaymentLink?: string }
): string {
  const value = remainingAmount.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
  const methods = [
    payment.pixKey ? `PIX: ${payment.pixKey}` : "",
    payment.cardPaymentLink ? `Cartão: ${payment.cardPaymentLink}` : "",
  ].filter(Boolean);

  return (
    `Olá, ${customerName}! Tudo bem? Ficou pendente o valor de ${value} referente a ${description}. ` +
    `${methods.join(" | ")} Obrigado!`
  );
}

export type ChargeFiadoResult = {
  queued: boolean;
  skipped: boolean;
  status?: string;
};

@injectable()
export class ChargeFiadoUseCase {
  constructor(
    @inject("FiadoRepository")
    private fiadoRepository: IFiadoRepository,
    @inject("BarbershopRepository")
    private barbershopRepository: IBarbershopRepository
  ) {}

  async execute(
    id: string,
    payment: { pixKey?: string; cardPaymentLink?: string },
    requestingUser: { role: string; barbershopId?: string },
    idempotencyKey?: string
  ): Promise<ChargeFiadoResult> {
    const fiado = await this.fiadoRepository.findById(id);
    if (!fiado) throw new AppError("Fiado não encontrado", 404);
    if (
      requestingUser.role !== "MASTER_ADMIN" &&
      fiado.barbershopId !== requestingUser.barbershopId
    ) {
      throw new AppError("Acesso negado: você não pertence a este salão", 403);
    }
    if (fiado.status === "PAID" || fiado.status === "FORGIVEN") {
      throw new AppError("Este fiado já está encerrado", 400);
    }

    const shop = await this.barbershopRepository.findById(fiado.barbershopId);
    const timezone = await getShopTimezone(fiado.barbershopId);
    const localDay = shopDateKey(new Date(), timezone);
    const deduplicationKey = idempotencyKey
      ? `fiado-charge:${fiado.id}:op:${idempotencyKey}`
      : `fiado-charge:${fiado.id}:day:${localDay}`;
    const result = await enqueueWhatsApp({
      phone: fiado.whatsapp,
      message: buildFiadoChargeMessage(
        fiado.customerName,
        fiado.remainingAmount,
        fiado.description,
        payment
      ),
      instanceName: process.env.EVOLUTION_INSTANCE_NAME?.trim() || undefined,
      deduplicationKey,
      notificationType: "FIADO_CHARGE",
      barbershopId: fiado.barbershopId,
      clientId: fiado.clientId ?? undefined,
      sourceType: "FIADO",
      sourceId: fiado.id,
    });
    const skipped = result?.status === "SKIPPED";
    return {
      queued: !skipped,
      skipped,
      ...(result?.status ? { status: result.status } : {}),
    };
  }
}

// ─── Summary ──────────────────────────────────────────────────────────────────

@injectable()
export class GetFiadoSummaryUseCase {
  constructor(
    @inject("FiadoRepository")
    private fiadoRepository: IFiadoRepository
  ) {}

  async execute(
    barbershopId: string,
    requestingUser: { role: string; barbershopId?: string }
  ): Promise<IFiadoSummary> {
    if (requestingUser.role !== "MASTER_ADMIN" && barbershopId !== requestingUser.barbershopId) {
      throw new AppError("Acesso negado: você não pertence a este salão", 403);
    }

    return this.fiadoRepository.getSummary(barbershopId);
  }
}
