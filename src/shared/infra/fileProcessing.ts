import type { FastifyInstance } from "fastify";

declare module "fastify" {
  interface FastifyContextConfig {
    processesSpreadsheet?: boolean;
  }
}

// A API e os dois consumidores BullMQ podem compartilhar o mesmo processo.
// Apenas jobs já aceitos aguardam aqui, sem manter uploads HTTP na memória.
let tail: Promise<void> | undefined;

export async function runFileJob<T>(work: () => Promise<T>): Promise<T> {
  const previous = tail;
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  tail = current;
  try {
    if (previous) await previous;
    return await work();
  } finally {
    if (tail === current) tail = undefined;
    release();
  }
}

export function registerFileProcessingLimit(app: FastifyInstance): void {
  app.addHook("onRoute", (route) => {
    const spreadsheet = route.config?.processesSpreadsheet;
    if (!spreadsheet && (route.method === "GET" || route.method === "HEAD")) return;
    const handle = route.handler;
    route.handler = function (request, reply) {
      if (!spreadsheet && !request.isMultipart?.()) {
        return handle.call(this, request, reply);
      }
      if (tail) {
        return reply.header("Retry-After", "5").code(503).send({
          success: false,
          code: "FILE_PROCESSING_BUSY",
          message: "Há outro arquivo em processamento. Tente novamente em alguns segundos.",
        });
      }
      return runFileJob(async () => handle.call(this, request, reply));
    };
  });
}
