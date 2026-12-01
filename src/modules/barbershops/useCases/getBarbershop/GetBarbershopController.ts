import { FastifyRequest, FastifyReply } from "fastify";
import { container } from "tsyringe";
import { GetBarbershopUseCase } from "./GetBarbershopUseCase";
import { ListPublicStaffUseCase } from "./ListPublicStaffUseCase";
import { toPublicBarbershop } from "../../utils/shopEvolutionInstance";
import { GetReferenceImagesConfigUseCase } from "@/modules/appointments/referenceImages/useCases/ReferenceImagesConfigUseCases";

export class GetBarbershopController {
  async handle(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { id } = request.params as { id: string };
    const useCase = container.resolve(GetBarbershopUseCase);
    const entity = await useCase.execute(id);

    // Configuração das imagens de referência: o front NÃO duplica a tabela de
    // segmentos — ele consome o que o backend decidiu (rótulo + limites +
    // ligado/desligado). Segmento desligado → a UI não renderiza nada.
    const referenceImagesUseCase = container.resolve(
      GetReferenceImagesConfigUseCase
    );
    const referenceImages = await referenceImagesUseCase.execute(id);

    reply.send({
      success: true,
      data: { ...toPublicBarbershop(entity), referenceImages },
    });
  }

  /** Nomes da equipe para a agenda pública (sem e-mail). */
  async listStaff(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { id } = request.params as { id: string };
    const useCase = container.resolve(ListPublicStaffUseCase);
    const data = await useCase.execute(id);
    reply.send({ success: true, data });
  }
}
