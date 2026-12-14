import "reflect-metadata";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { container } from "tsyringe";
import { ListQueueController } from "./ListQueueController";

describe("Histórico paginado da fila", () => {
  it("exige sessão e restringe o histórico ao salão autorizado", async () => {
    const execute = vi.fn(async () => []);
    const resolve = vi.spyOn(container, "resolve").mockReturnValue({ execute });
    const app = Fastify();
    app.decorateRequest("user", undefined);
    app.addHook("preHandler", async (request) => {
      if (request.headers.authorization) {
        request.user = { id: "owner", role: "OWNER", barbershopId: "shop-a" } as never;
      }
    });
    const controller = new ListQueueController();
    app.get("/queue", controller.handle.bind(controller));
    try {
      const base = "/queue?status=history&page=2&barbershopId=";
      expect((await app.inject(base + "shop-a")).statusCode).toBe(401);
      expect(execute).not.toHaveBeenCalled();
      expect(
        (await app.inject({ url: base + "shop-b", headers: { authorization: "test" } })).statusCode
      ).toBe(403);
      expect(execute).not.toHaveBeenCalled();
      expect(
        (await app.inject({ url: base + "shop-a", headers: { authorization: "test" } })).statusCode
      ).toBe(200);
      expect(execute).toHaveBeenCalledWith("shop-a", {
        statuses: ["COMPLETED", "CANCELLED"],
        historyPage: 2,
      });
    } finally {
      await app.close();
      resolve.mockRestore();
    }
  });
});
