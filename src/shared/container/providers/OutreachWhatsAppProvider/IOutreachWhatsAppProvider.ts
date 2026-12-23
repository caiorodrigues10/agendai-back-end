import type {
  IOutreachInstanceStatus,
  IProvisionOutreachInstanceResult,
} from "@/modules/outreach/dtos/IOutreachDTO";

export type OutreachSendOutcome =
  | { ok: true; providerId: string | null }
  | { ok: false; errorCode: string; error: string };

export interface IOutreachSendInput {
  phone: string;
  text: string;
  /** Imagem opcional (https ou data:image/...;base64). Se falhar ao carregar, envia só o texto. */
  imageUrl?: string | null;
  /** Primeiro contato sem `imageUrl`: só a imagem de capa, com o texto nela. */
  presentation?: boolean;
  /** Lead interessado: as demais imagens, com o texto na primeira delas. */
  followUp?: boolean;
}

/**
 * Porta para o WhatsApp da divulgação (instância Evolution DEDICADA).
 * O domínio só conhece este contrato; a Evolution fica na implementação.
 */
export interface IOutreachWhatsAppProvider {
  getInstanceStatus(): Promise<IOutreachInstanceStatus>;
  provisionInstance(opts?: { phoneNumber?: string }): Promise<IProvisionOutreachInstanceResult>;
  fetchQr(): Promise<string | null>;
  logout(): Promise<void>;

  /** Quais números têm WhatsApp. `null` = checagem indisponível (o envio segue). */
  checkNumbers(numbers: string[]): Promise<Map<string, boolean> | null>;

  sendMessage(input: IOutreachSendInput): Promise<OutreachSendOutcome>;

  /** true = este lead ainda não recebeu as demais imagens (e fica reservado). */
  claimFollowUp?(leadId: string): Promise<boolean>;
  releaseFollowUp?(leadId: string): Promise<void>;

  /** Pausa global de envios da plataforma (kill switch do painel). */
  isOutboundPaused(): Promise<boolean>;

  /** Reserva o direito de enviar agora. 0 = liberado; senão, ms que faltam. */
  acquireSendSlot(minDelayMs: number): Promise<number>;
  releaseSendSlot(): Promise<void>;
}
