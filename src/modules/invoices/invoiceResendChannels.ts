import { container } from "tsyringe";
import type {
  IEmailProvider,
  SendEmailInput,
  SendEmailResult,
} from "@/shared/container/providers/EmailProvider/IEmailProvider";
import type { IBarbershopRepository } from "@/modules/barbershops/repositories/IBarbershopRepository";
import { requireOpenShopWhatsAppInstance } from "@/modules/barbershops/utils/requireOpenShopWhatsApp";
import { sendWhatsAppDocumentDetailed } from "@/shared/services/evolutionApiService";

/** Resultado do envio por WhatsApp — nunca expõe detalhes internos do provedor. */
export interface ResendWhatsAppResult {
  ok: boolean;
  errorCode?: string;
}

/**
 * Canais de entrega do reenvio de nota fiscal. Separa o use case do provedor
 * concreto (Resend / Evolution) para que os testes injetem dublês e nunca
 * disparem um envio de verdade.
 */
export interface ResendChannels {
  sendEmail(input: SendEmailInput): Promise<SendEmailResult>;
  /** Instância Evolution aberta do salão; lança 409/503 com mensagem clara quando não conectada. */
  requireWhatsAppInstance(barbershopId: string): Promise<string>;
  sendWhatsApp(params: {
    instanceName: string;
    phone: string;
    pdf: Buffer;
    caption: string;
    fileName: string;
    /** Padrão: application/pdf. */
    mimeType?: string;
  }): Promise<ResendWhatsAppResult>;
  /** Baixa o PDF oficial hospedado (`pdfUrl`) para anexar. */
  fetchPdf(url: string): Promise<Buffer>;
}

export const invoiceResendChannels: ResendChannels = {
  sendEmail: (input) => container.resolve<IEmailProvider>("EmailProvider").send(input),

  async requireWhatsAppInstance(barbershopId) {
    const shop = await container
      .resolve<IBarbershopRepository>("BarbershopRepository")
      .findById(barbershopId);
    // 409 WHATSAPP_NOT_CONNECTED quando não há instância aberta do salão.
    return requireOpenShopWhatsAppInstance(shop);
  },

  async sendWhatsApp({ instanceName, phone, pdf, caption, fileName, mimeType }) {
    const result = await sendWhatsAppDocumentDetailed(
      phone,
      { base64: pdf.toString("base64"), fileName, mimeType: mimeType ?? "application/pdf" },
      caption,
      { instanceName }
    );
    return { ok: result.ok, errorCode: result.errorCode };
  },

  async fetchPdf(url) {
    const res = await fetch(url, { redirect: "follow" });
    if (!res.ok) throw new Error(`download do PDF oficial falhou (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  },
};
