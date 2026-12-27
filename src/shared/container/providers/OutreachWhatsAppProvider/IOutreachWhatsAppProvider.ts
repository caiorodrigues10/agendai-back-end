import type {
  IOutreachInstanceStatus,
  IProvisionOutreachInstanceResult,
} from "@/modules/outreach/dtos/IOutreachDTO";

export type OutreachSendOutcome =
  | { ok: true; providerId: string | null }
  | { ok: false; errorCode: string; error: string; providerId?: string };

export interface IOutreachSendInput {
  phone: string;
  text: string;
  /** Primeiro contato: anexa a arte da divulgação, com o texto na legenda. */
  presentation?: boolean;
  /** Lead interessado: resposta só em texto. */
  followUp?: boolean;
  category?: string;
  /** Força a instância (responder pelo mesmo número que recebeu). */
  instanceName?: string;
  /** Não espera a confirmação; quem chamou acompanha com getDeliveryStatus. */
  noWait?: boolean;
}

export type OutreachDelivery = "PENDING" | "SENT" | "DELIVERED" | "READ" | "ERROR";

/**
 * Porta para o WhatsApp da divulgação (instância Evolution DEDICADA).
 * O domínio só conhece este contrato; a Evolution fica na implementação.
 */
export interface IOutreachWhatsAppProvider {
  getInstanceStatus(category?: string): Promise<IOutreachInstanceStatus>;
  provisionInstance(opts?: { phoneNumber?: string; replacePending?: boolean; category?: string }): Promise<IProvisionOutreachInstanceResult>;
  isWebhookOk?(category?: string): Promise<boolean | null>;
  fetchQr(category?: string): Promise<string | null>;
  logout(category?: string): Promise<void>;

  /** Quais números têm WhatsApp. `null` = checagem indisponível (o envio segue). */
  checkNumbers(numbers: string[], category?: string): Promise<Map<string, boolean> | null>;

  sendMessage(input: IOutreachSendInput): Promise<OutreachSendOutcome>;

  /** Fotos extras para quem demonstrou interesse. */
  sendExtraImages?(phone: string, category?: string, instanceName?: string): Promise<void>;

  /** true = este lead ainda não recebeu a resposta (e fica reservado). */
  claimFollowUp?(leadId: string): Promise<boolean>;
  releaseFollowUp?(leadId: string): Promise<void>;

  getDeliveryStatus?(providerId: string, category?: string): Promise<OutreachDelivery>;

  /** Mensagens do período guardadas na Evolution. `null` = consulta indisponível. */
  findMessages?(from: Date, to: Date, category?: string): Promise<{ records: unknown[]; truncated: boolean } | null>;

  /** A Evolution guardou esta mensagem? `null` = não deu para consultar. */
  hasStoredMessage?(providerId: string, category?: string): Promise<boolean | null>;

  /** Pausa global de envios da plataforma (kill switch do painel). */
  isOutboundPaused(): Promise<boolean>;

  /** Reserva o direito de enviar agora. 0 = liberado; senão, ms que faltam. */
  acquireSendSlot(minDelayMs: number, category?: string): Promise<number>;
  releaseSendSlot(category?: string): Promise<void>;
}
