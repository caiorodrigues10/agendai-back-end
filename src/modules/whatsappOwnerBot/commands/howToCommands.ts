/** "Como faço para…?": passo a passo curto, sem executar nada. */
import { OWNER_BOT_QUEUE_GUIDE } from "../messages";
import type { OwnerBotCommand } from "./types";

const HOW =
  "(como (eu )?(faco|fazer|faz|funciona|usar|usa|uso)|como (chamo|chamar|encerro|encerrar|finalizo|finalizar|tiro|tirar|coloco|colocar|agendo|agendar|marco|marcar|remarco|remarcar|cancelo|cancelar)|me ensina|me explica|ensina|explica|tutorial|dicas? (de|da|do|das|sobre))";
const TOPIC =
  "(filas?|chamar|chamo|proximo|encerr\\w*|finaliz\\w*|tirar|tiro|encaixe|agendar|agendo|marcar|marco|remarc\\w*|cancel\\w*|horarios? livres?|vagas|adicion\\w*)";

/** Ordem importa: o assunto mais específico vem antes. */
const ANSWERS: Array<[RegExp, string]> = [
  [/todas|tudo|fim do dia|fechar o dia/, "🏁 *Fechar o dia*\n\n1. Envie *encerrar todas*.\n2. Leia o resumo antes de confirmar.\n3. Responda 1 para confirmar ou 2 para voltar.\n\nQuem faltou ou foi embora deve ser resolvido antes (*falta* ou *tirar da fila*), senão entra no faturamento."],
  [/tirar|tiro|desist|foi embora/, "🚪 *Tirar da fila*\n\n1. Envie *tirar da fila*.\n2. Escolha a pessoa.\n3. Confirme com 1.\n\nNada é cobrado."],
  [/encerr|finaliz/, "✅ *Encerrar um atendimento*\n\n1. Envie *encerrar*.\n2. Escolha a pessoa.\n3. Informe valor e pagamento, se eu perguntar.\n4. Confirme.\n\nEla sai da fila."],
  [/chama|proximo/, "📣 *Chamar o próximo*\n\n1. Envie *chamar próximo*.\n2. Confira o nome e responda 1.\n3. Quando terminar, envie *encerrar*.\n\nCom mais de uma fila, diga qual: *chamar próximo de cabelo*, *de manicure* ou *de cílios*."],
  [/encaixe/, "➕ *Encaixe (sem hora marcada)*\n\nEnvie *encaixe* e responda o que eu perguntar. A pessoa entra na fila."],
  [/fila/, OWNER_BOT_QUEUE_GUIDE],
  [/adicion/, "✨ *Adicionais*\n\n1. Envie *agendar* e escolha o serviço.\n2. Se ele tiver adicionais, responda os números (ex.: *1 e 2*) ou *pular*.\n3. O tempo e o preço entram na conta.\n\nO cadastro dos adicionais é feito no painel."],
  [/remarc/, "🔁 *Remarcar*\n\nEnvie *remarcar*, escolha o horário e diga o novo dia e hora."],
  [/cancel/, "❌ *Cancelar*\n\nEnvie *cancelar*, escolha o horário e confirme."],
  [/agend|marc/, "➕ *Agendar*\n\nEnvie *agendar*. Eu pergunto serviço, dia, hora e cliente. Se o serviço tiver adicional, ofereço antes do dia."],
  [/livre|vaga/, "🟢 *Vagas*\n\nEnvie *horários livres*, *horários livres amanhã* ou *horários livres sexta*."],
];

export const howToCommands: OwnerBotCommand[] = [
  {
    id: "help.howto",
    category: "CONTA",
    risk: "READ",
    triggers: [new RegExp(`^(?=.*\\b${HOW}\\b)(?=.*\\b${TOPIC}\\b).*$`)],
    keywords: ["como", "tutorial"],
    description: "Passo a passo de uma função",
    examples: ["como funciona a fila", "como faço para chamar o próximo"],
    async run(_ctx, entities) {
      const text = (entities.raw ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      const found = ANSWERS.find(([pattern]) => pattern.test(text));
      return { text: found?.[1] ?? OWNER_BOT_QUEUE_GUIDE };
    },
  },
];
