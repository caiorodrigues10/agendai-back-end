import type { BusinessSegment } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL = "postgresql://test:test@127.0.0.1:5432/agendai_test?schema=public";
});

import { OWNER_BOT_SEGMENT_PROFILES } from "../segmentProfiles";
import { ownerBotCommandsForSegment } from "./catalog";
import { matchOwnerBotCommand } from "./matcher";
import { OWNER_BOT_COMMANDS } from "./registry";
import type { OwnerBotCommand } from "./types";

const TEST_SEGMENTS: BusinessSegment[] = ["BARBERSHOP", "LAW_FIRM"];

function visibleSegment(command: OwnerBotCommand): BusinessSegment {
  return (
    TEST_SEGMENTS.find((segment) =>
      ownerBotCommandsForSegment(OWNER_BOT_COMMANDS, segment).some(
        (candidate) => candidate.id === command.id
      )
    ) ?? "BARBERSHOP"
  );
}

function commandWithKeywords(id: string, keywords: string[]): OwnerBotCommand {
  return {
    id,
    category: "FINANCEIRO",
    risk: "READ",
    triggers: [/\bnao casa com esta frase\b/],
    keywords,
    description: id,
    examples: [],
    run: async () => ({ text: "" }),
  };
}

function fuzzyPhrase(matches: number, total: number): string {
  return [
    ...Array.from({ length: matches }, () => "agenda"),
    ...Array.from({ length: total - matches }, () => "zzzzz"),
  ].join(" ");
}

describe("matcher do assistente do dono", () => {
  it("mantém os 97 comandos registrados", () => {
    expect(OWNER_BOT_COMMANDS).toHaveLength(97);
    expect(new Set(OWNER_BOT_COMMANDS.map((command) => command.id)).size).toBe(97);
  });

  it.each(
    OWNER_BOT_COMMANDS.flatMap((command) =>
      command.examples.map((example) => ({ command, example }))
    )
  )("roteia '$example' para $command.id", ({ command, example }) => {
    const segment = visibleSegment(command);
    const commands = ownerBotCommandsForSegment(OWNER_BOT_COMMANDS, segment);
    const match = matchOwnerBotCommand(example, commands, segment);

    expect(match.best?.command.id).toBe(command.id);
  });

  it.each(
    Object.entries(OWNER_BOT_SEGMENT_PROFILES).flatMap(([segment, profile]) =>
      Object.entries(profile.examples ?? {}).flatMap(([commandId, examples]) =>
        examples.map((example) => ({
          segment: segment as BusinessSegment,
          commandId,
          example,
        }))
      )
    )
  )(
    "roteia o exemplo de $commandId no segmento $segment: '$example'",
    ({ segment, commandId, example }) => {
      const commands = ownerBotCommandsForSegment(OWNER_BOT_COMMANDS, segment);
      const match = matchOwnerBotCommand(example, commands, segment);

      expect(match.best?.command.id).toBe(commandId);
    }
  );

  it.each([
    ["histórico da Maria", "client.visits"],
    ["quanto gastei", "fin.expenses"],
    ["quanto tenho de fiado", "fin.fiado"],
    ["faturamento vs mês passado", "fin.compare"],
    ["qual serviço mais rende", "fin.best"],
    ["qual minha nota fiscal", "fin.invoice.list"],
  ] as const)("não deixa outro gatilho roubar '%s'", (phrase, expected) => {
    const commands = ownerBotCommandsForSegment(OWNER_BOT_COMMANDS, "BARBERSHOP");
    const match = matchOwnerBotCommand(phrase, commands, "BARBERSHOP");

    if (expected === "fin.invoice.list") {
      // A nota fiscal entra na Fase 3; por enquanto a frase não pode cair em
      // reputação nem executar um comando de escrita.
      expect(match.best?.command.id).not.toBe("rep.rating");
      expect(match.best?.command.id).not.toBe("fin.expense.create");
      return;
    }
    expect(match.best?.command.id).toBe(expected);
  });

  it("compara um token fuzzy com a melhor palavra-chave do comando", () => {
    const commands = [commandWithKeywords("financeiro", ["saldo", "faturamento"])];

    const match = matchOwnerBotCommand("faturmento", commands, "BARBERSHOP");

    expect(match.best?.command.id).toBe("financeiro");
  });

  it("mantém score fuzzy abaixo do limiar como alternativa sem executar", () => {
    const commands = [commandWithKeywords("agenda", ["agenda"])];

    const match = matchOwnerBotCommand(fuzzyPhrase(32, 49), commands, "BARBERSHOP");

    expect(match.best).toBeUndefined();
    expect(match.alternatives).toHaveLength(1);
    expect(match.alternatives[0].score).toBeLessThan(0.66);
    expect(match.alternatives[0].score).toBeGreaterThan(0.65);
  });

  it("aceita score fuzzy no limiar de 0.66", () => {
    const commands = [commandWithKeywords("agenda", ["agenda"])];

    const match = matchOwnerBotCommand(fuzzyPhrase(33, 50), commands, "BARBERSHOP");

    expect(match.best?.command.id).toBe("agenda");
    expect(match.best?.score).toBeGreaterThanOrEqual(0.66);
    expect(match.best?.score).toBeLessThan(0.67);
  });

  it("gera ambiguidade em empate exato e ordena alternativas por id", () => {
    const commands: OwnerBotCommand[] = [
      {
        id: "second",
        category: "CONTA",
        risk: "READ",
        triggers: [/\bopcao ambigua\b/],
        description: "Segundo",
        examples: ["opcao ambigua"],
        run: async () => ({ text: "" }),
      },
      {
        id: "first",
        category: "CONTA",
        risk: "READ",
        triggers: [/\bopcao ambigua\b/],
        description: "Primeiro",
        examples: ["opcao ambigua"],
        run: async () => ({ text: "" }),
      },
    ];

    const match = matchOwnerBotCommand("opcao ambigua", commands, "BARBERSHOP");

    expect(match.best).toBeUndefined();
    expect(match.alternatives.map((alternative) => alternative.command.id)).toEqual([
      "first",
      "second",
    ]);
  });

  it("gera ambiguidade em empate fuzzy e ordena alternativas por id", () => {
    const commands = ["second", "first"].map((id) => commandWithKeywords(id, ["faturmento"]));

    const match = matchOwnerBotCommand("faturmento", commands, "BARBERSHOP");

    expect(match.best).toBeUndefined();
    expect(match.alternatives.map((alternative) => alternative.command.id)).toEqual([
      "first",
      "second",
    ]);
  });
});

describe("chamar o próximo da fila", () => {
  it.each(["chamar próximo", "chama o próximo", "chamar o próximo cliente"])("'%s'", (phrase) => {
    const match = matchOwnerBotCommand(phrase, OWNER_BOT_COMMANDS, "BARBERSHOP");
    expect(match.best?.command.id).toBe("queue.callNext");
  });
});

describe("frases da fila", () => {
  it.each([
    ["manda o próximo", "queue.callNext"],
    ["pode vir o próximo", "queue.callNext"],
    ["o João desistiu", "queue.leave"],
    ["fechar o expediente", "queue.closeAll"],
    ["tem alguém esperando", "queue.status"],
    ["como está a fila", "queue.status"],
    ["como funciona a fila", "help.howto"],
    ["como faço para chamar o próximo", "help.howto"],
    ["como tirar da fila", "help.howto"],
    ["como encerrar todas as filas", "help.howto"],
    ["como faço para encerrar um atendimento", "help.howto"],
    ["me ensina a agendar", "help.howto"],
  ])("'%s' → %s", (phrase, id) => {
    expect(matchOwnerBotCommand(phrase, OWNER_BOT_COMMANDS, "BARBERSHOP").best?.command.id).toBe(id);
  });
});

describe("tutorial no WhatsApp", () => {
  it("'tutorial' responde a ajuda, que traz o passo a passo", () => {
    expect(matchOwnerBotCommand("tutorial", OWNER_BOT_COMMANDS, "BARBERSHOP").best?.command.id).toBe("help.general");
  });
});
