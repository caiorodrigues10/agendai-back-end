import { z } from "zod";
import { isValidDate, isNotPast, isWithinHorizon } from "@/shared/utils/dateUtils";
import {
  paginationQuerySchema as basePaginationQuerySchema,
  sortSchema,
} from "@/shared/utils/pagination";

const timeRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;

const phoneBR = z
  .string()
  .transform((v) => v.replace(/\D/g, ""))
  .refine((v) => v.length >= 10 && v.length <= 11, {
    message: "WhatsApp inválido (DDD + número com 8 ou 9 dígitos)",
  });

const dateField = z
  .string()
  .refine((v) => isValidDate(v), { message: "Data inválida (use YYYY-MM-DD)" })
  .refine((v) => isNotPast(v), { message: "Data não pode ser no passado" })
  .refine((v) => isWithinHorizon(v), { message: "Data muito distante (máximo 60 dias)" });

const timeField = z
  .string()
  .regex(timeRegex, "Hora deve ser no formato HH:MM");

const reservedProductSchema = z.object({
  productId: z.string().uuid("productId invÃ¡lido"),
  quantity: z.coerce.number().int().min(1).max(10),
});

export const createAppointmentSchema = z
  .object({
    barbershopId: z.string().uuid("barbershopId inválido"),
    serviceId: z.string().uuid("serviceId inválido").optional(),
    /** Combo reservado — o servidor resolve serviços, duração e preço. */
    comboId: z.string().uuid("comboId inválido").optional().nullable(),
    /** Cupom (promoção por código). O preço é sempre calculado no servidor. */
    /** Adicionais do serviço — preço e duração são resolvidos no servidor. */
    addonIds: z.array(z.string().uuid("adicional inválido")).max(10).optional(),
    couponCode: z.string().trim().min(1).max(30).optional().nullable(),
    staffId: z.string().uuid("staffId inválido").optional().nullable(),
    customerName: z.string().min(2, "Nome obrigatório").max(200),
    /** Responsável, quando o atendimento é para um dependente. */
    responsibleName: z.string().min(2).max(200).optional().nullable(),
    responsibleWhatsapp: phoneBR.optional().nullable(),
    whatsapp: phoneBR,
    date: dateField,
    time: timeField,
    clientId: z.string().uuid().optional().nullable(),
    clientPackageId: z.string().uuid().optional().nullable(),
    /** Pet escolhido (MVP petshop). O nome é resolvido no backend. */
    petId: z.string().uuid().optional().nullable(),
    /** Caso/processo escolhido (LAW_FIRM). O apelido é resolvido no backend. */
    caseId: z.string().uuid().optional().nullable(),
    /** Área de atuação (tag do escritório) que classifica o atendimento. */
    practiceArea: z.string().min(1).max(80).optional().nullable(),
    /** Modalidade do atendimento: presencial, vídeo ou telefone. */
    modality: z.enum(["IN_PERSON", "VIDEO", "PHONE"]).optional(),
    /** Link da reunião online (opcional). Entra no lembrete enviado ao cliente. */
    meetingLink: z.string().url("Link da reunião inválido").max(500).optional().nullable(),
    reservedProducts: z.array(reservedProductSchema).max(10).optional(),
    /**
     * Imagens de referência anexadas (opcional). IDs são os que o upload
     * devolveu — o servidor confere salão, status PENDING e posse (mesma
     * sessão de upload ou mesmo telefone) antes de vincular.
     */
    referenceImageIds: z
      .array(z.string().uuid("referenceImageIds inválido"))
      .max(5, "No máximo 5 imagens de referência")
      .optional(),
    /** Sessão de upload que prova a posse das imagens informadas. */
    referenceImageUploadSessionId: z.string().uuid().optional(),
  })
  .refine((data) => Boolean(data.serviceId || data.comboId), {
    message: "Escolha um serviço ou um combo",
    path: ["serviceId"],
  });

export const updateAppointmentSchema = z.object({
  staffId: z.string().uuid().optional().nullable(),
  customerName: z.string().min(2).max(200).optional(),
  whatsapp: phoneBR.optional(),
  date: dateField.optional(),
  time: timeField.optional(),
  status: z.enum(["CONFIRMED", "CANCELLED", "COMPLETED", "CHECKED_IN", "NO_SHOW"]).optional(),
  /** Reapontar o atendimento para outro caso do mesmo cliente. */
  caseId: z.string().uuid().optional().nullable(),
  /** Reclassificar o atendimento em outra área de atuação. */
  practiceArea: z.string().min(1).max(80).optional().nullable(),
  modality: z.enum(["IN_PERSON", "VIDEO", "PHONE"]).optional(),
  meetingLink: z.string().url("Link da reunião inválido").max(500).optional().nullable(),
});

export const availabilityQuerySchema = z.object({
  barbershopId: z.string().uuid("barbershopId inválido"),
  date: dateField,
  staffId: z.string().uuid("staffId inválido").optional(),
});

export const slotsQuerySchema = availabilityQuerySchema.extend({
  serviceId: z.string().uuid("serviceId inválido"),
  /** Adicionais escolhidos, separados por vírgula. */
  addonIds: z
    .string()
    .transform((value) => value.split(",").filter(Boolean))
    .pipe(z.array(z.string().uuid()).max(10))
    .optional(),
});

export const rescheduleSlotsQuerySchema = z.object({
  date: dateField,
  staffId: z.string().uuid("staffId inválido").optional(),
});

/** Valores aceitos no filtro de status (enum `AppointmentStatus` do schema.prisma). */
export const APPOINTMENT_STATUS_VALUES = [
  "CONFIRMED",
  "CANCELLED",
  "COMPLETED",
  "CHECKED_IN",
  "NO_SHOW",
] as const;

/** Máximo de status aceitos em uma mesma listagem. */
export const MAX_APPOINTMENT_STATUS_FILTER = 5;

/**
 * Filtro de status que aceita **um** valor (como antes) ou uma lista
 * separada por vírgula: `status=CONFIRMED,COMPLETED`.
 *
 * Lista vazia (`status=` ou `status=,,`) e valor fora do enum são 400.
 */
const appointmentStatusListSchema = z
  .string()
  .transform((value, ctx) => {
    const parts = value
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);

    if (parts.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Lista de status vazia",
        path: ["status"],
      });
      return z.NEVER;
    }
    return parts;
  })
  .pipe(
    z
      .array(z.enum(APPOINTMENT_STATUS_VALUES))
      .max(
        MAX_APPOINTMENT_STATUS_FILTER,
        `No máximo ${MAX_APPOINTMENT_STATUS_FILTER} status por listagem`
      )
  )
  .optional();

export const listAppointmentsQuerySchema = basePaginationQuerySchema({
  defaultLimit: 20,
  maxLimit: 100,
})
  .extend({
    includeTotal: z
      .enum(["true", "false"])
      .optional()
      .transform((v) => v !== "false"),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    /** Intervalo civil (YYYY-MM-DD). `date` tem precedência quando presente. */
    from: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    to: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    /** Um status ou uma lista (`CONFIRMED,COMPLETED`). */
    status: appointmentStatusListSchema,
    staffId: z.string().uuid().optional(),
    /** Serviço do agendamento. */
    serviceId: z.string().uuid().optional(),
    search: z.string().max(100).optional(),
    /** Ordenação por data (asc/desc); horário acompanha na mesma direção. */
    sort: sortSchema(["date"]),
  })
  .refine((v) => !(v.from && v.to && v.from > v.to), {
    message: "`from` não pode ser depois de `to`",
    path: ["from"],
  });

/** Schema para cancelamento com motivo opcional (painel do dono/equipe). */
export const cancelAppointmentSchema = z.object({
  reason: z
    .string()
    .trim()
    .max(300, "Motivo deve ter no máximo 300 caracteres")
    .optional()
    .nullable(),
});

export type CancelAppointmentInput = z.infer<typeof cancelAppointmentSchema>;

export type CreateAppointmentInput = z.infer<typeof createAppointmentSchema>;
export type UpdateAppointmentInput = z.infer<typeof updateAppointmentSchema>;
