import type { OwnerBotSegmentProfile } from "./types";
import { maskOwnerBotPhone } from "./privacy";

/**
 * Textos do assistente. Tudo em texto simples (WhatsApp), sem markdown —
 * o dono lê no celular, em tela pequena.
 */

/** A fila explicada para o dono, em linhas curtas. */
export const OWNER_BOT_QUEUE_GUIDE = [
  "💈 *Fila em 4 passos*",
  "1️⃣ Chegou sem hora? *encaixe*",
  "2️⃣ Chegou a vez? *chamar próximo*",
  "3️⃣ Terminou? *encerrar*",
  "4️⃣ Fim do dia? *encerrar todas*",
  "",
  "🚪 Desistiu? *tirar da fila*",
  "👀 Quem espera? *fila*",
  "💇 Mais de uma fila? *chamar próximo de cabelo*, *de manicure* ou *de cílios*",
].join("\n");

/** Reservas de produto: aparece no *menu*. */
export const OWNER_BOT_RESERVATION_GUIDE = [
  "📦 *Produtos reservados*",
  "Ver quem reservou: *reservas*",
  "Cliente levou: *retirou Maria pix* (registra a venda)",
  "Desistiu: *cancelar reserva Maria*",
  "Já levados: *retiradas*",
  "(troque Maria pelo nome do cliente)",
].join("\n");

/** O tutorial: vai nas boas-vindas e volta quando o dono envia "tutorial". */
export const OWNER_BOT_ESSENTIALS = [
  "*Tutorial rápido* 👇",
  "Escreva a palavra em negrito.",
  "",
  "📅 *Agenda*",
  "Ver o dia: *agenda*",
  "Ver vagas: *horários livres*",
  "Outro dia: *horários livres sexta*",
  "Marcar: *agendar* ou *encaixe* (se o serviço tiver adicional, eu pergunto)",
  "Mudar: *remarcar*",
  "Desmarcar: *cancelar*",
  "",
  OWNER_BOT_QUEUE_GUIDE,
  "",
  "✅ Se eu perguntar: *1* sim, *2* não",
  "❓ Dúvida: *como funciona a fila*",
  "🔁 Ver de novo: *tutorial*",
  "📋 Tudo: *menu*",
].join("\n");

export const OWNER_BOT_MESSAGES = {
  welcome: (shopName: string, ownerName: string) =>
    `Oi, ${ownerName.split(" ")[0]}! 👋 Sou o assistente do ${shopName}.\n\n` +
    `${OWNER_BOT_ESSENTIALS}\n\n` +
    `Ficou com dúvida? Envie *ajuda*.`,

  help: (shopName: string, profile: OwnerBotSegmentProfile, extraLines: string[] = []) =>
    [
      `Comandos do assistente do ${shopName}:`,
      "",
      "*agendar* — criar um horário",
      "*agenda* — ver os horários de hoje",
      "*horários livres* — ver as vagas",
      "*cancelar* — cancelar um horário",
      "*remarcar* — mudar data ou hora",
      "*check-in* — registrar a chegada do cliente",
      "*chamar próximo* — chamar quem é o próximo da fila",
      "*chamar próximo de cabelo* (ou manicure, cílios) — quando há mais de uma fila",
      "*encerrar* — finalizar um atendimento",
      "*tirar da fila* — remover quem foi embora, sem cobrar",
      "*encerrar todas* — fechar tudo o que ficou aberto hoje",
      "*falta* — marcar que o cliente não compareceu",
      "*encaixe* — colocar alguém na fila agora",
      "*como funciona a fila* — passo a passo",
      "*ajuda* — mostrar esta lista",
      ...extraLines,
      "",
      "Responda com o número da opção ou escreva o que precisa.",
    ].join("\n"),

  notLinked: () =>
    "Oi! 👋 Não encontrei um estabelecimento com este número.\n\n" +
    "1. Abra o AgendaJá em Configurações > Estabelecimento\n" +
    "2. Salve este número no telefone do salão\n" +
    "3. Volte aqui e envie *oi*",

  notLinkedQuiet: () =>
    "Para ativar, abra Configurações > WhatsApp no AgendaJá e toque em *Abrir WhatsApp e ativar*.",

  linkInvalidCode: () =>
    "Esse código não vale mais ⏳\nVolte em Configurações > WhatsApp e toque em *Abrir WhatsApp e ativar* para enviar um novo.",

  linkTooManyAttempts: () =>
    "Foram muitas tentativas. Volte em Configurações > WhatsApp e toque em *Abrir WhatsApp e ativar*.",

  linkPhoneMismatch: (masked: string) =>
    `Quase lá! Você escreveu de outro número. O do salão termina em ${masked}.\n` +
    "Envie pelo WhatsApp do salão ou troque o telefone em Configurações > Estabelecimento.",

  linkSuccess: (shopName: string, ownerName: string, masked: string) =>
    `Tudo certo, ${ownerName.split(" ")[0]}! ✅ Este número (${masked}) agora fala com o ${shopName}.\n\n` +
    `${OWNER_BOT_ESSENTIALS}\n\n` +
    `Se precisar de instruções, envie *ajuda*.`,

  alreadyLinked: (shopName: string) =>
    `Você já está conectado ao ${shopName} ✅\nEnvie *agenda* para ver o dia, *horários livres* para ver as vagas ou *menu* para as opções.`,

  subscriptionBlocked: () =>
    "Seu plano está sem acesso ativo. Regularize a assinatura para usar o assistente por aqui.",

  unlinked: () =>
    "Vínculo desfeito. Se você mandar outra mensagem deste número, eu reconheço o salão de novo. Para desligar o assistente, bloqueie em Configurações > WhatsApp.",

  switchShop: (shopName: string) => `Agora estou falando com o ${shopName}.`,

  activeShop: (shopName: string) => `Estabelecimento ativo: ${shopName}`,

  cancelledFlow: () => "Tudo bem, parei por aqui. 👍\nEnvie *menu* quando quiser.",

  unknown: () =>
    "Não entendi 🤔\nVocê pode escrever, por exemplo:\n• *agendar*\n• *agenda de hoje*\n• *horários livres*\n• *faturamento do mês*\n\nOu envie *menu* para ver as opções e *ajuda* para saber como pedir.",

  evolutionOffline: () =>
    "O WhatsApp da plataforma está indisponível agora. Tente novamente em alguns instantes.",

  agendaEmpty: () =>
    "📅 Nenhum horário hoje.\nPara ver as vagas, envie *horários livres*.\nPara marcar um cliente, envie *agendar*.",

  agendaHeader: (shopName: string, label: string) => `Agenda de ${shopName} — ${label}:`,

  agendaItem: (
    index: number,
    time: string,
    clientName: string,
    serviceName: string,
    status: string
  ) => `${index}. ${time} — ${clientName} (${serviceName}) [${status}]`,

  servicesHeader: (serviceNoun: string) => `Qual ${serviceNoun}? Responda com o número ou o nome:`,

  serviceItem: (index: number, name: string) => `${index}. ${name}`,

  appointmentsHeader: (actionLabel: string) =>
    `Qual horário você quer ${actionLabel}? Responda com o número ou o nome do cliente:`,

  appointmentItem: (
    index: number,
    time: string,
    clientName: string,
    serviceName: string
  ) => `${index}. ${time} — ${clientName} (${serviceName})`,

  askDate: () =>
    "📅 Para que dia?\nResponda *hoje*, *amanhã* ou digite a data que você quer.\n\n_Só um exemplo de formato: 28/10_",

  invalidDate: () =>
    "Não entendi essa data 🤔\nResponda *hoje*, *amanhã* ou o dia e o mês.\n\n_Só um exemplo de formato: 28/10_",

  askTime: () =>
    "🕒 Que horas? Digite o horário que você quer.\n\n_Só um exemplo de formato: 14:30_",

  invalidTime: () =>
    "Não entendi esse horário 🤔\nDigite a hora que você quer.\n\n_Só um exemplo de formato: 14:30_",

  pastTime: (time: string) =>
    `O horário ${time} de hoje já passou ⏰\nDigite um horário mais tarde, ou envie *parar* para recomeçar.`,

  askClientName: () => "👤 Qual o nome do cliente?",

  invalidClientName: () =>
    "Isso não parece um nome 🤔\nDigite o nome do cliente, ou envie *parar* para sair.",

  closedDay: () =>
    "O estabelecimento está fechado nesse dia 🚫\nDigite outro dia, ou envie *parar* para sair.",

  slotRejected: (reason: string) =>
    `${reason} 🚫\nDigite outro horário, ou envie *parar* para sair.`,

  askClientPhone: () =>
    "📱 Qual o WhatsApp do cliente?\nDigite o DDD e o número.\n\n_Só um exemplo de formato: 11 9XXXX-XXXX_",

  invalidPhone: () =>
    "Não consegui ler esse número 🤔\nDigite o DDD e o número, sem o nome.\n\n_Só um exemplo de formato: 11 9XXXX-XXXX_",

  askAuxiliary: (kind: "pet" | "vehicle") =>
    kind === "pet" ? "Qual o nome do pet?" : "Qual a placa do veículo?",

  askConfirmation: (summary: string) =>
    `${summary}\n\nConfirma? Responda 1-Sim ou 2-Não.`,

  confirmed: (summary: string) => `Pronto! ${summary}`,

  scheduleSuccess: (
    clientName: string,
    dateLabel: string,
    time: string,
    serviceName: string
  ) =>
    `Agendado! ✅ ${clientName} — ${serviceName}, ${dateLabel} às ${time}.`,

  cancelSuccess: (summary: string) => `❌ Horário cancelado: ${summary}`,

  rescheduleSuccess: (summary: string) => `🔁 Horário remarcado: ${summary}`,

  checkInSuccess: (summary: string) => `Check-in registrado: ${summary}`,

  completeSuccess: (summary: string) => `Atendimento encerrado: ${summary}`,

  noShowSuccess: (summary: string) => `Falta registrada: ${summary}`,

  walkInSuccess: (summary: string) =>
    `Cliente na fila: ${summary}\n\n💡 Quando chegar a vez, envie *chamar próximo*.`,

  nextClient: (summary: string | null) =>
    summary
      ? `Próximo da fila: ${summary}. Envie "chamar próximo" para chamar.`
      : "Não há mais ninguém na fila por enquanto.",

  slotUnavailable: () =>
    "Esse horário já está ocupado 😕\nEscreva outro horário ou envie *agenda* para ver o dia.",

  serviceRequired: () => "Escolha um serviço da lista (respondendo com o número).",

  appointmentRequired: () => "Escolha um horário da lista (respondendo com o número).",

  invalidSelection: (labels: string[] = []) =>
    labels.length
      ? `Não encontrei essa opção 🤔\nResponda com o *número* ou o *nome*:\n\n${labels
          .map((label, index) => `${index + 1}. ${label}`)
          .join("\n")}`
      : "Essa opção não existe 🤔\nResponda com o número ou o nome que está na lista.",

  ambiguousSelection: (labels: string[], indexes: number[]) =>
    `Encontrei mais de uma opção 🤔 Qual delas? Responda com o número:\n\n${indexes
      .map((index) => `${index}. ${labels[index - 1]}`)
      .join("\n")}`,
} as const;

/** Rótulo de data em pt-BR a partir de "YYYY-MM-DD". */
export function formatDateLabel(isoDate: string): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  if (!year || !month || !day) return isoDate;
  const date = new Date(Date.UTC(year, month - 1, day));
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "UTC",
    day: "2-digit",
    month: "2-digit",
  }).format(date);
}

/** Rótulo de dia relativo ("hoje", "amanhã"). */
export function formatRelativeDateLabel(isoDate: string, todayIso: string): string {
  const tomorrow = new Date(`${todayIso}T00:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  if (isoDate === todayIso) return "hoje";
  if (isoDate === tomorrow.toISOString().slice(0, 10)) return "amanhã";
  return formatDateLabel(isoDate);
}

/** Máscara canônica de telefone: preserva apenas os quatro últimos dígitos. */
export function maskPhone(phone: string): string {
  return maskOwnerBotPhone(phone);
}
