/** Histórico de conexão de cada número (últimos 500 eventos), guardado em outreach_settings. */
import { getModuleLogger } from "@/shared/utils/logger";
import { getOutreachConfig } from "./outreachConfig";
import { isOutreachInstance } from "./outreachNumbers";

const logger = getModuleLogger("outreach:connection");
const db = async () => (await import("@/libs/prismaClient")).prisma;
const KEEP = 500;

export interface ConnectionEvent { state: "open" | "close"; at: string; reason: string | null }

const rowId = (channel?: string) => `conn:${channel || "main"}`;

async function load(channel?: string): Promise<ConnectionEvent[]> {
  const row = await (await db()).outreachSetting.findUnique({ where: { id: rowId(channel) } });
  return (row?.data as { events?: ConnectionEvent[] } | undefined)?.events ?? [];
}

export async function recordConnection(channel: string | undefined, state: string, reason: string | null = null): Promise<void> {
  if (state !== "open" && state !== "close") return;
  const events = await load(channel);
  const last = events[events.length - 1];
  // Só grava mudança. Número que nunca conectou não conta como "desconectado".
  if (last?.state === state || (!last && state === "close")) return;
  const data = { events: [...events, { state, at: new Date().toISOString(), reason }].slice(-KEEP) as object[] };
  const id = rowId(channel);
  await (await db()).outreachSetting.upsert({ where: { id }, create: { id, data }, update: { data } });
  const info = { channel: channel || "main", reason };
  if (state === "open") logger.info(info, "Número de divulgação conectado");
  else logger.warn(info, "Número de divulgação desconectado");
}

export async function getConnectionLog(channel?: string, limit = 50): Promise<ConnectionEvent[]> {
  return (await load(channel)).reverse().slice(0, limit);
}

export async function handleConnectionEvent(instanceName: string, data: Record<string, unknown>): Promise<boolean> {
  const base = getOutreachConfig().instanceName;
  if (!base || !(await isOutreachInstance(instanceName))) return false;
  const state = String(data.state ?? "").toLowerCase();
  const code = Number(data.statusReason);
  const reason = state === "close" && code
    ? code === 401 ? "sessão encerrada no celular (código 401)" : code === 403 ? "o WhatsApp bloqueou esta sessão (código 403); o número pode ter sido banido"
    : `código ${code}`
    : null;
  await recordConnection(instanceName === base ? undefined : instanceName.slice(base.length + 1), state, reason);
  return true;
}
