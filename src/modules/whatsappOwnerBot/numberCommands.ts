import { AppError } from "@/shared/errors/AppError";
import { MAX_EXTRA_WHATSAPP_NUMBERS } from "./authorizedPhones";
import * as numbers from "./extraNumbers";
import { maskOwnerBotPhone } from "./privacy";

export type NumberCommand =
  | { type: "LIST" }
  | { type: "ADD"; phone: string | null }
  | { type: "REMOVE"; phone: string | null };

export function parseNumberCommand(raw: string): NumberCommand | null {
  const text = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
  if (/^(meus )?numeros( (do salao|cadastrados))?$/.test(text)) return { type: "LIST" };
  const match = text.match(
    /^(adicionar|cadastrar|liberar|remover|excluir) (?:o )?(?:numero|telefone)\b(.*)$/
  );
  if (!match) return null;
  const type = match[1] === "remover" || match[1] === "excluir" ? "REMOVE" : "ADD";
  return { type, phone: numbers.parseExtraPhone(match[2]) };
}

export async function describeNumbers(barbershopId: string): Promise<string> {
  const items = await numbers.listExtraNumbers(barbershopId);
  const lines = items.map((item) => `• ${maskOwnerBotPhone(item.normalizedPhone)}`);
  return (
    `Números extras (${items.length}/${MAX_EXTRA_WHATSAPP_NUMBERS}):\n` +
    `${lines.join("\n") || "Nenhum ainda."}\n\n` +
    "Para incluir: *adicionar número 11 99999-9999*\n" +
    "Para tirar: *remover número 11 99999-9999*"
  );
}

/** Executa e devolve o texto de resposta; erros de regra viram mensagem. */
export async function changeNumber(
  type: "ADD" | "REMOVE",
  barbershopId: string,
  phone: string
): Promise<string> {
  try {
    if (type === "ADD") {
      await numbers.addExtraNumber(barbershopId, phone);
      return "Número adicionado ✅\nPeça para essa pessoa mandar um *oi* aqui.";
    }
    const item = (await numbers.listExtraNumbers(barbershopId)).find(
      (entry) => entry.normalizedPhone === phone
    );
    if (!item) return "Esse número não está na lista. Envie *números* para conferir.";
    await numbers.removeExtraNumber(barbershopId, item.id);
    return "Número removido ✅ Ele não tem mais acesso.";
  } catch (error) {
    if (error instanceof AppError) return error.message;
    throw error;
  }
}
