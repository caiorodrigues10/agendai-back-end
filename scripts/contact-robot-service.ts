/**
 * Endpoint mínimo para hospedar o robô em um Web Service gratuito do Render.
 * O GitHub Actions funciona como agendador e chama POST /run.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { runContactRobotForever } from "./contact-robot";

const port = Number(process.env.PORT || 10000);
const token = process.env.CONTACT_ROBOT_TOKEN?.trim();

if (!token) {
  throw new Error("CONTACT_ROBOT_TOKEN não configurado");
}

let active = false;
let startedAt: string | null = null;

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function isAuthorized(request: IncomingMessage): boolean {
  const received = request.headers["x-robot-token"];
  if (typeof received !== "string" || received.length !== token.length) return false;
  return timingSafeEqual(Buffer.from(received), Buffer.from(token));
}

function start(): void {
  if (active) return;
  active = true;
  startedAt = new Date().toISOString();
  runContactRobotForever()
    .catch((error) => console.error("Robô parou", error))
    .finally(() => {
      active = false;
    });
}

const server = createServer((request, response) => {
  const url = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);

  if (request.method === "GET" && url.pathname === "/health") {
    return json(response, 200, { ok: true, service: "contact-robot", active });
  }

  if (request.method === "GET" && url.pathname === "/status") {
    return json(response, 200, { active, startedAt });
  }

  if (request.method === "POST" && url.pathname === "/run") {
    if (!isAuthorized(request)) return json(response, 401, { message: "Não autorizado" });
    start();
    return json(response, 202, { accepted: true, message: "Robô em execução" });
  }

  return json(response, 404, { message: "Rota não encontrada" });
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Contact robot service listening on ${port}`);
  start();
});

// O plano gratuito adormece sem acessos: o serviço chama o próprio endereço.
const publicUrl = process.env.RENDER_EXTERNAL_URL;
if (publicUrl) {
  setInterval(() => {
    fetch(`${publicUrl}/health`).catch((error) => console.error("Falha ao se manter acordado", error));
  }, 10 * 60_000).unref();
}

function shutdown(): void {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5_000).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
