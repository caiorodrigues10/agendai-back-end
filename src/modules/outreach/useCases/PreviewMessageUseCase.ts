import { injectable } from "tsyringe";
import { getOutreachConfig } from "../services/outreachConfig";
import { buildOutreachMessage } from "../services/outreachText";

/** Mostra como a mensagem fica de verdade (nome, variação sorteada e rodapé de descadastro). */
@injectable()
export class PreviewMessageUseCase {
  execute(message: string, name?: string): { text: string } {
    return {
      text: buildOutreachMessage(message, { name: name ?? null }, getOutreachConfig().optOutFooter),
    };
  }
}
