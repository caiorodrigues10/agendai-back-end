import type { BusinessSegment } from "@prisma/client";
import { inject, injectable } from "tsyringe";
import {
  assertReferenceImagesAvailable,
  buildReferenceImagesConfig,
  type ReferenceImagesConfig,
} from "@/shared/segments/referenceImagesPolicy";
import type { IBarbershopRepository } from "@/modules/barbershops/repositories/IBarbershopRepository";

/**
 * Serviço que resolve a configuração de imagens de referência de um salão.
 *
 * A decisão é sempre no BACKEND (fonte única): segmento (tabela de 23) +
 * chave do dono (`Barbershop.referenceImagesEnabled`, `null` = herda).
 */
@injectable()
export class ReferenceImagesAvailabilityService {
  constructor(
    @inject("BarbershopRepository")
    private barbershopRepository: IBarbershopRepository
  ) {}

  /** Configuração pública (usada pela rota de config e pela resposta do salão). */
  async getConfig(barbershopId: string): Promise<ReferenceImagesConfig> {
    const settings = await this.barbershopRepository.findReferenceImagesSettings(
      barbershopId
    );
    if (!settings) {
      // Salão inexistente → nada habilitado (fail-safe).
      return buildReferenceImagesConfig(null, false);
    }
    return buildReferenceImagesConfig(
      settings.businessSegment as BusinessSegment | null,
      settings.referenceImagesEnabled
    );
  }

  /**
   * Garante que o salão aceita imagens de referência.
   * Lança **403 `REFERENCE_IMAGES_NOT_AVAILABLE`** quando não aceita.
   */
  async assertEnabled(barbershopId: string): Promise<void> {
    const settings = await this.barbershopRepository.findReferenceImagesSettings(
      barbershopId
    );
    if (!settings) {
      assertReferenceImagesAvailable(null, false);
      return;
    }
    assertReferenceImagesAvailable(
      settings.businessSegment as BusinessSegment | null,
      settings.referenceImagesEnabled
    );
  }
}
