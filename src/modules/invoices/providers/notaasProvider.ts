import { AppError } from "@/shared/errors/AppError";
import type { InvoiceProvider } from "./types";

/**
 * Adaptador da Notaas. AINDA NÃO IMPLEMENTADO: depende do contrato oficial da API
 * (autenticação, endpoint de emissão/cancelamento, formato do retorno), que não foi
 * validado. Falha de forma explícita em vez de fingir que emitiu uma nota real.
 */
export class NotaasInvoiceProvider implements InvoiceProvider {
  readonly kind = "NOTAAS" as const;

  async issue(): Promise<never> {
    throw new AppError("Integração com a Notaas ainda não implementada neste ambiente.", 501);
  }

  async cancel(): Promise<never> {
    throw new AppError("Integração com a Notaas ainda não implementada neste ambiente.", 501);
  }
}
