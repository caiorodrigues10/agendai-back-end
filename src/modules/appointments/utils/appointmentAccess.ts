import { AppError } from "@/shared/errors/AppError";
import type { IAppointmentRepository } from "../repositories/IAppointmentRepository";

export type AppointmentActor = { role: string; barbershopId?: string };

export function assertAppointmentAccess(barbershopId: string, actor: AppointmentActor): void {
  if (actor.role !== "MASTER_ADMIN" && barbershopId !== actor.barbershopId) {
    throw new AppError("Acesso negado: você não pertence a este salão", 403);
  }
}

export async function getAuthorizedAppointment(
  repo: IAppointmentRepository,
  id: string,
  actor: AppointmentActor,
) {
  const appointment = await repo.findById(id);
  if (!appointment) throw new AppError("Agendamento não encontrado", 404);
  assertAppointmentAccess(appointment.barbershopId, actor);
  return appointment;
}
