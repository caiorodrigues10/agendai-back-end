export interface ProviderSettings {
  cnpj: string;
  legalName: string | null;
  municipalRegistration: string | null;
  serviceCode: string | null;
  municipalServiceCode?: string | null;
  issRate: number;
  environment: "HOMOLOGATION" | "PRODUCTION";
  /** Número sequencial reservado para esta emissão (provedor simulado). */
  sequenceNumber: number;
  certificatePfxBase64: string | null;
  certificatePassword: string | null;
  /** Chave de projeto da Notaas (`ntaas_...`) do próprio estabelecimento, já decifrada. */
  notaasApiKey: string | null;
}

export interface ProviderInvoiceInput {
  competence?: string | null;
  id: string;
  recipientName: string;
  recipientDoc: string;
  recipientEmail: string | null;
  description: string;
  serviceValue: number;
  issValue: number;
  /**
   * Tentativa de emissão (começa em 1). Entra na chave de idempotência do provedor:
   * repetir a mesma tentativa nunca duplica a nota; só uma nova tentativa (após erro
   * confirmado pelo provedor) gera uma nova emissão.
   */
  attempt: number;
}

export interface ProviderIssueResult {
  status: "AUTHORIZED" | "PROCESSING" | "REJECTED" | "ERROR";
  number?: string | null;
  externalId?: string | null;
  protocol?: string | null;
  xmlContent?: string | null;
  pdfUrl?: string | null;
  errorMessage?: string | null;
}

export interface ProviderCancelResult {
  canceled: boolean;
  /** Pedido aceito, mas o município ainda vai decidir (cancelamento assíncrono). */
  pending?: boolean;
  errorMessage?: string | null;
}

/** Situação atual de uma nota já enviada ao provedor (consulta/sincronização). */
export interface ProviderStatusResult {
  status: "PROCESSING" | "AUTHORIZED" | "REJECTED" | "ERROR" | "CANCELED";
  number?: string | null;
  protocol?: string | null;
  xmlContent?: string | null;
  errorMessage?: string | null;
  issuedAt?: Date | null;
  /** Há um cancelamento em andamento e a nota continua válida até a decisão. */
  cancelPending?: boolean;
  /**
   * Estágio do cancelamento, conforme a doc `/endpoints`: `cancelling` = pedido registrado
   * na fila; `issued` + `cancelOutcome: pending_analysis` = em análise pelo município.
   */
  cancelStage?: "REQUESTED" | "ANALYSIS";
  /** O município indeferiu o cancelamento: a nota segue válida. */
  cancelRejected?: boolean;
  /** Data do cancelamento efetivado (campo `cancelledAt` devolvido pela Notaas). */
  canceledAt?: Date | null;
}

export interface ProviderInvoiceRef {
  id: string;
  externalId: string | null;
  number: string | null;
}

/** Contrato que todo provedor de emissão de NFS-e precisa cumprir. */
export interface InvoiceProvider {
  readonly kind: "SIMULATED" | "NOTAAS";
  issue(settings: ProviderSettings, invoice: ProviderInvoiceInput): Promise<ProviderIssueResult>;
  cancel(
    settings: ProviderSettings,
    invoice: ProviderInvoiceRef,
    reason: string
  ): Promise<ProviderCancelResult>;
  /** Provedores assíncronos consultam o andamento aqui. */
  getStatus?(
    settings: ProviderSettings,
    invoice: { externalId: string }
  ): Promise<ProviderStatusResult>;
  /** Baixa o PDF oficial (DANFSe) quando o provedor o hospeda. */
  fetchPdf?(settings: ProviderSettings, invoice: { externalId: string }): Promise<Buffer>;
  /** Baixa o XML oficial quando o provedor o hospeda. */
  fetchXml?(
    settings: ProviderSettings,
    invoice: { externalId: string; type?: "emission" | "cancel" }
  ): Promise<string>;
  /** Valida credenciais e cadastro do prestador sem emitir nada. */
  testConnection?(settings: ProviderSettings): Promise<{ ok: boolean; message: string }>;
}
