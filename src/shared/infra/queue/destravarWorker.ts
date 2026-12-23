import type { Worker } from "bullmq";

/**
 * BullMQ 6: o preparo da conexão de espera pode nunca terminar mesmo com ela
 * pronta, e aí nenhuma tarefa é concluída. Aqui olhamos o estado da conexão.
 */
export function destravarWorker(worker: Worker<any, any, string>): void {
  const blocking = (worker as any).backend?.blockingConnection;
  const client = blocking?._client;
  if (!client) return;
  blocking.initializing = new Promise((resolve) => {
    const check = () => {
      if (client.status === "ready" || client.status === "end") resolve(client);
      else setTimeout(check, 200);
    };
    check();
  });
}
