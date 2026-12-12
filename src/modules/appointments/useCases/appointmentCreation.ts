import { inject, injectable } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import { assertOperationEnabled } from "@/shared/utils/assertOperationEnabled";
import type { IClientPackageRepository } from "@/modules/packages/repositories/IClientPackageRepository";
import type { IAppointmentRepository } from "../repositories/IAppointmentRepository";
import type { ICreateAppointmentDTO, IAppointmentResponseDTO } from "../dtos/IAppointmentDTO";
import { assertAppointmentAccess, type AppointmentActor } from "../utils/appointmentAccess";
import { type AppointmentAtomicDeps, UNIT_TEST_ATOMIC_DEPS } from "./appointmentAtomic";
import { createAppointmentAtomic } from "./createAppointmentAtomic";

@injectable()
export class CreateAppointmentUseCase {
  constructor(
    @inject("AppointmentRepository")
    private repo: IAppointmentRepository,
    @inject("ClientPackageRepository")
    private packages?: IClientPackageRepository
  ) {}

  async execute(
    data: ICreateAppointmentDTO,
    requestingUser: AppointmentActor,
    deps?: AppointmentAtomicDeps
  ): Promise<IAppointmentResponseDTO> {
    assertAppointmentAccess(data.barbershopId, requestingUser);

    await assertOperationEnabled(data.barbershopId, 'appointments');

    // Débito de pacote FORA da transação só no caminho unitário (stub):
    // sem Postgres não existe tx. Em produção o débito acontece dentro de
    // createAppointmentAtomic via debitClientPackageInTx.
    if (data.clientPackageId && deps === UNIT_TEST_ATOMIC_DEPS && this.packages) {
      const pkg = await this.packages.findById(data.clientPackageId);
      if (!pkg) throw new AppError("Pacote do cliente não encontrado", 404);
      if (pkg.serviceId !== data.serviceId) {
        throw new AppError("Serviço não corresponde ao pacote", 400);
      }
      await this.packages.debitSessions(data.clientPackageId, 1);
      data = { ...data, clientId: data.clientId ?? pkg.clientId };
    }

    return createAppointmentAtomic(data, this.repo, deps);
  }
}

/** Agendamento público — sem autorização administrativa implícita. */
@injectable()
export class CreatePublicAppointmentUseCase {
  constructor(
    @inject("AppointmentRepository")
    private repo: IAppointmentRepository
  ) {}

  async execute(
    data: ICreateAppointmentDTO,
    deps?: AppointmentAtomicDeps
  ): Promise<IAppointmentResponseDTO> {
    if (!data.barbershopId) {
      throw new AppError("barbershopId é obrigatório", 400);
    }

    await assertOperationEnabled(data.barbershopId, 'appointments');

    const { clientPackageId: _ignored, clientId: _ignoredClient, ...publicData } = data;
    return createAppointmentAtomic(
      { ...publicData, barbershopId: data.barbershopId, source: "PUBLIC" },
      this.repo,
      deps
    );
  }
}
