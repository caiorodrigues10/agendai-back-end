import { queueAreaKey } from "@/modules/queue/utils/queueArea";
import { SERVICE_AREA_LABELS, type ServiceAreaKey } from "@/modules/barbershops/utils/serviceAreas";
import { askedArea } from "./freeTimes";

export type QueueKey = ServiceAreaKey | "OTHER";

const ORDER: QueueKey[] = ["HAIR", "NAILS", "LASH", "OTHER"];
const WORD: Record<QueueKey, string> = { HAIR: "cabelo", NAILS: "manicure", LASH: "cílios", OTHER: "outros" };

export const queueLabel = (key: QueueKey) => (key === "OTHER" ? "Outros" : SERVICE_AREA_LABELS[key]);

/** Fila citada pelo dono ("chamar o próximo de cabelo"). */
export const askedQueue = (text: string): QueueKey | null =>
  askedArea(text) ?? (/\boutros\b/i.test(text) ? "OTHER" : null);

export function byQueue<T>(items: T[], areaOf: (item: T) => string | null | undefined, segment: string) {
  return ORDER.map((key) => ({
    key,
    items: items.filter((item) => queueAreaKey(areaOf(item), segment) === key),
  })).filter((group) => group.items.length);
}

/** Pergunta de qual fila, com o primeiro nome de cada uma. */
export function chooseQueueText(groups: Array<{ key: QueueKey; first: string }>): string {
  return [
    "Tem gente esperando em mais de uma fila:",
    ...groups.map((group) => `• ${queueLabel(group.key)}: ${group.first}`),
    "",
    `Diga qual chamar: ${groups.map((group) => `*chamar próximo de ${WORD[group.key]}*`).join(" ou ")}.`,
  ].join("\n");
}
