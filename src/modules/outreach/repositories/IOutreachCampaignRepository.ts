import type { OutreachScope } from "../services/outreachNumbers";
import type {
  IListRecipientsQuery,
  IOutreachCampaign,
  IOutreachCampaignDetail,
  IOutreachRecipientWithLead,
  IPaginated,
  OutreachRecipientStatus,
} from "../dtos/IOutreachDTO";

export interface ICreateCampaignData {
  category?: string;
  name: string;
  message: string;
  imageUrl: string | null;
  createdById: string;
}

export interface IOutreachCampaignRepository {
  create(data: ICreateCampaignData): Promise<IOutreachCampaign>;
  findById(id: string): Promise<IOutreachCampaign | null>;
  findDetailById(id: string): Promise<IOutreachCampaignDetail | null>;
  list(page: number, limit: number, scope?: OutreachScope): Promise<IPaginated<IOutreachCampaign>>;
  listRecipients(
    campaignId: string,
    query: IListRecipientsQuery
  ): Promise<IPaginated<IOutreachRecipientWithLead>>;
  countRunning(): Promise<number>;

  // ─── Transições de estado (atômicas: retornam false se o estado de origem não bate) ───
  /** DRAFT → RUNNING, gravando startedAt e o total de destinatários. */
  start(campaignId: string, recipientCount: number): Promise<boolean>;
  /** RUNNING → PAUSED. */
  pause(campaignId: string, reason: string): Promise<boolean>;
  /** PAUSED → RUNNING. */
  resume(campaignId: string): Promise<boolean>;
  /** CANCELED → RUNNING (ou DRAFT se nunca iniciada); restaura só os pendentes pulados pelo cancelamento. */
  resumeCanceled(campaignId: string): Promise<boolean>;
  /** RUNNING → COMPLETED. */
  complete(campaignId: string): Promise<boolean>;
  /** DRAFT/RUNNING/PAUSED → CANCELED e pendentes → SKIPPED, numa transação. */
  cancel(campaignId: string): Promise<boolean>;

  // ─── Destinatários ───
  addRecipients(campaignId: string, leadIds: string[]): Promise<void>;
  /** Próximo destinatário PENDING (ordem de criação), já com dados do lead. */
  findNextPendingRecipient(campaignId: string): Promise<IOutreachRecipientWithLead | null>;
  /** PENDING → SENDING (reserva). Retorna false se outro processo reservou antes. */
  claimRecipient(recipientId: string, attemptedAt: Date): Promise<boolean>;
  markRecipientSkipped(recipientId: string, reason: string): Promise<void>;
  /** Número sem WhatsApp: destinatário SKIPPED + lead INVALID, numa transação. */
  markRecipientInvalidNumber(recipientId: string, leadId: string): Promise<void>;
  /** SENDING → SENT + lead atualizado (lastContactedAt e NEW→SENT), numa transação. */
  markRecipientSent(params: {
    recipientId: string;
    leadId: string;
    providerId: string | null;
    sentAt: Date;
    leadWasNew: boolean;
  }): Promise<void>;
  markRecipientFailed(recipientId: string, error: string, providerId?: string): Promise<void>;
  /** Atualiza para FAILED quando a Evolution rejeita uma mensagem já aceita. */
  markRecipientFailedByProviderId(providerId: string, error: string): Promise<string | null>;
  /** SENDING → PENDING (falha transitória: tenta de novo depois). */
  releaseRecipient(recipientId: string, error: string): Promise<void>;

  // ─── Métricas ───
  countSentSince(since: Date, scope?: OutreachScope): Promise<number>;
  /** Momento do último envio da categoria, para espaçar o próximo. */
  findLastSentAt?(category: string): Promise<Date | null>;
  /** Status dos últimos N destinatários tentados da campanha (mais recente primeiro). */
  findRecentAttemptStatuses(campaignId: string, take: number): Promise<OutreachRecipientStatus[]>;
  /** Recalcula sentCount/failedCount/skippedCount a partir dos destinatários. */
  refreshCounts(campaignId: string): Promise<void>;
}
