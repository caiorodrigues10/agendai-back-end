import type { InvoiceProvider, ProviderInvoiceInput, ProviderSettings } from "./types";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Provedor de teste: não emite nada real, devolve nota "autorizada" com XML de exemplo. */
export class SimulatedInvoiceProvider implements InvoiceProvider {
  readonly kind = "SIMULATED" as const;

  async issue(settings: ProviderSettings, invoice: ProviderInvoiceInput) {
    const number = String(settings.sequenceNumber).padStart(6, "0");
    const xmlContent =
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<NFSeSimulada ambiente="${settings.environment}">` +
      `<Numero>${number}</Numero>` +
      `<Prestador><CNPJ>${escapeXml(settings.cnpj)}</CNPJ></Prestador>` +
      `<Tomador><Nome>${escapeXml(invoice.recipientName)}</Nome><Documento>${escapeXml(invoice.recipientDoc)}</Documento></Tomador>` +
      `<Discriminacao>${escapeXml(invoice.description)}</Discriminacao>` +
      `<ValorServicos>${invoice.serviceValue.toFixed(2)}</ValorServicos>` +
      `<ValorIss>${invoice.issValue.toFixed(2)}</ValorIss>` +
      `</NFSeSimulada>`;

    return {
      status: "AUTHORIZED" as const,
      number,
      externalId: `SIM-${invoice.id}`,
      protocol: `SIM-${Date.now()}`,
      xmlContent,
      pdfUrl: null,
    };
  }

  async cancel() {
    return { canceled: true };
  }
}
