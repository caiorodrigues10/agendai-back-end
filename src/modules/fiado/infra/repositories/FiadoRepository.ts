import { prisma } from "@/libs/prismaClient";
import { rlsTransaction } from "@/libs/prismaExtensions";
import { AppError } from "@/shared/errors/AppError";
import { toSkipTake } from "@/shared/utils/pagination";
import { IFiadoRepository } from "../../repositories/IFiadoRepository";
import { buildFiadoListWhere, buildFiadoOrderBy } from "../../repositories/fiadoListWhere";
import {
  ICreateFiadoDTO,
  ICreateFiadoPaymentDTO,
  IUpdateFiadoDTO,
  IFiadoResponseDTO,
  IFiadoListQuery,
  IFiadoSummary,
  IFiadoPaymentResponseDTO,
  FiadoStatus,
} from "../../dtos/IFiadoDTO";
import { mapFiadoToDTO } from "./fiadoMapper";
import { recordLedgerEntry } from "@/modules/financial/ledger/financialLedger";

type FiadoSummaryRow = {
  totalDebtors: number;
  totalOriginal: number;
  totalPaid: number;
  totalPending: number;
  overdueCount: number;
  overdueAmount: number;
};

export class FiadoRepository implements IFiadoRepository {
  async create(data: ICreateFiadoDTO): Promise<IFiadoResponseDTO> {
    const record = await prisma.fiado.create({
      data: {
        barbershopId: data.barbershopId,
        customerName: data.customerName,
        whatsapp: data.whatsapp,
        clientId: data.clientId ?? null,
        description: data.description,
        originalAmount: data.amount,
        paidAmount: 0,
        status: "PENDING",
        dueDate: data.dueDate ?? null,
        notes: data.notes ?? null,
        createdById: data.createdById,
        origin: data.origin ?? "MANUAL",
        retailSaleId: data.retailSaleId ?? null,
      },
      include: { payments: true },
    });
    return mapFiadoToDTO(record);
  }

  async findById(id: string): Promise<IFiadoResponseDTO | null> {
    const record = await prisma.fiado.findUnique({
      where: { id },
      include: { payments: { orderBy: { createdAt: "asc" } } },
    });
    return record ? mapFiadoToDTO(record) : null;
  }

  async list(
    query: IFiadoListQuery & { barbershopId: string }
  ): Promise<{ data: IFiadoResponseDTO[]; total: number }> {
    const { skip, take } = toSkipTake(query.page, query.limit);

    const where = buildFiadoListWhere(query.barbershopId, query);
    const orderBy = buildFiadoOrderBy(query.sort);

    const [records, total] = await Promise.all([
      prisma.fiado.findMany({
        where,
        skip,
        take,
        orderBy,
        include: { payments: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
      }),
      prisma.fiado.count({ where }),
    ]);

    return { data: records.map(mapFiadoToDTO), total };
  }

  async update(id: string, data: IUpdateFiadoDTO): Promise<IFiadoResponseDTO> {
    if (data.amount !== undefined && data.amount <= 0) {
      throw new AppError("O valor deve ser maior que zero", 400);
    }

    const existing =
      data.amount !== undefined
        ? await prisma.fiado.findUnique({
            where: { id },
            select: { paidAmount: true, creditAdjustedAmount: true },
          })
        : null;
    if (existing && data.amount !== undefined) {
      const totalPaid = existing.paidAmount + (existing.creditAdjustedAmount ?? 0);
      if (data.amount < totalPaid) {
        throw new AppError("O valor total não pode ser menor que já foi pago/creditado", 400);
      }
    }

    const record = await prisma.fiado.update({
      where: { id },
      data: {
        ...(data.description !== undefined && { description: data.description }),
        ...(data.amount !== undefined && { originalAmount: data.amount }),
        ...(data.dueDate !== undefined && { dueDate: data.dueDate }),
        ...(data.notes !== undefined && { notes: data.notes }),
        ...(data.status !== undefined && { status: data.status }),
        ...(data.updatedById !== undefined && { updatedById: data.updatedById }),
      },
      include: { payments: { orderBy: { createdAt: "asc" } } },
    });
    return mapFiadoToDTO(record);
  }

  async delete(id: string): Promise<void> {
    const payments = await prisma.fiadoPayment.count({ where: { fiadoId: id } });
    if (payments > 0) {
      throw new AppError(
        "Não é possível excluir um fiado que já possui pagamentos registrados",
        400
      );
    }
    await prisma.fiado.delete({ where: { id } });
  }

  async addPayment(data: ICreateFiadoPaymentDTO): Promise<IFiadoPaymentResponseDTO> {
    // rlsTransaction garante atomicidade; o set_config abaixo mantém o GUC
    // explícito da barbearia operada (fiados tem RLS e o SELECT ... FOR UPDATE
    // precisa enxergar o tenant correto).
    return rlsTransaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_barbershop_id', ${data.barbershopId}, TRUE)`;

      const rows = await tx.$queryRaw<
        Array<{
          id: string;
          originalAmount: unknown;
          paidAmount: unknown;
          creditAdjustedAmount: unknown;
          status: string;
        }>
      >`
        SELECT id, "originalAmount", "paidAmount", "creditAdjustedAmount", status
        FROM fiados
        WHERE id = ${data.fiadoId}::uuid
        FOR UPDATE
      `;
      const fiado = rows[0];
      if (!fiado) throw new AppError("Fiado não encontrado", 404);

      const paymentId = data.idempotencyKey ? data.idempotencyKey : crypto.randomUUID();
      if (
        data.idempotencyKey &&
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          data.idempotencyKey
        )
      ) {
        throw new AppError("Chave de idempotência inválida", 400);
      }

      // A chave durável é o próprio id do pagamento. O retry encontra a linha
      // já persistida e devolve o mesmo resultado sem tocar no saldo do fiado
      // nem criar outro lançamento no ledger.
      const existingPayment = await tx.fiadoPayment.findUnique({
        where: { id: paymentId },
      });
      if (existingPayment) {
        if (
          existingPayment.fiadoId !== data.fiadoId ||
          Math.abs(Number(existingPayment.amount) - data.amount) > 0.001
        ) {
          throw new AppError("Chave de idempotência já usada para outro pagamento", 409);
        }
        return {
          id: existingPayment.id,
          fiadoId: existingPayment.fiadoId,
          amount: Number(existingPayment.amount),
          paymentMethod: existingPayment.paymentMethod,
          notes: existingPayment.notes,
          registeredById: existingPayment.registeredById,
          createdAt: existingPayment.createdAt,
        };
      }

      const status = fiado.status as FiadoStatus;
      if (status === "PAID" || status === "FORGIVEN") {
        throw new AppError("Este fiado já está encerrado.", 400);
      }

      const originalAmount = Number(fiado.originalAmount);
      const paidAmount = Number(fiado.paidAmount);
      const creditAdjustedAmount = Number(fiado.creditAdjustedAmount ?? 0);

      const remaining = originalAmount - paidAmount - creditAdjustedAmount;
      if (data.amount - remaining > 0.01) {
        throw new AppError("Valor do pagamento maior que o saldo devedor", 400);
      }

      const newPaidAmount = paidAmount + data.amount;
      const newStatus: FiadoStatus =
        newPaidAmount + creditAdjustedAmount >= originalAmount ? "PAID" : "PARTIAL";

      const createdAt = new Date();

      await tx.$executeRaw`
        INSERT INTO fiado_payments (id, "fiadoId", amount, "paymentMethod", notes, "registeredById", "createdAt")
        VALUES (${paymentId}::uuid, ${data.fiadoId}::uuid, ${data.amount}, ${data.paymentMethod ?? null}, ${data.notes ?? null}, ${data.registeredById}::uuid, ${createdAt})
      `;
      await tx.$executeRaw`
        UPDATE fiados
        SET "paidAmount" = ${newPaidAmount}, status = ${newStatus}::"FiadoStatus", "updatedAt" = ${createdAt}
        WHERE id = ${data.fiadoId}::uuid
      `;

      // Recebimento de fiado entra no caixa no MESMO instante do pagamento.
      await recordLedgerEntry(tx, {
        barbershopId: data.barbershopId,
        kind: "FIADO_PAYMENT",
        amount: data.amount,
        paymentMethod: data.paymentMethod ?? "CASH",
        sourceType: "FIADO_PAYMENT",
        sourceId: paymentId,
        relatedSourceId: data.fiadoId,
        occurredAt: createdAt,
        professionalId: data.registeredById,
        createdBy: data.registeredById,
        description: "Recebimento de fiado",
      });

      return {
        id: paymentId,
        fiadoId: data.fiadoId,
        amount: data.amount,
        paymentMethod: data.paymentMethod ?? null,
        notes: data.notes ?? null,
        registeredById: data.registeredById,
        createdAt,
      };
    });
  }

  async getSummary(barbershopId: string): Promise<IFiadoSummary> {
    const now = new Date();

    const rows = await prisma.$queryRaw<FiadoSummaryRow[]>`
      SELECT
        COUNT(*)::int AS "totalDebtors",
        COALESCE(SUM("originalAmount"::float8), 0) AS "totalOriginal",
        COALESCE(SUM("paidAmount"::float8), 0) AS "totalPaid",
        COALESCE(
          SUM(GREATEST(0::float8, "originalAmount"::float8 - "paidAmount"::float8 - COALESCE("creditAdjustedAmount"::float8, 0))),
          0
        ) AS "totalPending",
        (COUNT(*) FILTER (WHERE "dueDate" < ${now}))::int AS "overdueCount",
        COALESCE(
          SUM(
            CASE WHEN "dueDate" < ${now} THEN
              GREATEST(0::float8, "originalAmount"::float8 - "paidAmount"::float8 - COALESCE("creditAdjustedAmount"::float8, 0))
            END
          ),
          0
        ) AS "overdueAmount"
      FROM fiados
      WHERE "barbershopId" = ${barbershopId}::uuid
        AND status IN ('PENDING', 'PARTIAL')
    `;

    const summary = rows[0];

    return {
      totalDebtors: summary?.totalDebtors ?? 0,
      totalPending: summary?.totalPending ?? 0,
      totalOriginal: summary?.totalOriginal ?? 0,
      totalPaid: summary?.totalPaid ?? 0,
      overdueCount: summary?.overdueCount ?? 0,
      overdueAmount: summary?.overdueAmount ?? 0,
    };
  }
}
