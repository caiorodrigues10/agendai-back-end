import { listPublicStaffRepository } from "@/modules/barbershops/infra/persistence/listPublicStaffRepository";
import { inject, injectable } from "tsyringe";

import { AppError } from "@/shared/errors/AppError";
import { IBarbershopRepository } from "../../repositories/IBarbershopRepository";

export type PublicStaffMember = { id: string; name: string; avatarUrl: string | null; serviceAreas?: string[] };

@injectable()
export class ListPublicStaffUseCase {
  constructor(
    @inject("BarbershopRepository")
    private barbershopRepository: IBarbershopRepository
  ) {}

  async execute(barbershopId: string): Promise<PublicStaffMember[]> {
    const shop = await this.barbershopRepository.findById(barbershopId);
    if (!shop) throw new AppError("Salão não encontrado", 404);

    return listPublicStaffRepository.listUser(barbershopId);
  }
}
