import { describe, expect, it } from "vitest";
import { salonClientWhatsappKey } from "@/modules/clients/utils/ensureSalonClient";
import { extractOwnerBotPhone, restoreMentionedPhone } from "./commands/extractors";
import { OWNER_BOT_MESSAGES } from "./messages";
import { sanitizeOwnerBotText as maskIncoming } from "./privacy";
import { sanitizeOwnerBotText as redactReply } from "./ownerBotPrivacy";

describe("telefone digitado no WhatsApp", () => {
  it.each(["11984981424", "11 98498-1424", "(11) 98498-1424", "+55 11 98498-1424"])(
    "%s sobrevive à máscara da fila",
    (typed) => {
      const restored = restoreMentionedPhone(maskIncoming(typed), extractOwnerBotPhone(typed));
      expect(extractOwnerBotPhone(restored)).toBe("5511984981424");
    }
  );

  it("os exemplos das perguntas não são ocultados na saída", () => {
    for (const message of [OWNER_BOT_MESSAGES.askClientPhone(), OWNER_BOT_MESSAGES.invalidPhone()]) {
      expect(redactReply(message)).toBe(message);
    }
  });
});

describe("telefone no robô do cliente", () => {
  // O atendente do cliente recebe o texto sem máscara.
  it.each(["11984981424", "11 98498-1424", "(11) 98498-1424", "+55 11 98498-1424"])(
    "%s é reconhecido",
    (typed) => {
      expect(salonClientWhatsappKey(typed)).toBe("11984981424");
    }
  );
});
