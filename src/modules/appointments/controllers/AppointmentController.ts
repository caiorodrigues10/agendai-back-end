import { z } from "zod";
import { appointmentQueriesRepository } from "../infra/persistence/appointmentQueriesRepository";
import { resolveOwnerBotPhone } from "@/modules/whatsappOwnerBot/botPhone";
import { FastifyRequest, FastifyReply } from "fastify";
import { container } from "tsyringe";
import { ZodError } from "zod";
import { AppError } from "@/shared/errors/AppError";
import { buildPaginationMeta } from "@/shared/utils/pagination";
import { resolveBarbershopId } from "@/shared/utils/barbershopScope";
import { appErrorFromZod } from "@/shared/utils/zodValidation";
import {
  createAppointmentSchema,
  updateAppointmentSchema,
  listAppointmentsQuerySchema,
  availabilityQuerySchema,
  cancelAppointmentSchema,
} from "../schemas/appointmentSchemas";
import {
  CreateAppointmentUseCase,
  CreatePublicAppointmentUseCase,
  GetAppointmentUseCase,
  ListAppointmentsUseCase,
  UpdateAppointmentUseCase,
  CancelAppointmentUseCase,
  GetAvailabilityUseCase,
  GetAvailableSlotsUseCase,
} from "../useCases/appointmentUseCases";
import { slotsQuerySchema, rescheduleSlotsQuerySchema } from "../schemas/appointmentSchemas";
import { getClientChangePolicy } from "../services/clientChangePolicy";
import { PublicAppointmentManagementUseCase } from "../useCases/publicManagement/PublicAppointmentManagementUseCase";
import { createPublicAppointmentToken } from "../services/publicAppointmentToken";

export class AppointmentController {
  async create(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const user = request.user!;
    const body = createAppointmentSchema.parse(request.body);

    const barbershopId =
      user.role === "MASTER_ADMIN"
        ? (body as { barbershopId?: string }).barbershopId
        : user.barbershopId;

    if (!barbershopId) throw new AppError("barbershopId é obrigatório", 400);

    const useCase = container.resolve(CreateAppointmentUseCase);
    const appointment = await useCase.execute({ ...body, barbershopId }, user);

    reply.status(201).send({ success: true, data: appointment });
  }

  async get(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { id } = request.params as { id: string };
    const useCase = container.resolve(GetAppointmentUseCase);
    const appointment = await useCase.execute(id, request.user!);
    reply.send({ success: true, data: appointment });
  }

  async list(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const user = request.user!;
    const query = listAppointmentsQuerySchema.parse(request.query);

    const barbershopId = resolveBarbershopId(
      user,
      (request.query as { barbershopId?: string }).barbershopId ?? null
    );

    const useCase = container.resolve(ListAppointmentsUseCase);
    const result = await useCase.execute(barbershopId, query, user);

    reply.send({
      success: true,
      data: result.data,
      ...(query.includeTotal === false
        ? {}
        : {
            meta: buildPaginationMeta(result.total, query.page, query.limit),
          }),
    });
  }

  async update(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { id } = request.params as { id: string };
    const data = updateAppointmentSchema.parse(request.body);
    const useCase = container.resolve(UpdateAppointmentUseCase);
    const appointment = await useCase.execute(id, data, request.user!);
    reply.send({ success: true, data: appointment });
  }

  /** Rota pública — retorna array de slots ocupados (formato esperado pelo front). */
  async availability(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    let query: { barbershopId: string; date: string; staffId?: string };
    try {
      query = availabilityQuerySchema.parse(request.query);
    } catch (error) {
      if (error instanceof ZodError) {
        throw appErrorFromZod(
          error,
          "Parâmetros inválidos: informe barbershopId e date (YYYY-MM-DD)"
        );
      }
      throw error;
    }
    const useCase = container.resolve(GetAvailabilityUseCase);
    const slots = await useCase.execute(query.barbershopId, query.date, query.staffId);
    reply.send(slots);
  }

  /** Rota pública — adicionais liberados online, por serviço. */
  async publicAddons(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId } = z.object({ barbershopId: z.string().uuid() }).parse(request.query);
    const data = await appointmentQueriesRepository.listServiceAddons(barbershopId);
    reply.send({ success: true, data: data.map(({ commissionable: _c, ...addon }) => addon) });
  }

  async slots(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    let query: { barbershopId: string; date: string; serviceId: string; staffId?: string; addonIds?: string[] };
    try {
      query = slotsQuerySchema.parse(request.query);
    } catch (error) {
      if (error instanceof ZodError) {
        throw appErrorFromZod(
          error,
          "Parâmetros inválidos: informe barbershopId, serviceId e date (YYYY-MM-DD)"
        );
      }
      throw error;
    }
    const slots = await new GetAvailableSlotsUseCase().execute(
      query.barbershopId,
      query.serviceId,
      query.date,
      query.staffId,
      { addonIds: query.addonIds }
    );
    reply.send({ success: true, data: slots });
  }

  /** Horários livres para a equipe remarcar um agendamento. */
  async rescheduleSlots(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { id } = request.params as { id: string };
    const query = rescheduleSlotsQuerySchema.parse(request.query);
    const appointment = await container.resolve(GetAppointmentUseCase).execute(id, request.user!);
    const slots = await new GetAvailableSlotsUseCase().execute(
      appointment.barbershopId,
      appointment.serviceId,
      query.date,
      query.staffId,
      {
        excludeAppointmentId: appointment.id,
        internal: true,
        bookedComboId: appointment.comboId ?? undefined,
      }
    );
    reply.send({ success: true, data: slots });
  }

  /** Horários livres para o cliente remarcar (sessão do link de gerenciamento). */
  async publicRescheduleSlots(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const session = request.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!session)
      throw new AppError("Sessão pública ausente", 401, undefined, "INVALID_APPOINTMENT_TOKEN");
    const query = rescheduleSlotsQuerySchema.parse(request.query);
    const appointment = await new PublicAppointmentManagementUseCase().get(session);
    const slots = await new GetAvailableSlotsUseCase().execute(
      appointment.barbershopId,
      appointment.serviceId,
      query.date,
      appointment.staffId ?? undefined,
      { excludeAppointmentId: appointment.id, bookedComboId: appointment.comboId ?? undefined }
    );
    reply.send({ success: true, data: slots });
  }

  async cancel(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { id } = request.params as { id: string };
    const useCase = container.resolve(CancelAppointmentUseCase);
    // Cancelamento feito pelo painel: o cliente é avisado por WhatsApp.
    await useCase.execute(id, request.user!, undefined, { notifyClient: true });
    reply.status(204).send();
  }

  /** Novo cancelamento com motivo opcional (POST /api/appointments/:id/cancel). */
  async cancelWithReason(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { id } = request.params as { id: string };
    const body = cancelAppointmentSchema.parse(request.body);
    const useCase = container.resolve(CancelAppointmentUseCase);
    // Cancelamento feito pelo painel: o cliente é avisado por WhatsApp.
    await useCase.execute(id, request.user!, body.reason ?? undefined, {
      notifyClient: true,
    });
    reply.status(204).send();
  }

  /** Rota pública — cria agendamento sem login e sem privilégio admin implícito. */
  async createPublic(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const body = createAppointmentSchema.parse(request.body);
    if (!body.barbershopId) throw new AppError("barbershopId é obrigatório", 400);
    const useCase = container.resolve(CreatePublicAppointmentUseCase);
    const appointment = await useCase.execute({
      ...body,
      barbershopId: body.barbershopId,
    });
    // Dados de caso/processo são internos: nunca voltam para o cliente.
    const {
      caseId: _caseId,
      caseName: _caseName,
      practiceArea: _practiceArea,
      ...publicAppointment
    } = appointment;
    reply.status(201).send({
      success: true,
      data: {
        ...publicAppointment,
        manageToken: createPublicAppointmentToken(appointment.id, appointment.barbershopId, 1),
      },
    });
  }

  async publicSession(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { token } = request.body as { token?: string };
    if (!token || token.length > 4096)
      throw new AppError(
        "Link de agendamento inválido ou expirado",
        401,
        undefined,
        "INVALID_APPOINTMENT_TOKEN"
      );
    const result = await new PublicAppointmentManagementUseCase().exchange(token);
    // Número que mandou o link, para o celular voltar à conversa.
    const whatsappPhone = await resolveOwnerBotPhone();
    const changes = await getClientChangePolicy(result.appointment.barbershopId);
    reply.send({ success: true, data: { ...result, whatsappPhone, changes } });
  }

  async publicManage(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const session = request.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!session)
      throw new AppError("Sessão pública ausente", 401, undefined, "INVALID_APPOINTMENT_TOKEN");
    const appointment = await new PublicAppointmentManagementUseCase().get(session);
    reply.send({ success: true, data: appointment });
  }

  async publicCancel(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const session = request.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!session)
      throw new AppError("Sessão pública ausente", 401, undefined, "INVALID_APPOINTMENT_TOKEN");
    const body = (request.body ?? {}) as { reason?: string };
    const appointment = await new PublicAppointmentManagementUseCase().cancel(session, body.reason);
    reply.send({ success: true, data: appointment });
  }

  async publicReschedule(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const session = request.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!session)
      throw new AppError("Sessão pública ausente", 401, undefined, "INVALID_APPOINTMENT_TOKEN");
    const body = request.body as { date?: string; time?: string };
    if (!body?.date || !body?.time) throw new AppError("Informe a nova data e horário", 400);
    const result = await new PublicAppointmentManagementUseCase().reschedule(
      session,
      body.date,
      body.time
    );
    reply.send({ success: true, data: result });
  }
}
