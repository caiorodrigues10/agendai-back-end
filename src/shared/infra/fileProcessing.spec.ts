import Fastify from "fastify";
import multipart from "@fastify/multipart";
import { describe, expect, it, vi } from "vitest";
import { registerFileProcessingLimit, runFileJob } from "./fileProcessing";

describe("Processamento de arquivos", () => {
  it("recusa uploads antes do buffer, mas continua atendendo a agenda", async () => {
    const app = Fastify();
    await app.register(multipart);
    registerFileProcessingLimit(app);
    const read = vi.fn();
    app.post("/upload", async (request) => {
      read();
      return (await (await request.file())?.toBuffer())?.toString();
    });
    app.post("/validate", { config: { processesSpreadsheet: true } }, async () => "ok");
    app.post("/booking", async () => "ok");
    const upload = () =>
      app.inject({
        method: "POST",
        url: "/upload",
        headers: { "content-type": "multipart/form-data; boundary=boundary" },
        payload:
          '--boundary\r\nContent-Disposition: form-data; name="file"; filename="a.csv"\r\nContent-Type: text/csv\r\n\r\na,b\r\n--boundary--\r\n',
      });
    try {
      await runFileJob(async () => {
        const busy = await upload();
        expect(busy.statusCode).toBe(503);
        expect(busy.headers["retry-after"]).toBe("5");
        expect(read).not.toHaveBeenCalled();
        expect((await app.inject({ method: "POST", url: "/validate" })).statusCode).toBe(503);
        expect((await app.inject({ method: "POST", url: "/booking" })).body).toBe("ok");
      });
      expect((await upload()).body).toBe("a,b");
    } finally {
      await app.close();
    }
  });

  it("mantém o job na espera durante a prévia e retoma se o HTTP falhar", async () => {
    const app = Fastify();
    registerFileProcessingLimit(app);
    const events: string[] = [];
    let job: Promise<number> | undefined;
    app.get("/preview", { config: { processesSpreadsheet: true } }, async () => {
      job = runFileJob(async () => events.push("job"));
      await Promise.resolve();
      events.push("preview");
      throw new Error("arquivo inválido");
    });
    try {
      expect((await app.inject("/preview")).statusCode).toBe(500);
      await job;
      expect(events).toEqual(["preview", "job"]);
    } finally {
      await app.close();
    }
  });

  it("serializa jobs aceitos e libera a vaga mesmo após falha", async () => {
    const events: number[] = [];
    const first = runFileJob(async () => {
      events.push(1);
      await Promise.resolve();
      events.push(2);
      throw new Error("falha");
    });
    const second = runFileJob(async () => events.push(3));
    const third = runFileJob(async () => events.push(4));
    await expect(first).rejects.toThrow("falha");
    await Promise.all([second, third]);
    expect(events).toEqual([1, 2, 3, 4]);
  });
});
