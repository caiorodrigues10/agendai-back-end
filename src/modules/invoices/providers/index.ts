import type { InvoiceProvider } from "./types";
import { SimulatedInvoiceProvider } from "./simulatedProvider";
import { NotaasInvoiceProvider } from "./notaasProvider";

export function resolveInvoiceProvider(kind: "SIMULATED" | "NOTAAS"): InvoiceProvider {
  return kind === "NOTAAS" ? new NotaasInvoiceProvider() : new SimulatedInvoiceProvider();
}

export * from "./types";
