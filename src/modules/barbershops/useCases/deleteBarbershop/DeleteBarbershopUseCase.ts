import { runTransaction } from "@/shared/infra/persistence/transactions";
import { inject, injectable } from "tsyringe";

import { IBarbershopRepository } from "../../repositories/IBarbershopRepository";
import { invalidateSubscriptionCache } from "@/shared/infra/http/middlewares/subscriptionAccessCache";

@injectable()
export class DeleteBarbershopUseCase {
  constructor(
    @inject("BarbershopRepository")
    private barbershopRepository: IBarbershopRepository
  ) {}
  async execute(id: string): Promise<void> {
    await runTransaction(async (tx) => {
      await tx.refreshToken.deleteMany({
        where: { user: { barbershopId: id } },
      });
      await tx.subscription.updateMany({
        where: { barbershopId: id, status: { in: ["TRIALING", "ACTIVE", "PAST_DUE"] } },
        data: {
          status: "CANCELED",
          cancelDate: new Date(),
          cancelReason: "Salão desativado",
        },
      });
      // Libera os telefones para uso em outro estabelecimento.
      await tx.barbershopWhatsAppNumber.deleteMany({ where: { barbershopId: id } });
      await tx.ownerBotLink.updateMany({
        where: { barbershopId: id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.barbershop.update({
        where: { id },
        data: {
          active: false,
          evolutionInstanceName: null,
          whatsapp: "",
        },
      });
    });
    await invalidateSubscriptionCache(id);
    await this.barbershopRepository.deactivate(id);
  }
}
