import type { SortInput } from "@/shared/utils/pagination";
export type AppointmentStatus = "CONFIRMED" | "CANCELLED" | "COMPLETED" | "CHECKED_IN" | "NO_SHOW";

/** Origem do agendamento (espelha o enum `AppointmentSource` do Prisma). */
export type AppointmentSource = "APP" | "PUBLIC" | "WHATSAPP_OWNER_BOT";

/** Modalidade do atendimento (espelha o enum `AppointmentModality` do Prisma). */
export type AppointmentModality = "IN_PERSON" | "VIDEO" | "PHONE";

export interface ICreateAppointmentDTO {
  barbershopId: string;
  /**
   * Serviço avulso. Obrigatório quando a reserva **não** é de um combo.
   * O preço nunca vem do cliente — é calculado no servidor.
   */
  serviceId?: string;
  /**
   * Combo reservado (opcional). Quando presente, o servidor resolve os
   * serviços componentes, a duração (soma) e o profissional elegível.
   */
  comboId?: string | null;
  addonIds?: string[];
  /**
   * Cupom (promoção por código). O cliente envia **só o código** — o desconto
   * é recalculado no servidor.
   */
  couponCode?: string | null;
  staffId?: string | null;
  clientId?: string | null;
  clientPackageId?: string | null;
  customerName: string;
  /** Preenchido quando `customerName` é um dependente. */
  responsibleName?: string | null;
  /** Telefone do responsável, quando o dependente tem número próprio. */
  responsibleWhatsapp?: string | null;
  whatsapp: string;
  /** Formato ISO: "2026-06-20" */
  date: string;
  /** Formato "HH:MM": "10:30" */
  time: string;
  reservedProducts?: Array<{
    productId: string;
    quantity: number;
  }>;
  /** Pet escolhido (MVP petshop). O nome é resolvido pelo backend. */
  petId?: string | null;
  petName?: string | null;
  /**
   * Caso/processo escolhido (segmento LAW_FIRM). O apelido (`caseName`) é
   * resolvido pelo backend a partir do `caseId` — o cliente nunca informa o
   * snapshot. Dados de caso são internos: não vão para mensagens ao cliente,
   * perfil público ou assistente do WhatsApp.
   */
  caseId?: string | null;
  caseName?: string | null;
  /** Área de atuação (tag do escritório) que classifica o atendimento. */
  practiceArea?: string | null;
  /** Modalidade do atendimento: presencial, vídeo ou telefone. */
  modality?: AppointmentModality;
  /** Link da reunião online (opcional); entra no lembrete enviado ao cliente. */
  meetingLink?: string | null;
  /** Canal de origem — o assistente do dono no WhatsApp grava WHATSAPP_OWNER_BOT. */
  source?: AppointmentSource;
  /**
   * IDs das imagens de referência a vincular (opcional, ≤ 5).
   *
   * O servidor confere, antes de vincular: mesmo salão, status `PENDING`,
   * não expirada e posse (mesma sessão de upload OU mesmo telefone do
   * agendamento). Sem imagens o agendamento funciona normalmente.
   */
  referenceImageIds?: string[];
  /** Sessão de upload que prova a posse das imagens informadas. */
  referenceImageUploadSessionId?: string;
}

export interface IUpdateAppointmentDTO {
  staffId?: string | null;
  customerName?: string;
  whatsapp?: string;
  date?: string;
  time?: string;
  status?: AppointmentStatus;
  /** Reapontar o atendimento para outro caso do mesmo cliente. */
  caseId?: string | null;
  /** Snapshot do apelido do caso — resolvido no backend, nunca vem do cliente. */
  caseName?: string | null;
  /** Reclassificar o atendimento em outra área de atuação. */
  practiceArea?: string | null;
  modality?: AppointmentModality;
  meetingLink?: string | null;
}

export interface IAppointmentResponseDTO {
  id: string;
  barbershopId: string;
  barbershopName?: string | null;
  addons?: { name: string; quantity: number }[];
  serviceId: string;
  serviceName: string | null;
  serviceArea?: string | null;
  servicePrice: number | null;
  staffId: string | null;
  staffName: string | null;
  customerName: string;
  responsibleName?: string | null;
  whatsapp: string;
  date: Date;
  time: string;
  status: AppointmentStatus;
  /** Canal de origem do agendamento. */
  source?: AppointmentSource;
  /** Versão do link público de gerenciamento. */
  publicAccessVersion?: number;
  clientId?: string | null;
  clientPackageId?: string | null;
  petId?: string | null;
  petName?: string | null;
  /**
   * Caso/processo do atendimento (segmento LAW_FIRM). `caseName` é o snapshot
   * do apelido interno — dado interno, nunca enviado a mensagem do cliente.
   */
  caseId?: string | null;
  caseName?: string | null;
  practiceArea?: string | null;
  modality?: AppointmentModality;
  meetingLink?: string | null;
  /** Preenchido após o cron de lembrete diário enviar o WhatsApp */
  reminderSentAt?: Date | null;
  /**
   * Snapshot de preço (imutável). Null = agendamento legado, criado antes do
   * motor de preço.
   */
  listPrice?: number | null;
  /** Desconto total aplicado no momento da reserva. */
  discountAmount?: number | null;
  /** Total final (preço a pagar) no momento da reserva. */
  totalPrice?: number | null;
  /** Combo reservado (null = serviço avulso). */
  comboId?: string | null;
  /** Nome do combo no momento da reserva (snapshot). */
  comboName?: string | null;
  /** Promoção/cupom aplicado (null = sem promoção). */
  promotionId?: string | null;
  /** Nome da promoção no momento da reserva (snapshot). */
  promotionName?: string | null;
  /** Código do cupom no momento da reserva (snapshot). */
  promotionCode?: string | null;
  /**
   * Linhas do agendamento com o snapshot de preço (presente no detalhe).
   * `kind` = SERVICE | COMBO | COMPONENT (componente de um combo).
   */
  items?: Array<{
    id: string;
    kind: string;
    serviceId: string | null;
    comboId: string | null;
    name: string;
    unitListPrice: number;
    quantity: number;
    listPrice: number;
    discountAmount: number;
    finalPrice: number;
    durationMinutes: number;
    promotionId: string | null;
    promotionName: string | null;
    promotionCode: string | null;
    commissionPercent: number | null;
    commissionAmount: number | null;
  }>;
  createdAt: Date;
  updatedAt: Date;
  reservedProducts?: Array<{
    id: string;
    productId: string;
    productName: string;
    quantity: number;
    unitPrice: number;
    imageUrl?: string | null;
  }>;
  /**
   * Quantidade de imagens de referência ANEXADAS (status `ATTACHED`).
   *
   * Existe só para o indicador discreto no card da agenda do dono — a
   * listagem não carrega as imagens (nem as URLs assinadas) para não pesar
   * a query nem vazar dado sensível na listagem.
   */
  referenceImagesCount?: number;
}

/**
 * Slot OCUPADO retornado por GET /appointments/availability.
 * O front calcula os horários livres a partir desta lista
 * (ver `isSlotAvailable` em agendai/src/utils/schedulingUtils.ts).
 */
export interface IAvailabilitySlotDTO {
  time: string;
  staffId: string | null;
  durationMinutes: number;
}

export interface IListAppointmentsQuery {
  includeTotal?: boolean;
  page: number;
  limit: number;
  /** Filtrar por data específica (ISO "2026-06-20") */
  date?: string;
  /** Intervalo civil: início (inclusive) */
  from?: string;
  /** Intervalo civil: fim (inclusive) */
  to?: string;
  /** Filtrar por status — um valor ou uma lista */
  status?: AppointmentStatus[];
  /** Filtrar por funcionário */
  staffId?: string;
  /** Filtrar por serviço */
  serviceId?: string;
  /** Busca por nome do cliente ou whatsapp */
  search?: string;
  /** Ordenação por data (asc/desc) */
  sort?: SortInput;
}
