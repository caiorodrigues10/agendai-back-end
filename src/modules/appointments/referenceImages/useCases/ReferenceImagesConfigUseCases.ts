import { inject, injectable } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import {
  buildReferenceImagesConfig,
  isReferenceImagesAvailableForSegment,
  REFERENCE_IMAGES_NOT_AVAILABLE_CODE,
  type ReferenceImagesConfig,
} from "@/shared/segments/referenceImagesPolicy";
import type { BusinessSegment } from "@prisma/client";
import { IBarbershopRepository } from "@/modules/barbershops/repositories/IBarbershopRepository";
import { prisma } from "@/libs/prismaClient";

/**
 * Configuração pública do recurso (rota pública).
 *
 * O front NÃO duplica a tabela de 23 segmentos: ele pergunta ao backend e
 * renderiza o bloco só quando `enabled === true` — sem espaço reservado
 * quando o recurso está desligado.
 */
@injectable()
export class GetReferenceImagesConfigUseCase {
  constructor(
    @inject("BarbershopRepository")
    private barbershopRepository: IBarbershopRepository
  ) {}

  async execute(barbershopId: string): Promise<ReferenceImagesConfig> {
    const settings = await this.barbershopRepository.findReferenceImagesSettings(
      barbershopId
    );
    if (!settings) {
      // Salão inexistente: config neutra e desligada (fail-safe).
      return buildReferenceImagesConfig(null, false);
    }
    return buildReferenceImagesConfig(
      settings.businessSegment as BusinessSegment | null,
      settings.referenceImagesEnabled
    );
  }
}

/**
 * Chave do dono ("Receber imagens de referência").
 *
 * `null` = herda o padrão do segmento; `true`/`false` = decisão explícita.
 *
 * Regra: um segmento **OFF** (jurídico/saúde) não pode ser ligado pelo dono —
 * a API recusa com 403 `REFERENCE_IMAGES_NOT_AVAILABLE`. O toggle nem
 * aparece na tela nesse caso.
 */
@injectable()
export class UpdateReferenceImagesSettingsUseCase {
  constructor(
    @inject("BarbershopRepository")
    private barbershopRepository: IBarbershopRepository
  ) {}

  async execute(input: {
    barbershopId: string;
    enabled: boolean | null;
    requestingUser: { role: string; barbershopId?: string; id?: string };
  }): Promise<ReferenceImagesConfig> {
    const { barbershopId, enabled, requestingUser } = input;

    if (
      requestingUser.role !== "MASTER_ADMIN" &&
      requestingUser.role !== "OWNER"
    ) {
      throw new AppError(
        "Apenas o dono do salão pode alterar esta configuração.",
        403,
        undefined,
        "REFERENCE_IMAGE_FORBIDDEN"
      );
    }
    if (
      requestingUser.role !== "MASTER_ADMIN" &&
      requestingUser.barbershopId !== barbershopId
    ) {
      throw new AppError(
        "Acesso negado: você não pertence a este salão",
        403
      );
    }

    const settings = await this.barbershopRepository.findReferenceImagesSettings(
      barbershopId
    );
    if (!settings) {
      throw new AppError("Salão não encontrado", 404);
    }

    const segment = settings.businessSegment as BusinessSegment | null;
    if (!isReferenceImagesAvailableForSegment(segment)) {
      throw new AppError(
        "Este tipo de negócio não recebe imagens de referência.",
        403,
        undefined,
        REFERENCE_IMAGES_NOT_AVAILABLE_CODE
      );
    }

    await this.barbershopRepository.update(barbershopId, {
      referenceImagesEnabled: enabled,
    });

    if (requestingUser.id) {
      await prisma.auditLog
        .create({
          data: {
            userId: requestingUser.id,
            action: "REFERENCE_IMAGES_SETTINGS_UPDATED",
            resource: "Barbershop",
            resourceId: barbershopId,
            details: JSON.stringify({ enabled }),
            barbershopId,
          },
        })
        .catch(() => {
          /* auditoria é best-effort */
        });
    }

    return buildReferenceImagesConfig(segment, enabled);
  }
}
