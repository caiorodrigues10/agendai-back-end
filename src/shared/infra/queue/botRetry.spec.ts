import { expect, it } from "vitest";
import { botBackoff, botJobOptions, ConversationLockError } from "./botRetry";

const backoff = botJobOptions.backoff;
const type = typeof backoff === "object" ? backoff.type : undefined;

it("recupera a conversa após as três primeiras tentativas e aguarda mais que o TTL do lock", () => {
  const error = new ConversationLockError();
  const schedule = Array.from({ length: 7 }, (_, i) => botBackoff(i + 1, type, error));
  expect(schedule).toEqual([2000, 4000, 15000, 30000, 60000, 120000, 300000]);
  expect(botBackoff(8, type, error)).toBe(-1);
  expect(botJobOptions.attempts).toBe(8);
});

it("não prolonga processamento de resultado incerto ou erros que apenas imitam o texto", () => {
  const error = new Error("Conversa ocupada");
  expect(botBackoff(1, type, error)).toBe(2000);
  expect(botBackoff(2, type, error)).toBe(4000);
  expect(botBackoff(3, type, error)).toBe(-1);
  expect(botBackoff(4, type, error)).toBe(-1);
});
