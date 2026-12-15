export interface ProviderSettings {
  cnpj: string;
  legalName: string | null;
  municipalRegistration: string | null;
  serviceCode: string | null;
  issRate: number;
  environment: "HOMOLOGATION" | "PRODUCTION";
  /** Número sequencial reservado para esta emissão (provedor simulado). */
  sequenceNumber: number;
  certificatePfxBase64: string | null;
  certificatePassword: string | null;
}

export interface ProviderInvoiceInput {
  id: string;
  recipientName: string;
  recipientDoc: string;
  recipientEmail: string | null;
  description: string;
  serviceValue: number;
  issValue: number;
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
  errorMessage?: string | null;
}

/** Contrato que todo provedor de emissão de NFS-e precisa cumprir. */
export interface InvoiceProvider {
  readonly kind: "SIMULATED" | "NOTAAS";
  issue(settings: ProviderSettings, invoice: ProviderInvoiceInput): Promise<ProviderIssueResult>;
  cancel(
    settings: ProviderSettings,
    invoice: { id: string; externalId: string | null; number: string | null },
    reason: string
  ): Promise<ProviderCancelResult>;
}
