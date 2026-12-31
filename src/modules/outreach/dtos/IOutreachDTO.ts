/**
 * Tipos de domínio da divulgação. Sem dependência de Prisma: a camada de
 * regra de negócio (useCases) só conhece estes contratos.
 */

export type OutreachLeadStatus = "NEW" | "SENT" | "REPLIED" | "OPTED_OUT" | "INVALID";
export type OutreachCampaignStatus = "DRAFT" | "RUNNING" | "PAUSED" | "COMPLETED" | "CANCELED";
export type OutreachRecipientStatus = "PENDING" | "SENDING" | "SENT" | "FAILED" | "SKIPPED";

export interface IOutreachLead {
  category?: string;
  score?: number;
  signals?: string[];
  id: string;
  phone: string;
  name: string | null;
  source: string | null;
  notes: string | null;
  status: OutreachLeadStatus;
  optedOutAt: Date | null;
  lastContactedAt: Date | null;
  repliedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface IOutreachCampaign {
  sentToday?: number;
  pendingCount?: number;
  sendingCount?: number;
  lastSentAt?: Date | null;
  category?: string;
  id: string;
  name: string;
  message: string;
  imageUrl: string | null;
  status: OutreachCampaignStatus;
  pauseReason: string | null;
  createdById: string;
  recipientCount: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  updatedAt: Date;
}

export interface IOutreachCampaignDetail extends IOutreachCampaign {
  progress: Partial<Record<OutreachRecipientStatus, number>>;
}

export interface IOutreachRecipient {
  id: string;
  campaignId: string;
  leadId: string;
  status: OutreachRecipientStatus;
  error: string | null;
  providerId: string | null;
  attemptedAt: Date | null;
  sentAt: Date | null;
  deliveredAt?: Date | null;
  createdAt: Date;
}

/** Destinatário já com os dados do lead (o que o envio precisa). */
export interface IOutreachRecipientWithLead extends IOutreachRecipient {
  lead: Pick<IOutreachLead, "id" | "phone" | "name" | "status" | "lastContactedAt">;
}

export interface IPaginationMeta {
  page: number;
  limit: number;
  total: number;
}

export interface IPaginated<T> {
  data: T[];
  meta: IPaginationMeta;
}

export interface IImportLeadRow {
  phone: string;
  name?: string | null;
  /** Sinais extras da fonte, para o funil. */
  signals?: string[];
}

export interface IImportLeadsInput {
  category?: string;
  leads?: IImportLeadRow[];
  text?: string;
  source?: string;
}

export interface IImportLeadsResult {
  received: number;
  imported: number;
  alreadyExisted: number;
  optedOutIgnored: number;
  invalid: number;
}

export interface IListLeadsQuery {
  page: number;
  limit: number;
  status?: OutreachLeadStatus;
  search?: string;
  level?: number;
}

export interface IListRecipientsQuery {
  page: number;
  limit: number;
  status?: OutreachRecipientStatus;
}

export interface ICreateCampaignDTO {
  category?: string;
  name: string;
  message: string;
  imageUrl?: string | null;
}

export interface IStartCampaignDTO {
  limit?: number;
  leadIds?: string[];
}

export interface IOutreachOverview {
  activeCategory: string;
  nextWindowAt: Date | null;
  utcOffsetHours: number;
  workerAlive: boolean;
  webhookOk: boolean | null;
  overrideMessage: boolean;
  photoFailures: number;
  lastInboundAt: string | null;
  paused: boolean;
  instance: IOutreachInstanceStatus;
  limits: {
    dailyLimit: number;
    minDelaySeconds: number;
    maxDelaySeconds: number;
    windowStartHour: number;
    windowEndHour: number;
    sendDays: number[];
    recontactDays: number;
  };
  sentToday: number;
  remainingToday: number;
  runningCampaigns: number;
  leads: Partial<Record<OutreachLeadStatus, number>>;
}

export type OutreachInstanceState = "open" | "connecting" | "close" | "unreachable";

export interface IOutreachInstanceStatus {
  configured: boolean;
  instanceName: string | null;
  state: OutreachInstanceState;
  webhookUrl: string | null;
}

export interface IProvisionOutreachInstanceResult {
  instanceName: string;
  state: OutreachInstanceState;
  qrBase64: string | null;
  pairingCode: string | null;
  webhookRegistered: boolean;
}

export type OutreachTickResult =
  | { action: "done"; reason: string }
  | { action: "reschedule"; delayMs: number; reason: string };

export type OutreachInboundResult =
  | { action: "opted_out" }
  | { action: "opted_out_unknown" }
  | { action: "replied" }
  | { action: "ignored"; reason: string };

export interface IOutreachInboundMessage {
  /** Resposta recuperada tarde: registra, mas não responde sozinho. */
  noFollowUp?: boolean;
  instanceName: string;
  phone: string;
  text: string;
}
