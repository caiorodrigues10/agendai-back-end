import type { BusinessSegment } from "@prisma/client";
import type { EmployeePermission } from "@/modules/users/dtos/IUserResponseDTO";
import type { OwnerBotActions, OwnerBotActor } from "../ownerBotActions";
import type {
  OwnerBotConversationState,
  OwnerBotContinuationField,
  OwnerBotFlow,
  OwnerBotLinkContext,
  OwnerBotListItem,
  OwnerBotListKind,
  OwnerBotListResume,
  OwnerBotListSelection,
} from "../types";
import type { OwnerBotPreferences } from "../ownerBotPreferences";

/**
 * Tipos do registry de comandos do assistente.
 *
 * Cada comando é uma entrada tipada: categoria, classe de risco, segmentos
 * em que aparece, gatilhos de linguagem natural e um handler fino que chama
 * os use cases do app. Nenhum comando escreve direto no banco.
 */

/** Classe de risco — define como o assistente pede confirmação. */
export type OwnerBotRiskClass = "READ" | "WRITE" | "SENSITIVE";

/** Capacidade de runtime que pode esconder um comando do bot. */
export type OwnerBotCommandFeature = "POSTS";

/** Capacidades de runtime disponíveis no momento da conversa. */
export type OwnerBotRuntimeCapabilities = {
  postsEnabled?: boolean;
};

/** Regras adicionais de acesso para um comando do assistente. */
export type OwnerBotCommandAccess = {
  /** Exige plano com dashboard/relatórios. */
  dashboard?: boolean;
  /** Exige catálogo/estoque de produtos. */
  productsInventory?: boolean;
  /** Não pode ser usado em segmentos com publicidade restrita. */
  advertising?: boolean;
  /** Permissão funcional quando o ator não é OWNER/MASTER_ADMIN. */
  permissions?: EmployeePermission[];
  /** Passa pelo limite de uma campanha por dia. */
  campaign?: boolean;
  /** Exige a instância de WhatsApp do estabelecimento conectada. */
  send?: boolean;
};

export type OwnerBotCommandCategory =
  | "AGENDA"
  | "CLIENTES"
  | "PROCESSOS"
  | "FINANCEIRO"
  | "EQUIPE"
  | "ESTOQUE"
  | "SERVICOS"
  | "MARKETING"
  | "OPERACAO"
  | "CONTA";

export type OwnerBotPeriodKind = "day" | "week" | "month" | "range";

export type OwnerBotPeriod = {
  kind: OwnerBotPeriodKind;
  /** Rótulo para a resposta ("hoje", "semana passada", "outubro/2026"). */
  label: string;
  from: Date;
  to: Date;
  /** Chave YYYY-MM quando o período é mensal. */
  monthKey?: string;
};

/** Entidades extraídas da mensagem do dono. */
export type OwnerBotEntities = {
  amount?: number;
  /** Telefone citado pelo dono (já normalizado quando possível). */
  phone?: string;
  period?: OwnerBotPeriod;
  date?: string;
  time?: string;
  clientName?: string;
  clientId?: string;
  serviceId?: string;
  serviceName?: string;
  staffId?: string;
  staffName?: string;
  /** Texto livre do pedido (ex.: "produto", "clientes sumidos"). */
  subject?: string;
  /** Fiado selecionado pela lista numérica. */
  fiadoId?: string;
  /** Horário selecionado pela lista numérica. */
  appointmentId?: string;
  /** Entrada da lista de espera selecionada pela lista numérica. */
  waitlistId?: string;
  /** Produto selecionado pela lista numérica. */
  productId?: string;
  /** Campos preenchidos explicitamente em uma etapa de continuação. */
  collectedFields?: OwnerBotContinuationField[];
  /**
   * Campos genéricos e chaves dinâmicas (ex.: `invoiceId` escolhido pela
   * lista numérica). Chaves já tipadas acima continuam com o próprio tipo.
   */
  [fieldKey: string]: unknown;
  /** Mensagem original normalizada. */
  raw: string;
};

export type OwnerBotCommandContext = {
  link: OwnerBotLinkContext;
  actor: OwnerBotActor;
  segment: BusinessSegment;
  labels: {
    client: string;
    clientPlural: string;
    service: string;
    servicePlural: string;
    professional: string;
    professionalPlural: string;
    queue: string;
    staff: string;
    appointment: string;
    shopNoun: string;
    /** Unidade do ticket do segmento ("atendimento", "sessão", "aula"...). */
    ticketUnit: string;
  };
  /** Unidades (estabelecimentos) vinculadas ao dono. */
  linkedShops: Array<{ id: string; name: string }>;
  /** Mensagem original (normalizada) do dono. */
  raw: string;
  /** Registry de comandos (usado pelo menu e pela ajuda). */
  commands: OwnerBotCommand[];
  actions: OwnerBotActions;
  preferences: OwnerBotPreferences;
  state: OwnerBotConversationState;
  now: Date;
  timezone: string;
  /** Períodos prontos (dia, semana e mês) no fuso do salão. */
  periods: {
    day: OwnerBotPeriod;
    week: OwnerBotPeriod;
    month: OwnerBotPeriod;
  };
  /** true quando o dono já confirmou a ação (2ª execução do comando). */
  confirmed: boolean;
  /** Id estável da operação atual; não muda entre coleta e confirmação. */
  operationId: string;
  /** Capabilities de runtime consultadas no início desta operação. */
  runtimeCapabilities: OwnerBotRuntimeCapabilities;
};

export type OwnerBotWriteConfirmation = {
  /** Texto legado, mantido para compatibilidade com os comandos existentes. */
  summary: string;
  /** Parte estruturada exibida no resumo canônico. */
  registro?: string;
  valor?: string;
  destinatario?: string;
  /** Exige a palavra CONFIRMAR, mesmo quando o risco não é SENSITIVE. */
  strong?: boolean;
};

export type OwnerBotCommandOutcome = {
  text: string;
  /** Lista exibida (para escolha por número). */
  list?: {
    kind: OwnerBotListKind;
    items: OwnerBotListItem[];
    /** Continuação: o que fazer quando o dono responde com um número. */
    resume?: OwnerBotListResume;
    /** Id estável da operação que originou a lista. */
    operationId?: string;
    /** Frase original que originou a lista. */
    raw?: string;
    /** Entidades já extraídas, preservadas para a continuação da lista. */
    entities?: Record<string, unknown>;
    /** Metadados que transformam a escolha em entidade do comando. */
    selection?: OwnerBotListSelection;
    /** Finalidade da lista quando ela não é informativa. */
    purpose?: "CATEGORY_MENU" | "COMMAND_DISAMBIGUATION" | "ENTITY_SELECTION";
  };
  /** Sugestões curtas para o próximo passo. */
  suggestions?: string[];
  /** Resumo de confirmação — presente em comandos de escrita não confirmados. */
  confirmation?: OwnerBotWriteConfirmation;
  /** Fluxo multi-passo a iniciar. */
  flow?: OwnerBotFlow;
  /** Ids afetados pela ação (auditoria). */
  affectedIds?: string[];
  /**
   * Informa se o comando concluiu o efeito externo. `false` libera recursos
   * reservados pela confirmação (por exemplo, a cota diária de campanha);
   * quando ausente, o serviço presume que o efeito pode ter ocorrido.
   */
  sideEffectCompleted?: boolean;
};

export type OwnerBotCommand = {
  id: string;
  category: OwnerBotCommandCategory;
  risk: OwnerBotRiskClass;
  /** Segmentos onde o comando aparece; ausente = todos. */
  segments?: BusinessSegment[];
  /** Capacidades de runtime obrigatórias; o comando some quando uma está desligada. */
  features?: OwnerBotCommandFeature[];
  /** Regras adicionais de acesso para o comando. */
  access?: OwnerBotCommandAccess;
  /** Gatilhos em PT-BR (texto já normalizado, sem acentos). */
  triggers: RegExp[];
  /** Palavras-chave para o fallback fuzzy (sem acentos). */
  keywords?: string[];
  /** Descrição curta (menu "ajuda"). */
  description: string;
  /** Exemplos reais de frases (menu "ajuda" por segmento). */
  examples: string[];
  /**
   * Dispara mensagem em massa (campanha/postagem): além da confirmação,
   * passa pelo teto diário de campanha por salão (`store.allowCampaign`).
   */
  broadcast?: boolean;
  /** Handler fino — chama use cases do app. */
  run: (ctx: OwnerBotCommandContext, entities: OwnerBotEntities) => Promise<OwnerBotCommandOutcome>;
};
