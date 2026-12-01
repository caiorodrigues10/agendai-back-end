import { inject, injectable } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import { getModuleLogger } from "@/shared/utils/logger";
import { IPrivateImageStorage } from "@/shared/container/providers/StorageProvider/IPrivateImageStorage";
import { IAppointmentRepository } from "@/modules/appointments/repositories/IAppointmentRepository";
import type { IReferenceImageRepository } from "../repositories/IReferenceImageRepository";
import type { IReferenceImageResponseDTO } from "../dtos/IReferenceImageDTO";
import { getReferenceImagesSettings } from "../config";

const logger = getModuleLogger("appointments:reference-images");

/**
 * Lista as imagens de referência de um agendamento.
 *
 * Quem pode chamar: staff do MESMO salão (o `tenantParamGuard` central já
 * exige `:barbershopId`; aqui o `:appointmentId` é conferido contra o
 * agendamento — IDOR bloqueado).
 *
 * Cada item recebe uma **URL assinada de curta duração** gerada na hora: o
 * banco não guarda URL e o link expira em minutos.
 */
@injectable()
export class ListAppointmentReferenceImagesUseCase {
  constructor(
    @inject("ReferenceImageRepository")
    private repository: IReferenceImageRepository,
    @inject("AppointmentRepository")
    private appointments: IAppointmentRepository,
    @inject("ReferenceImageStorage")
    private storage: IPrivateImageStorage
  ) {}

  async execute(
    appointmentId: string,
    requestingUser: { role: string; barbershopId?: string }
  ): Promise<IReferenceImageResponseDTO[]> {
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

    const records = await this.repository.listByAppointment(
      appointment.barbershopId,
      appointmentId
    );
    if (!records.length) return [];

    const ttl = getReferenceImagesSettings().signedUrlTtlSeconds;
    const urlExpiresAt = new Date(Date.now() + ttl * 1000);

    const images = await Promise.all(
      records.map(async (record) => {
        try {
          const url = await this.storage.createSignedImageUrl(
            record.publicId,
            ttl,
            record.format === "jpeg" ? "jpg" : record.format
          );
          return {
            id: record.id,
            appointmentId: record.appointmentId,
            caption: record.caption,
            width: record.width,
            height: record.height,
            bytes: record.bytes,
            format: record.format,
            status: record.status,
            createdAt: record.createdAt,
            url,
            urlExpiresAt,
          } satisfies IReferenceImageResponseDTO;
        } catch (err) {
          // Uma imagem quebrada não derruba a galeria inteira.
          logger.error(
            { err, imageId: record.id },
            "Falha ao gerar URL assinada da imagem de referência"
          );
          return null;
        }
      })
    );

    return images.filter((item): item is IReferenceImageResponseDTO => item !== null);
  }
}
