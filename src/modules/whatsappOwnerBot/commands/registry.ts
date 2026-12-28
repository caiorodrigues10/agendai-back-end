import { agendaCommands } from "./agendaCommands";
import { clientCommands } from "./clientCommands";
import { caseCommands } from "./caseCommands";
import { financialCommands } from "./financialCommands";
import { invoiceCommands } from "./invoiceCommands";
import { staffCommands } from "./staffCommands";
import { inventoryCommands } from "./inventoryCommands";
import { reservationCommands } from "./reservationCommands";
import { serviceCommands } from "./serviceCommands";
import { marketingCommands } from "./marketingCommands";
import { operationCommands } from "./operationCommands";
import { accountCommands } from "./accountCommands";
import { clientPolicyCommands } from "./clientPolicyCommands";
import { closeDayCommands } from "./closeDayCommands";
import { howToCommands } from "./howToCommands";
import { helpCommands } from "./helpCommands";
import type { OwnerBotCommand, OwnerBotRiskClass } from "./types";

/**
 * Registry de comandos do assistente.
 *
 * Cada comando declara: id, categoria, classe de risco, gatilhos de
 * linguagem natural, exemplos e um handler fino que chama os use cases do
 * app. Nenhum comando fica sem classificação de risco — o teste
 * `commandRegistry.spec.ts` garante isso.
 */
export const OWNER_BOT_COMMANDS: OwnerBotCommand[] = [
  ...agendaCommands,
  ...closeDayCommands,
  ...howToCommands,
  ...clientCommands,
  ...caseCommands,
  ...financialCommands,
  ...invoiceCommands,
  ...staffCommands,
  ...inventoryCommands,
  ...reservationCommands,
  ...serviceCommands,
  ...marketingCommands,
  ...operationCommands,
  ...clientPolicyCommands,
  ...accountCommands,
  ...helpCommands,
];

/** Índice por id (execução após confirmação). */
export const OWNER_BOT_COMMANDS_BY_ID: Record<string, OwnerBotCommand> = Object.fromEntries(
  OWNER_BOT_COMMANDS.map((command) => [command.id, command])
);

/** Classe de risco por comando — usada na auditoria e na confirmação. */
export const OWNER_BOT_COMMAND_RISK: Record<string, OwnerBotRiskClass> = Object.fromEntries(
  OWNER_BOT_COMMANDS.map((command) => [command.id, command.risk])
);

export function getOwnerBotCommand(id: string): OwnerBotCommand | undefined {
  // Índice é snapshot do carregamento; o find cobre registros montados em
  // tempo de execução (testes) e mantém o registry como fonte da verdade.
  return OWNER_BOT_COMMANDS_BY_ID[id] ?? OWNER_BOT_COMMANDS.find((command) => command.id === id);
}

export * from "./types";
export * from "./catalog";
export * from "./access";
export { matchOwnerBotCommand, commandApplies } from "./matcher";
export { resolveOwnerBotPeriod, ownerBotToday } from "./periods";
export { formatBRL, formatBRLShort, formatPercent } from "./money";
export {
  extractOwnerBotAmount,
  extractOwnerBotPersonName,
  extractOwnerBotPhone,
  extractOwnerBotServiceName,
  extractOwnerBotSubject,
} from "./extractors";
