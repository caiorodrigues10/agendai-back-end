import { startInboundSweeper, type InboundTarget } from "./inboundMessages";
import { ownerBotQueue } from "./ownerBotQueue";
import { whatsappAiQueue } from "./whatsappAiQueue";

export function startInboundRecovery(): void {
  startInboundSweeper({
    "owner-bot": {
      getJob: async (id) => ownerBotQueue.getJob(id),
      add: async (data, jobId) => ownerBotQueue.add("handle", data as never, { jobId }),
    },
    "whatsapp-ai": {
      getJob: async (id) => whatsappAiQueue.getJob(id),
      add: async (data, jobId) => whatsappAiQueue.add("handle", data as never, { jobId }),
    },
  });
}
