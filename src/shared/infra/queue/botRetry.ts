import type { BackoffStrategy, DefaultJobOptions } from "bullmq";

// A operação do usuário ainda não começou. Só este erro permite a janela longa.
export class ConversationLockError extends Error {}

const policy = "bot-conversation-v1";
const delays = [2_000, 4_000, 15_000, 30_000, 60_000, 120_000, 300_000];

export const botJobOptions: DefaultJobOptions = {
  attempts: delays.length + 1,
  backoff: { type: policy },
  removeOnComplete: { age: 3600 },
  removeOnFail: { age: 86400 },
};

export const botBackoff: BackoffStrategy = (attempt, type, error) => {
  if (type !== policy || attempt < 1) return -1;
  if (attempt > 2 && !(error instanceof ConversationLockError)) return -1;
  return delays[attempt - 1] ?? -1;
};
