/**
 * Deixa os negócios de demonstração "funcionando agora" (para prints/demos fora do expediente).
 *
 * Para cada salão selecionado, no fuso horário dele:
 *   1. status manual = OPEN (vale até o fim do dia) e fila reaberta;
 *   2. expediente de HOJE passa a cobrir o horário atual (só o dia da semana de hoje,
 *      só se o atual não cobrir; horários que já cobrem não são alterados);
 *   3. agenda dos profissionais de HOJE ativa no mesmo intervalo;
 *   4. fila ativa renovada em torno de "agora" (mesma lógica de demo:queue-refresh).
 *
 * Uso:
 *   npm run demo:open-all                      todos os negócios do seed de demonstração
 *   npm run demo:open-all -- --shop=Navalha    filtra por nome
 *   npm run demo:open-all -- --shop-id=<uuid>
 *   npm run demo:open-all -- --all             todos os salões do banco, não só os do seed
 *   npm run demo:open-all -- --minutes=15      espera do primeiro da fila
 *
 * Bloqueado em produção. Sem DATABASE_URL usa o banco local do iniciar.sh (porta 5442).
 * O status manual expira à meia-noite: rode de novo no dia seguinte.
 */
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { looksLikeProductionEnvironment } from "../src/shared/utils/productionEnvironment";
import {
	minutesInTimeZone,
	timeToMinutes,
	weekdayInTimeZone,
} from "../src/modules/barbershops/utils/shopOpenState";
import { buildQueueRefreshPlan, type ActiveQueueItem } from "./refresh-demo-queue";

const DEMO_SHOP_ID_PREFIX = "d1a0b001-";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface OpenArgs {
	shop?: string;
	shopId?: string;
	all: boolean;
	minutes: number;
}

export function parseOpenArgs(argv: string[]): OpenArgs {
	const args: OpenArgs = { all: false, minutes: 24 };
	for (const arg of argv) {
		if (arg === "--all") args.all = true;
		else if (arg.startsWith("--shop-id=")) {
			const value = arg.slice("--shop-id=".length).trim();
			if (!UUID_PATTERN.test(value)) throw new Error("--shop-id precisa ser um UUID válido");
			args.shopId = value;
		} else if (arg.startsWith("--shop=")) args.shop = arg.slice("--shop=".length).trim();
		else if (arg.startsWith("--minutes=")) {
			const value = Number(arg.slice("--minutes=".length));
			if (!Number.isInteger(value) || value < 3 || value > 180) {
				throw new Error("--minutes precisa ser um inteiro entre 3 e 180");
			}
			args.minutes = value;
		} else throw new Error(`Argumento desconhecido: ${arg}`);
	}
	return args;
}

export interface Hours {
	isOpen: boolean;
	openTime: string;
	closeTime: string;
}

/**
 * Devolve o expediente de hoje já cobrindo `nowMinutes`. Se o atual já cobre,
 * devolve igual. Expediente que passa da meia-noite (fechamento < abertura) conta
 * como cobrindo quando agora >= abertura ou agora < fechamento.
 */
export function coverNow(current: Hours | null | undefined, nowMinutes: number): Hours {
	const open = current?.openTime || "09:00";
	const close = current?.closeTime || "19:00";
	const o = timeToMinutes(open);
	const c = timeToMinutes(close);
	const overnight = c < o;
	const covers = overnight ? nowMinutes >= o || nowMinutes < c : nowMinutes >= o && nowMinutes < c;
	if (current?.isOpen && covers) return { isOpen: true, openTime: open, closeTime: close };
	return {
		isOpen: true,
		openTime: !overnight && nowMinutes >= o && current?.isOpen ? open : "00:00",
		closeTime: !overnight && nowMinutes < c && current?.isOpen ? close : "23:59",
	};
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

async function pickShops(client: any, args: OpenArgs): Promise<Array<{ id: string; name: string; timezone: string }>> {
	const rows: Array<{ id: string; name: string; timezone: string }> = await client.$queryRaw`
		SELECT id::text AS id, name, timezone FROM barbershops ORDER BY name
	`;
	if (args.shopId) return rows.filter((row) => row.id === args.shopId);
	let list = args.all ? rows : rows.filter((row) => row.id.startsWith(DEMO_SHOP_ID_PREFIX));
	if (args.shop) list = list.filter((row) => row.name.toLowerCase().includes(args.shop!.toLowerCase()));
	return list;
}

export async function openDemoShops(client: any, args: OpenArgs, now: Date = new Date()) {
	if (looksLikeProductionEnvironment()) {
		throw new Error("Abertura de negócios de demonstração bloqueada em ambiente de produção");
	}
	const shops = await pickShops(client, args);
	if (!shops.length) throw new Error("Nenhum salão encontrado para esse filtro.");

	const report: Array<{ name: string; hours: string; queue: number }> = [];
	for (const shop of shops) {
		const tz = shop.timezone || "America/Sao_Paulo";
		const dayOfWeek = weekdayInTimeZone(now, tz);
		const nowMinutes = minutesInTimeZone(now, tz);

		const current = await client.schedule.findUnique({
			where: { barbershopId_dayOfWeek: { barbershopId: shop.id, dayOfWeek } },
			select: { isOpen: true, openTime: true, closeTime: true },
		});
		const hours = coverNow(current, nowMinutes);
		await client.schedule.upsert({
			where: { barbershopId_dayOfWeek: { barbershopId: shop.id, dayOfWeek } },
			update: hours,
			create: { barbershopId: shop.id, dayOfWeek, ...hours },
		});
		await client.barbershop.update({
			where: { id: shop.id },
			data: { manualStatus: "OPEN", manualStatusSetAt: now, queueClosedAt: null },
		});
		await client.staffSchedule.updateMany({
			where: { barbershopId: shop.id, dayOfWeek },
			data: { isActive: true, startTime: hours.openTime, endTime: hours.closeTime },
		});

		const items: ActiveQueueItem[] = await client.queueItem.findMany({
			where: { barbershopId: shop.id, status: { in: ["WAITING", "IN_CHAIR"] }, archivedAt: null },
			select: { id: true, status: true, joinedAt: true },
		});
		const plan = buildQueueRefreshPlan(items, now, args.minutes);
		if (plan.length) {
			await client.$transaction(plan.map(({ id, ...data }) => client.queueItem.update({ where: { id }, data })));
		}
		report.push({ name: shop.name, hours: `${hours.openTime}–${hours.closeTime}`, queue: plan.length });
	}
	return report;
}

export function isDirectExecution(): boolean {
	const entry = process.argv[1];
	return typeof entry === "string" && /open-demo-shops\.(ts|js|mts|cts|mjs)$/.test(entry);
}

async function main() {
	const args = parseOpenArgs(process.argv.slice(2));
	const client = createClient();
	try {
		const report = await openDemoShops(client, args);
		for (const row of report) console.log(`✅ ${row.name}: aberto agora (${row.hours} hoje), ${row.queue} na fila`);
		console.log(`\n${report.length} negócio(s) abertos. Atualize a página (F5).`);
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
