import { inject, injectable } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import { prisma } from "@/libs/prismaClient";
import { IAppointmentRepository } from "@/modules/appointments/repositories/IAppointmentRepository";
import type { IReferenceImageRepository } from "../repositories/IReferenceImageRepository";
import { ReferenceImageDeletionService } from "../services/ReferenceImageDeletionService";

/**
 * Remove uma imagem de referência já anexada a um agendamento.
 *
 * Quem pode: **dono** do salão (ou MASTER_ADMIN). O staff vê a galeria, mas
 * a remoção é do dono — é dado de cliente (LGPD).
 */
@injectable()
export class DeleteReferenceImageUseCase {
  constructor(
    @inject("ReferenceImageRepository")
    private repository: IReferenceImageRepository,
    @inject("AppointmentRepository")
    private appointments: IAppointmentRepository,
    @inject(ReferenceImageDeletionService)
    private deletion: ReferenceImageDeletionService
  ) {}

  async execute(input: {
    appointmentId: string;
    imageId: string;
    requestingUser: { role: string; barbershopId?: string; id?: string };
  }): Promise<void> {
    const { appointmentId, imageId, requestingUser } = input;

    if (requestingUser.role !== "MASTER_ADMIN" && requestingUser.role !== "OWNER") {
      throw new AppError(
        "Apenas o dono do salão pode remover imagens de referência.",
        403,
        undefined,
        "REFERENCE_IMAGE_FORBIDDEN"
      );
    }

    const appointment = await this.appointments.findById(appointmentId);
    if (!appointment) {
      throw new AppError("Agendamento não encontrado", 404);
    }
    if (
      requestingUser.role !== "MASTER_ADMIN" &&
      appointment.barbershopId !== requestingUser.barbershopId
    ) {
      throw new AppError(
        "Acesso negado: você não pertence a este salão",
        403
      );
    }

    const record = await this.repository.findById(imageId);
    if (
      !record ||
      record.barbershopId !== appointment.barbershopId ||
      record.appointmentId !== appointmentId
    ) {
      throw new AppError(
        "Imagem de referência não encontrada.",
        404,
        undefined,
        "REFERENCE_IMAGE_NOT_FOUND"
      );
    }

    if (record.status === "DELETED") return; // idempotente

    await this.deletion.deleteAndMark(this.repository, record);

    // Auditoria (LGPD): a remoção de dado de cliente fica registrada.
    if (!requestingUser.id) return;
    await prisma.auditLog
      .create({
        data: {
          userId: requestingUser.id,
          action: "REFERENCE_IMAGE_DELETED",
          resource: "AppointmentReferenceImage",
          resourceId: record.id,
          details: JSON.stringify({
            appointmentId,
            barbershopId: appointment.barbershopId,
          }),
          barbershopId: appointment.barbershopId,
        },
      })
      .catch(() => {
        /* auditoria é best-effort: nunca derruba a remoção */
      });
  }
}
