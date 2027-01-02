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
  "amount" | "phone" | "subject" | "clientName" | "serviceName" | "staffName" | "date" | "time" | "paymentMethod"
  | "openingBalance" | "countedCash";

/** Metadados para transformar uma escolha numérica em entidade do comando. */
export type OwnerBotListSelection = {
  field: OwnerBotContinuationField;
  /** Campo de id preenchido com o item escolhido (quando aplicável). */
  idField?:
    "clientId" | "serviceId" | "staffId" | "fiadoId" | "appointmentId" | "waitlistId" | "productId";
};

/** Tipo de entrada de um campo genérico do fluxo. */
export type OwnerBotFieldInput = "AMOUNT" | "TEXT" | "DATE" | "TIME" | "LIST";

/**
 * Campo genérico coletado um por vez (mecanismo de continuação).
 * O prompt é curto e o limite vem do schema Zod do comando.
 */
export type OwnerBotFlowField = {
  /**
   * Chave do entity onde a resposta é guardada.
   *
   * ⚠️ Não use chaves já preenchidas por `buildEntities` a partir da frase
   * (`subject`, `amount`, `period`, `time`...): o valor já vem preenchido e
   * o campo nunca seria pedido. Prefira chaves próprias (`note`, `code`,
   * `reason`...).
   */
  key: string;
  /** Prompt curto exibido ao dono. */
  prompt: string;
  /** Tipo de entrada esperada. */
  input: OwnerBotFieldInput;
  /** Limite de caracteres (vem do schema Zod do comando). */
  maxLength?: number;
  /**
   * Próxima etapa do fluxo depois de preencher o campo.
   * Ausente = reexecuta o comando (`commandId`) para ele decidir o próximo passo.
   */
  nextStep?: OwnerBotFlowStep;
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
  | "ADDONS"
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

export type OwnerBotAddon = {
  addonId: string;
  name: string;
  unitPrice: number;
  durationMinutes: number;
};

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
  /** Campo genérico pendente (step === "FIELD"). */
  field?: OwnerBotFlowField;
  serviceId?: string;
  servicePrice?: number;
  /** Adicionais oferecidos e escolhidos no agendamento. */
  addonOptions?: OwnerBotAddon[];
  addons?: OwnerBotAddon[];
  /** Nome do serviço escolhido (usado no resumo da confirmação). */
  serviceName?: string;
  appointmentId?: string;
  /** Dia, hora e situação de cada agendamento quando a lista foi mostrada. */
  snapshots?: Record<string, string>;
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
  | "INTIMATIONS"
  | "AMBIGUOUS_ACTIONS"
  | "CANCEL_TARGETS"
  | "INVOICES"
  | "RESERVATIONS"
  | "PURCHASE_ORDERS"
  | "EQUIPMENT"
  | "PROMOTIONS"
  | "COMBOS"
  | "VOUCHERS"
  | "LOYALTY"
  | "CASHBACK"
  | "POSTS"
  | "NPS";

export type OwnerBotListItem = {
  id: string;
  label: string;
  /** Valor normalizado usado ao retomar o comando (ex.: nome sem preço). */
  value?: string;
};

/**
 * Como a lista numerada continua quando o dono responde com um número.
 *
 * - `COMMAND`: o `id` do item é o id de um comando do registry (ambiguidade
 *   de ação — ex.: "comprei" → despesa ou pedido de compra);
 * - `ENTITY`: o `id` do item é o id de um registro e o comando indicado em
 *   `commandId` recebe `entities[entityKey] = id` (alvo de cancelamento etc.).
 */
export type OwnerBotListResume =
  | { mode: "COMMAND" }
  | { mode: "ENTITY"; commandId: string; entityKey: string };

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
  /** Número extra aguardando "sim" para ser liberado. */
  pendingNumber?: { phone: string; barbershopId: string };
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
    /** Continuação da lista (ausente = comportamento legado por tipo). */
    resume?: OwnerBotListResume;
    /** Id estável da operação que originou a lista. */
    operationId?: string;
    /**
     * Frase original que gerou a lista: na continuação `COMMAND` as entidades
     * são reextraídas dela (o número da resposta não tem valor/objeto nenhum).
     */
    raw?: string;
    /** Entidades já extraídas, preservadas para a continuação da lista. */
    entities?: Record<string, unknown>;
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
  /** Quando a mensagem foi enviada; sem essa informação, quando chegou (ms). */
  receivedAt?: number;
  /** Telefone citado no texto, que chega mascarado na fila. */
  mentionedPhone?: string;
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
  /** Número de funcionário: só comandos de agenda. */
  staffOnly?: boolean;
  /** Permissões do usuário no momento do vínculo. */
  permissions?: string[];
};
