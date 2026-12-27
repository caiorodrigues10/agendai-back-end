/** O que vai para o log nunca leva o telefone inteiro. */
export const maskPhone = (phone: string): string => `•••${phone.replace(/\D/g, "").slice(-4)}`;

export const safeText = (text: string): string => text.replace(/\d{8,}/g, (n) => `•••${n.slice(-4)}`).slice(0, 1_000);

/** Motivo que a Evolution manda junto de uma atualização. Na maioria das vezes não vem nenhum. */
export function webhookReason(data: Record<string, unknown>): string | undefined {
  const update = (data.update ?? {}) as Record<string, unknown>;
  const found = [data.messageStubParameters, update.messageStubParameters, data.error, data.reason]
    .flat()
    .filter((v) => v !== undefined && v !== null && v !== "")
    .map((v) => (typeof v === "object" ? JSON.stringify(v) : String(v)));
  return found.length ? safeText(Array.from(new Set(found)).join(", ")) : undefined;
}
