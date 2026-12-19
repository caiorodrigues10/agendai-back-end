import type { BusinessSegment } from "@prisma/client";

/**
 * Tipos do assistente de WhatsApp do dono.
 *
 * O assistente conversa com o DONO do estabelecimento (não com o cliente
 * final). Ele executa as mesmas ações do app, sempre через os use cases
 * existentes — o bot nunca escreve direto no banco.
 */

export type OwnerBotIntentType =
  | "HELP"
  | "GREETING"
  | "LINK_CODE"
  | "UNLINK"
  | "SCHEDULE"
  | "AGENDA"
  | "CANCEL"
  | "RESCHEDULE"
  | "CHECK_IN"
  | "COMPLETE"
  | "NO_SHOW"
  | "WALK_IN"
  | "SWITCH_SHOP"
  | "CONFIRM"
  | "DENY"
  | "SELECT"
  | "UNKNOWN";

export type OwnerBotIntent =
  | { type: "HELP" }
  | { type: "GREETING" }
  | { type: "LINK_CODE"; code: string }
  | { type: "UNLINK" }
  | { type: "SCHEDULE" }
  | { type: "AGENDA" }
  | { type: "CANCEL" }
  | { type: "RESCHEDULE" }
  | { type: "CHECK_IN" }
  | { type: "COMPLETE" }
  | { type: "NO_SHOW" }
  | { type: "WALK_IN" }
  | { type: "SWITCH_SHOP" }
  | { type: "CONFIRM" }
  | { type: "DENY" }
  | { type: "SELECT"; index: number }
  | { type: "UNKNOWN" };

export type OwnerBotCapability =
  "SCHEDULE" | "AGENDA" | "CANCEL" | "RESCHEDULE" | "CHECK_IN" | "COMPLETE" | "NO_SHOW" | "WALK_IN";

export type OwnerBotSegmentProfile = {
  /** Ações que o assistente oferece neste segmento. */
  capabilities: OwnerBotCapability[];
  /** Linhas do card "O que posso fazer por aqui" (front + mensagem de ajuda). */
  highlights: string[];
  /** Ficha auxiliar pedida ao agendar (pet ou veículo). */
  auxiliaryProfile?: "pet" | "vehicle";
  /** Aviso obrigatório nos segmentos de saúde (não é prontuário). */
  complianceNote?: string;
};

/** Campos que podem ser continuados pelo fluxo genérico. */
export type OwnerBotContinuationField =
  "amount" | "phone" | "subject" | "clientName" | "serviceName" | "staffName" | "date" | "time";

/** Metadados para transformar uma escolha numérica em entidade do comando. */
export type OwnerBotListSelection = {
  field: OwnerBotContinuationField;
  /** Campo de id preenchido com o item escolhido (quando aplicável). */
  idField?:
    "clientId" | "serviceId" | "staffId" | "fiadoId" | "appointmentId" | "waitlistId" | "productId";
};

export type OwnerBotFlowKind =
  | "SCHEDULE"
  | "CANCEL"
  | "RESCHEDULE"
  | "CHECK_IN"
  | "COMPLETE"
  | "NO_SHOW"
  | "WALK_IN"
  | "UNLINK"
  | "WAITLIST_OFFER"
  | "WAITLIST_REMOVE"
  | "CLIENT_MESSAGE"
  | "REMINDER"
  | "COMMAND";

export type OwnerBotFlowStep =
  | "APPOINTMENT"
  | "SERVICE"
  | "DATE"
  | "TIME"
  | "CLIENT_NAME"
  | "CLIENT_PHONE"
  | "CONFIRM"
  | "AMOUNT"
  | "PAYMENT"
  | "TEXT"
  | "WAITLIST_DATE"
  | "WAITLIST_TIME"
  | "WAITLIST_CONFIRM"
  | "CLIENT_MESSAGE_TEXT"
  | "REMINDER_CONFIRM"
  | "FIELD"
  | "SELECT";

export type OwnerBotFlow = {
  kind: OwnerBotFlowKind;
  step: OwnerBotFlowStep;
  /** Comando do registry que originou o fluxo (para reexecutar após confirmar). */
  commandId?: string;
  /** Entidades extraídas do pedido (reaproveitadas na confirmação). */
  entities?: Record<string, unknown>;
  /** Classe de risco do comando pendente de confirmação. */
  riskClass?: "READ" | "WRITE" | "SENSITIVE";
  /** Id único da operação pendente: consumido uma só vez na confirmação. */
  operationId?: string;
  /** Campo genérico aguardando uma resposta do dono. */
  pendingField?: OwnerBotContinuationField;
  /** Pergunta exibida para o campo genérico. */
  prompt?: string;
  /** Resumo exibido na confirmação. */
  confirmationSummary?: string;
  /** Exige a palavra CONFIRMAR mesmo quando o risco não é SENSITIVE. */
  confirmationStrong?: boolean;
  serviceId?: string;
  /** Nome do serviço escolhido (usado no resumo da confirmação). */
  serviceName?: string;
  appointmentId?: string;
  date?: string;
  time?: string;
  clientName?: string;
  clientPhone?: string;
  /** Cliente alvo de mensagem/lembrete (fluxo CLIENT_MESSAGE). */
  clientId?: string;
  auxiliaryValue?: string;
  /** Texto do resumo exibido na confirmação. */
  summary?: string;
};

export type OwnerBotListKind =
  | "SERVICES"
  | "APPOINTMENTS"
  | "SHOPS"
  | "STAFF"
  | "QUEUE"
  | "WAITLIST"
  | "CLIENTS"
  | "COMMANDS"
  | "EXPENSES"
  | "FIADOS"
  | "PRODUCTS"
  | "DEADLINES"
  | "TASKS"
  | "INTIMATIONS";

export type OwnerBotListItem = {
  id: string;
  label: string;
  /** Valor normalizado usado ao retomar o comando (ex.: nome sem preço). */
  value?: string;
};

export type OwnerBotPendingMediaImport = {
  messageId: string;
  media: {
    type: "image" | "document" | "audio" | "video";
    mimetype?: string;
    fileName?: string;
    fileLength?: number;
  };
  retryCount: number;
  createdAt: number;
};

export type OwnerBotConversationState = {
  /** Importação de mídia pendente de escolha de salão. */
  pendingMediaImport?: OwnerBotPendingMediaImport;
  /** Unidade ativa no contexto (multi-unidade). */
  activeShopId?: string;
  /** Fluxo em andamento (multi-step). */
  flow?: OwnerBotFlow;
  /** Id estável da operação atual, preservado entre campos e listas. */
  operationId?: string;
  /** Comando que originou a operação atual. */
  operationCommandId?: string;
  /** O pedido inicial da operação já consumiu uma cota de escrita. */
  operationWriteCounted?: boolean;
  /** Lista exibida — resolve a escolha por número. */
  lastList?: {
    kind: OwnerBotListKind;
    items: OwnerBotListItem[];
    selection?: OwnerBotListSelection;
    /** Finalidade da lista; omitida significa lista informativa legada. */
    purpose?: "CATEGORY_MENU" | "COMMAND_DISAMBIGUATION" | "ENTITY_SELECTION";
  };
  /** Comando e entidades guardados enquanto o dono escolhe uma alternativa. */
  pendingDisambiguation?: {
    commandId: string;
    entities: Record<string, unknown>;
  };
  /** Última ação de escrita desfezível (janela de 2 minutos). */
  undo?: { logId?: string; commandId: string; affectedIds: string[]; at: number };
  /** Memória curta de contexto (30 min): último comando e entidades. */
  memory?: {
    commandId: string;
    entities: Record<string, unknown>;
    at: number;
    barbershopId?: string;
  };
  /** Texto que disparou a escolha de unidade — repetido após a seleção. */
  pendingReplayText?: string;
  updatedAt: number;
};

export type OwnerBotIncomingMessage = {
  /** Id da mensagem na Evolution (chave de idempotência). */
  messageId: string;
  phone: string;
  text: string;
  /** Instância que recebeu a mensagem (instância da plataforma). */
  instanceName?: string;
  /** Mídia recebida (imagem/documento) — importação via WhatsApp. */
  media?: {
    type: "image" | "document" | "audio" | "video";
    mimetype?: string;
    fileName?: string;
  };
  /** remoteJid original (para download de mídia). */
  remoteJid?: string;
};

export type OwnerBotLinkContext = {
  linkId: string;
  userId: string;
  barbershopId: string;
  barbershopName: string;
  normalizedPhone: string;
  segment: BusinessSegment;
  ownerName: string;
  /** Papel atual do usuário no vínculo. */
  role: string;
  /** Fuso do estabelecimento (todos os "hoje"/períodos nascem dele). */
  timezone: string;
  /** Permissões do usuário no momento do vínculo. */
  permissions?: string[];
};
