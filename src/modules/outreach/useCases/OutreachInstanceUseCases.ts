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

  execute(): Promise<IOutreachInstanceStatus> {
    return this.whatsapp.getInstanceStatus();
  }
}

/** Cria (ou reaproveita) a instância dedicada e devolve QR code ou código de pareamento. */
@injectable()
export class ProvisionOutreachInstanceUseCase {
  constructor(
    @inject("OutreachWhatsAppProvider")
    private whatsapp: IOutreachWhatsAppProvider
  ) {}

  execute(phoneNumber?: string, replacePending = false): Promise<IProvisionOutreachInstanceResult> {
    return this.whatsapp.provisionInstance(phoneNumber ? { phoneNumber, replacePending } : {});
  }
}

@injectable()
export class FetchOutreachQrUseCase {
  constructor(
    @inject("OutreachWhatsAppProvider")
    private whatsapp: IOutreachWhatsAppProvider
  ) {}

  async execute(): Promise<{ qrBase64: string | null }> {
    return { qrBase64: await this.whatsapp.fetchQr() };
  }
}

@injectable()
export class LogoutOutreachInstanceUseCase {
  constructor(
    @inject("OutreachWhatsAppProvider")
    private whatsapp: IOutreachWhatsAppProvider
  ) {}

  async execute(): Promise<{ loggedOut: true }> {
    await this.whatsapp.logout();
    return { loggedOut: true };
  }
}
