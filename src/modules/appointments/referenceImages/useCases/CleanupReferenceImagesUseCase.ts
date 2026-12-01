import { inject, injectable } from "tsyringe";
import { getModuleLogger } from "@/shared/utils/logger";
import { prisma } from "@/libs/prismaClient";
import type { IReferenceImageRepository } from "../repositories/IReferenceImageRepository";
import type { IReferenceImageRecord } from "../dtos/IReferenceImageDTO";
import { ReferenceImageDeletionService } from "../services/ReferenceImageDeletionService";
import { getReferenceImagesSettings } from "../config";

const logger = getModuleLogger("appointments:reference-images");

/** Quantidade máxima processada por categoria em uma execução do cron. */
const BATCH_SIZE = 100;

export interface ICleanupReferenceImagesResult {
  /** Órfãs (PENDING) cujo TTL venceu. */
  orphansDeleted: number;
  /** Anexadas em agendamentos cancelados. */
  cancelledDeleted: number;
  /** Anexadas que passaram do prazo de retenção. */
  retentionDeleted: number;
  /** Falhas de remoção (repetidas na próxima execução). */
  failed: number;
}

/**
 * Limpeza das imagens de referência (LGPD).
 *
 * Três gatilhos:
 *  1. **Órfã** — enviada mas nunca anexada (o cliente desistiu): expira em
 *     `REFERENCE_IMAGES_ORPHAN_TTL_HOURS` (padrão 24 h).
 *  2. **Cancelamento** — o agendamento foi cancelado: remove na hora.
 *  3. **Retenção** — atendimento concluído há N dias
 *     (`REFERENCE_IMAGES_RETENTION_DAYS`, padrão 90): remove.
 *
 * Idempotente: o storage trata 404 como OK e a linha fica `DELETED` (rastro).
 * Falha na remoção NÃO marca a linha → a próxima execução tenta de novo.
 */
@injectable()
export class CleanupReferenceImagesUseCase {
  constructor(
    @inject("ReferenceImageRepository")
    private repository: IReferenceImageRepository,
    @inject(ReferenceImageDeletionService)
    private deletion: ReferenceImageDeletionService
  ) {}

  async execute(now: Date = new Date()): Promise<ICleanupReferenceImagesResult> {
    const settings = getReferenceImagesSettings();

    const orphans = await this.repository.findExpiredOrphans(now, BATCH_SIZE);
    const cancelled = await this.repository.findAttachedToCancelled(BATCH_SIZE);
    const retention = await this.repository.findRetentionDue(
      now,
      settings.retentionDays,
      BATCH_SIZE
    );

    let failed = 0;

    const orphansDeleted = await this.process(orphans, "orphan", (count) => {
      failed += count;
    });
    const cancelledDeleted = await this.process(cancelled, "cancelled", (count) => {
      failed += count;
    });
    const retentionDeleted = await this.process(retention, "retention", (count) => {
      failed += count;
    });

    const total = orphansDeleted + cancelledDeleted + retentionDeleted;
    if (total || failed) {
      logger.info(
        { orphansDeleted, cancelledDeleted, retentionDeleted, failed },
        "Limpeza de imagens de referência concluída"
      );
    }

    if (total) {
      await this.audit(total);
    }

    return { orphansDeleted, cancelledDeleted, retentionDeleted, failed };
  }

  /** Processa um lote; devolve quantos foram removidos. */
  private async process(
    records: IReferenceImageRecord[],
    reason: "orphan" | "cancelled" | "retention",
    onFailure: (count: number) => void
  ): Promise<number> {
    let removed = 0;
    for (const record of records) {
      try {
        await this.deletion.deleteAndMark(this.repository, record);
        removed += 1;
      } catch (err) {
        onFailure(1);
        logger.error(
          { err, imageId: record.id, reason },
          "Falha ao limpar imagem de referência (será reprocessada)"
        );
      }
    }
    return removed;
  }

  /** Registro de auditoria da limpeza (best-effort). */
  private async audit(total: number): Promise<void> {
    try {
      await prisma.auditLog.create({
        data: {
          userId: CRON_AUDIT_USER_ID,
          action: "REFERENCE_IMAGES_CLEANUP",
          resource: "AppointmentReferenceImage",
          resourceId: null,
          details: JSON.stringify({ removed: total }),
          barbershopId: null,
        },
      });
    } catch {
      /* auditoria é best-effort */
    }
  }
}

/**
 * `AuditLog.userId` é obrigatório (UUID). O cron roda fora de uma sessão de
 * usuário, então usa um id técnico fixo — o mesmo padrão dos demais jobs do
 * repositório.
 */
const CRON_AUDIT_USER_ID = "00000000-0000-0000-0000-000000000000";
