import type { InvoiceProvider } from "./types";
import { SimulatedInvoiceProvider } from "./simulatedProvider";
import { NotaasInvoiceProvider } from "./notaasProvider";
import { FocusNfeInvoiceProvider } from "./focusNfeProvider";

export function resolveInvoiceProvider(
  kind: "SIMULATED" | "NOTAAS" | "FOCUS_NFE"
): InvoiceProvider {
  if (kind === "NOTAAS") return new NotaasInvoiceProvider();
  if (kind === "FOCUS_NFE") return new FocusNfeInvoiceProvider();
  return new SimulatedInvoiceProvider();
}

export * from "./types";
