import { describe, expect, it } from "vitest";
import { helpCommands } from "./commands/helpCommands";

describe("menu do funcionário", () => {
  it("só oferece a agenda", async () => {
    const ctx = {
      segment: "BARBERSHOP",
      raw: "ajuda financeiro",
      commands: [],
      link: { staffOnly: true, ownerName: "Bia", barbershopName: "Salão" },
    } as never;
    for (const command of helpCommands) {
      const outcome = await command.run(ctx, {} as never);
      expect(JSON.stringify(outcome)).not.toMatch(/faturamento|financeiro/i);
    }
  });
});
