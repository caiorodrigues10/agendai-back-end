/// <reference types="vitest/globals" />
import {
	buildQueueRefreshPlan,
	parseRefreshArgs,
	refreshDemoQueue,
	type ActiveQueueItem,
} from "./refresh-demo-queue";

const NOW = new Date("2026-12-19T12:00:00.000Z");
const minutesAgo = (value: number) => new Date(NOW.getTime() - value * 60_000);

describe("refresh-demo-queue", () => {
	it("recalcula as esperas preservando a ordem e sem passar de --minutes", () => {
		const items: ActiveQueueItem[] = [
			{ id: "c", status: "WAITING", joinedAt: new Date("2026-12-14T22:54:00.000Z") },
			{ id: "a", status: "WAITING", joinedAt: new Date("2026-12-14T22:13:00.000Z") },
			{ id: "b", status: "WAITING", joinedAt: new Date("2026-12-14T22:13:30.000Z") },
		];
		const plan = buildQueueRefreshPlan(items, NOW, 24);
		expect(plan.map((update) => update.id)).toEqual(["a", "b", "c"]);
		expect(plan[0].joinedAt).toEqual(minutesAgo(24));
		expect(plan[1].joinedAt).toEqual(minutesAgo(14)); // 24 - 1*(21/2) arredondado
		expect(plan[2].joinedAt).toEqual(minutesAgo(3));
		expect(plan[0].estimatedStartAt).toEqual(new Date(NOW.getTime() + 8 * 60_000));
	});

	it("um único aguardando espera exatamente --minutes e quem está na cadeira chegou antes", () => {
		const plan = buildQueueRefreshPlan(
			[
				{ id: "w", status: "WAITING", joinedAt: minutesAgo(5000) },
				{ id: "c", status: "IN_CHAIR", joinedAt: minutesAgo(6000) },
			],
			NOW,
			20,
		);
		const chair = plan.find((update) => update.id === "c")!;
		const waiting = plan.find((update) => update.id === "w")!;
		expect(waiting.joinedAt).toEqual(minutesAgo(20));
		expect(chair.joinedAt.getTime()).toBeLessThan(waiting.joinedAt.getTime());
		expect(chair.calledAt).toEqual(minutesAgo(8));
	});

	it("valida os argumentos", () => {
		expect(parseRefreshArgs([])).toEqual({ minutes: 24 });
		expect(parseRefreshArgs(["--minutes=18", "--shop=Navalha"])).toEqual({ minutes: 18, shop: "Navalha" });
		expect(() => parseRefreshArgs(["--minutes=1"])).toThrow(/entre/);
		expect(() => parseRefreshArgs(["--shop-id=abc"])).toThrow(/UUID/);
		expect(() => parseRefreshArgs(["--x"])).toThrow(/desconhecido/);
	});

	it("bloqueia em produção e atualiza só itens ativos do salão escolhido", async () => {
		const shopId = "d8122a7c-1312-4c1d-b86e-a00c1572137b";
		const update = vi.fn((arg: unknown) => arg);
		const findMany = vi.fn().mockResolvedValue([
			{ id: "a", status: "WAITING", joinedAt: minutesAgo(7000) },
		]);
		const client: any = {
			queueItem: { findMany, update },
			$transaction: vi.fn().mockResolvedValue([]),
		};
		const result = await refreshDemoQueue(client, { shopId, minutes: 24 }, NOW);
		expect(result).toEqual({ shopId, updated: 1 });
		expect(findMany.mock.calls[0][0].where).toMatchObject({
			barbershopId: shopId,
			status: { in: ["WAITING", "IN_CHAIR"] },
			archivedAt: null,
		});
		expect(update).toHaveBeenCalledWith({ where: { id: "a" }, data: expect.objectContaining({ joinedAt: minutesAgo(24) }) });

		vi.stubEnv("NODE_ENV", "production");
		await expect(refreshDemoQueue(client, { shopId, minutes: 24 }, NOW)).rejects.toThrow(/produção/);
		vi.unstubAllEnvs();
	});
});
