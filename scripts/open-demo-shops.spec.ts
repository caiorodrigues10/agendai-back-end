/// <reference types="vitest/globals" />
import { coverNow, parseOpenArgs } from "./open-demo-shops";

describe("coverNow", () => {
	it("mantém o expediente quando já cobre o horário", () => {
		expect(coverNow({ isOpen: true, openTime: "09:00", closeTime: "19:00" }, 12 * 60)).toEqual({
			isOpen: true,
			openTime: "09:00",
			closeTime: "19:00",
		});
	});
	it("abre desde 00:00 quando é madrugada e o salão abre às 09:00", () => {
		expect(coverNow({ isOpen: true, openTime: "09:00", closeTime: "19:00" }, 50)).toEqual({
			isOpen: true,
			openTime: "00:00",
			closeTime: "19:00",
		});
	});
	it("estende o fechamento até 23:59 quando já passou do horário", () => {
		expect(coverNow({ isOpen: true, openTime: "09:00", closeTime: "19:00" }, 21 * 60)).toEqual({
			isOpen: true,
			openTime: "09:00",
			closeTime: "23:59",
		});
	});
	it("dia fechado vira 00:00–23:59", () => {
		expect(coverNow({ isOpen: false, openTime: "09:00", closeTime: "19:00" }, 600)).toEqual({
			isOpen: true,
			openTime: "00:00",
			closeTime: "23:59",
		});
	});
	it("sem expediente cadastrado cria 00:00–23:59", () => {
		expect(coverNow(null, 50)).toEqual({ isOpen: true, openTime: "00:00", closeTime: "23:59" });
	});
});

describe("parseOpenArgs", () => {
	it("aceita filtros e rejeita argumento desconhecido", () => {
		expect(parseOpenArgs(["--all", "--minutes=15"])).toEqual({ all: true, minutes: 15 });
		expect(() => parseOpenArgs(["--x"])).toThrow();
	});
});
