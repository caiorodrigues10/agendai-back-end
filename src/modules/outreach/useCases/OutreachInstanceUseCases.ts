import { inject, injectable } from "tsyringe";
import type { IOutreachWhatsAppProvider } from "@/shared/container/providers/OutreachWhatsAppProvider/IOutreachWhatsAppProvider";
import type {
  IOutreachInstanceStatus,
  IProvisionOutreachInstanceResult,
} from "../dtos/IOutreachDTO";

@injectable()
export class GetOutreachInstanceStatusUseCase {
  constructor(
    @inject("OutreachWhatsAppProvider")
    private whatsapp: IOutreachWhatsAppProvider
  ) {}

  execute(category?: string): Promise<IOutreachInstanceStatus> {
    return this.whatsapp.getInstanceStatus(category);
  }
}

/** Cria (ou reaproveita) a instância dedicada e devolve QR code ou código de pareamento. */
@injectable()
export class ProvisionOutreachInstanceUseCase {
  constructor(
    @inject("OutreachWhatsAppProvider")
    private whatsapp: IOutreachWhatsAppProvider
  ) {}

  execute(phoneNumber?: string, replacePending = false, category?: string): Promise<IProvisionOutreachInstanceResult> {
    return this.whatsapp.provisionInstance({
      ...(phoneNumber ? { phoneNumber, replacePending } : {}),
      ...(category ? { category } : {}),
    });
  }
}

@injectable()
export class FetchOutreachQrUseCase {
  constructor(
    @inject("OutreachWhatsAppProvider")
    private whatsapp: IOutreachWhatsAppProvider
  ) {}

  async execute(category?: string): Promise<{ qrBase64: string | null }> {
    return { qrBase64: await this.whatsapp.fetchQr(category) };
  }
}

@injectable()
export class LogoutOutreachInstanceUseCase {
  constructor(
    @inject("OutreachWhatsAppProvider")
    private whatsapp: IOutreachWhatsAppProvider
  ) {}

  async execute(category?: string): Promise<{ loggedOut: true }> {
    await this.whatsapp.logout(category);
    return { loggedOut: true };
  }
}
