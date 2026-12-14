import cron from "node-cron";

/**
 * Lê a expressão cron de uma variável de ambiente. Se a variável estiver
 * ausente ou inválida, usa o valor padrão (nunca derruba o boot).
 */
export function resolveCronSchedule(envName: string, fallback: string): string {
  const raw = process.env[envName]?.trim();
  if (!raw) return fallback;
  const canValidate = typeof cron.validate === "function";
  if (canValidate && !cron.validate(raw)) {
    console.warn(`[cron] ${envName}="${raw}" inválida — usando "${fallback}"`);
    return fallback;
  }
  return raw;
}