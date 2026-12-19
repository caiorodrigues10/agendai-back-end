/**
 * Renova os horários da fila de demonstração (para tirar prints).
 *
 * A fila guarda `joinedAt` como data absoluta: um seed rodado há dias deixa
 * "Esperando há 122h06" na tela. Este script reancora os itens ativos da fila
 * (WAITING e IN_CHAIR, não arquivados) em torno de "agora", preservando a
 * ordem atual: o primeiro da fila espera `--minutes` (padrão 24) e cada
 * seguinte espera menos, até ~3 min. Não cria nem apaga itens.
 *
 * Uso:
 *   npm run demo:queue-refresh                    detecta o salão sozinho
 *   npm run demo:queue-refresh -- --shop=Navalha  filtra pelo nome do salão
 *   npm run demo:queue-refresh -- --shop-id=<uuid>
 *   npm run demo:queue-refresh -- --minutes=18    espera do primeiro da fila
 *
 * Bloqueado em produção. Sem DATABASE_URL, usa o banco local do iniciar.sh
 * (localhost:5442). Rode de novo antes de cada sessão de prints.
 */
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { looksLikeProductionEnvironment } from "../src/shared/utils/productionEnvironment";

const DEFAULT_FIRST_WAIT_MINUTES = 24;
const MIN_WAIT_MINUTES = 3;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RefreshArgs {
	shop?: string;
	shopId?: string;
	minutes: number;
}

export interface ActiveQueueItem {
	id: string;
	status: "WAITING" | "IN_CHAIR";
	joinedAt: Date;
}

export interface QueueItemUpdate {
	id: string;
	joinedAt: Date;
	calledAt?: Date;
	estimatedStartAt?: Date;
}

export function parseRefreshArgs(argv: string[]): RefreshArgs {
	const args: RefreshArgs = { minutes: DEFAULT_FIRST_WAIT_MINUTES };
	for (const arg of argv) {
		if (arg.startsWith("--shop-id=")) {
			const value = arg.slice("--shop-id=".length).trim();
			if (!UUID_PATTERN.test(value)) throw new Error("--shop-id precisa ser um UUID válido");
			args.shopId = value;
		} else if (arg.startsWith("--shop=")) {
			args.shop = arg.slice("--shop=".length).trim();
		} else if (arg.startsWith("--minutes=")) {
			const value = Number(arg.slice("--minutes=".length));
			if (!Number.isInteger(value) || value < MIN_WAIT_MINUTES || value > 180) {
				throw new Error(`--minutes precisa ser um inteiro entre ${MIN_WAIT_MINUTES} e 180`);
			}
			args.minutes = value;
		} else {
			throw new Error(`Argumento desconhecido: ${arg}`);
		}
	}
	return args;
}

/**
 * Calcula os novos horários. Quem está na cadeira entra primeiro (chegou antes
 * de todos); os aguardando recebem esperas decrescentes na ordem original.
 */
export function buildQueueRefreshPlan(
	items: ActiveQueueItem[],
	now: Date,
	firstWaitMinutes: number = DEFAULT_FIRST_WAIT_MINUTES,
): QueueItemUpdate[] {
	const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
	const ahead = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
	const byJoined = [...items].sort(
		(a, b) => a.joinedAt.getTime() - b.joinedAt.getTime() || a.id.localeCompare(b.id),
	);
	const updates: QueueItemUpdate[] = [];

	for (const item of byJoined.filter((entry) => entry.status === "IN_CHAIR")) {
		updates.push({ id: item.id, joinedAt: ago(firstWaitMinutes + 15), calledAt: ago(8) });
	}

	const waiting = byJoined.filter((entry) => entry.status === "WAITING");
	waiting.forEach((item, index) => {
		const wait =
			waiting.length === 1
				? firstWaitMinutes
				: Math.round(firstWaitMinutes - (index * (firstWaitMinutes - MIN_WAIT_MINUTES)) / (waiting.length - 1));
		updates.push({ id: item.id, joinedAt: ago(wait), estimatedStartAt: ahead(8 + index * 12) });
	});
	return updates;
}

function resolveConnectionString(): string {
	if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
	const password = process.env.POSTGRES_PASSWORD || "agendai123";
	return `postgresql://agendai:${encodeURIComponent(password)}@localhost:5442/agendai`;
}

function createClient() {
	const pool = new Pool({ connectionString: resolveConnectionString() });
	const adapter = new PrismaPg(pool as any);
	return new PrismaClient({ adapter: adapter as any } as any);
}

async function pickShopId(client: any, args: RefreshArgs): Promise<string> {
	if (args.shopId) return args.shopId;
	const rows: Array<{ id: string; name: string; total: bigint | number }> = await client.$queryRaw`
		SELECT b.id::text AS id, b.name, COUNT(*) AS total
		FROM queue q
		JOIN barbershops b ON b.id = q."barbershopId"
		WHERE q.status IN ('WAITING', 'IN_CHAIR') AND q."archivedAt" IS NULL
		GROUP BY b.id, b.name
		ORDER BY COUNT(*) DESC, b.name
	`;
	const wanted = args.shop?.toLowerCase();
	const matches = wanted ? rows.filter((row) => row.name.toLowerCase().includes(wanted)) : rows;
	if (matches.length === 1) return matches[0].id;
	const list = (matches.length ? matches : rows)
		.map((row) => `  --shop-id=${row.id}   ${row.name} (${Number(row.total)} na fila)`)
		.join("\n");
	if (!rows.length) throw new Error("Nenhum salão com itens ativos na fila.");
	throw new Error(
		`${matches.length ? "Mais de um salão combina" : "Nenhum salão combina com --shop"}. Escolha um:\n${list}`,
	);
}

export async function refreshDemoQueue(client: any, args: RefreshArgs, now: Date = new Date()) {
	if (looksLikeProductionEnvironment()) {
		throw new Error("Renovação da fila bloqueada em ambiente de produção");
	}
	const shopId = await pickShopId(client, args);
	const items: ActiveQueueItem[] = await client.queueItem.findMany({
		where: { barbershopId: shopId, status: { in: ["WAITING", "IN_CHAIR"] }, archivedAt: null },
		select: { id: true, status: true, joinedAt: true },
	});
	const plan = buildQueueRefreshPlan(items, now, args.minutes);
	await client.$transaction(
		plan.map(({ id, ...data }) => client.queueItem.update({ where: { id }, data })),
	);
	return { shopId, updated: plan.length };
}

export function isDirectExecution(): boolean {
	const entry = process.argv[1];
	return typeof entry === "string" && /refresh-demo-queue\.(ts|js|mts|cts|mjs)$/.test(entry);
}

async function main() {
	const args = parseRefreshArgs(process.argv.slice(2));
	const client = createClient();
	try {
		const { shopId, updated } = await refreshDemoQueue(client, args);
		console.log(`✅ Fila renovada: ${updated} item(ns) no salão ${shopId}. Atualize a página (F5).`);
	} finally {
		await client.$disconnect();
	}
}

if (isDirectExecution()) {
	main().catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	});
}
