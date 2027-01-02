import { afterEach, describe, expect, it } from "vitest";
import { OWNER_BOT_COMMANDS, matchOwnerBotCommand } from "./commands/registry";
import {
  buildOwnerBotCommandCatalog,
  ownerBotCommandsForSegment,
  ownerBotRuntimeEnabled,
} from "./commands/catalog";
import type { OwnerBotCommand } from "./commands/types";

/**
 * Regressão da Fase 1: os 81 comandos existentes continuam no registry,
 * classificados, e cada exemplo é reconhecido pelo PRÓPRIO comando — uma
 * frase de exemplo nunca pode cair em outro comando (roubo de gatilho).
 */

const FASE_1_COMMAND_IDS = [
  "agenda.today",
  "agenda.week",
  "agenda.next",
  "agenda.late",
  "agenda.free",
  "agenda.staff",
  "queue.status",
  "waitlist.list",
  "waitlist.offer",
  "waitlist.remove",
  "client.reminder",
  "appointment.schedule",
  "appointment.cancel",
  "appointment.reschedule",
  "appointment.checkin",
  "appointment.complete",
  "appointment.noshow",
  "client.search",
  "client.visits",
  "client.inactive",
  "client.top",
  "client.fiado",
  "client.packages",
  "client.create",
  "client.update",
  "client.message",
  "case.deadlines",
  "case.tasks",
  "case.pipeline",
  "case.intimations",
  "fin.revenue",
  "fin.ticket",
  "fin.cash",
  "fin.closeout",
  "fin.expenses",
  "fin.profit",
  "fin.commissions",
  "fin.fiado",
  "fin.goals",
  "fin.compare",
  "fin.best",
  "fin.packages",
  "fin.vouchers",
  "fin.expense.create",
  "fin.cash.movement",
  "fin.fiado.payment",
  "fin.fiado.charge",
  "fin.cash.close",
  "team.today",
  "team.ranking",
  "team.commission",
  "team.timeoff",
  "team.timeoff.create",
  "stock.list",
  "stock.low",
  "stock.top",
  "service.list",
  "service.price",
  "service.toggle",
  "service.create",
  "service.packages",
  "rep.rating",
  "rep.reviews",
  "rep.request",
  "campaign.inactive",
  "op.shop.status",
  "op.shop.open",
  "op.shop.close",
  "op.queue.pause",
  "op.hours.today",
  "op.notify.today",
  "account.units",
  "account.plan",
  "account.history",
  "account.preferences",
  "account.block",
  "account.unlink",
  "account.about",
  "help.menu",
  "help.topic",
  "help.general",
];

/** Comandos acrescentados depois da Fase 1: NFS-e (FINANCEIRO). */
const NFSE_COMMAND_IDS = [
  "invoice.list",
  "invoice.status",
  "invoice.issue",
  "invoice.cancel",
  "invoice.reissue",
  "invoice.resend",
];

/** Comandos acrescentados depois da Fase 1 (Fase 2 do rascunho). */
const FASE_2_COMMAND_IDS = ["account.preferences.update", "help.howto", "queue.callNext", "queue.closeAll", "queue.leave", "op.client.changes", "appointment.walkin"];

const SEGMENT = null;

describe("regressão dos comandos da Fase 1", () => {
  it("mantém os comandos da Fase 1 e só acrescenta os da Fase 2 (NFS-e e preferências), sem duplicar ids", () => {
    const ids = OWNER_BOT_COMMANDS.map((command) => command.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(
      [
        ...FASE_1_COMMAND_IDS,
        ...NFSE_COMMAND_IDS,
        ...FASE_2_COMMAND_IDS,
        "reservation.list",
        "reservation.picked",
        "reservation.pickup",
        "reservation.cancel",
        "reservation.create",
      ].sort()
    );
  });

  it("todo comando tem categoria, risco, gatilhos, descrição e exemplos", () => {
    const categories = new Set([
      "AGENDA",
      "CLIENTES",
      "PROCESSOS",
      "FINANCEIRO",
      "EQUIPE",
      "ESTOQUE",
      "SERVICOS",
      "MARKETING",
      "OPERACAO",
      "CONTA",
    ]);
    for (const command of OWNER_BOT_COMMANDS) {
      expect(["READ", "WRITE", "SENSITIVE"], command.id).toContain(command.risk);
      expect(categories.has(command.category), command.id).toBe(true);
      expect(command.triggers.length, command.id).toBeGreaterThan(0);
      expect(command.description.trim(), command.id).not.toBe("");
      expect(command.examples.length, command.id).toBeGreaterThan(0);
    }
  });

  it("cada exemplo é reconhecido pelo próprio comando (sem roubo de gatilho)", () => {
    // Segmento nulo de propósito: cobre também comandos com `segments`
    // restrito (ex.: case.* = LAW_FIRM) — o recorte por segmento é outro teste.
    // Regra: ou o comando vence, ou a frase vira lista de alternativas que
    // CONTÉM o comando (ambiguidade honesta, o dono escolhe). O que não pode
    // acontecer é outro comando vencer sozinho (roubo de gatilho).
    for (const command of OWNER_BOT_COMMANDS) {
      for (const example of command.examples) {
        const match = matchOwnerBotCommand(example, OWNER_BOT_COMMANDS, SEGMENT);
        const recognized =
          match.best?.command.id === command.id ||
          (!match.best && match.alternatives.some((item) => item.command.id === command.id));
        expect(
          recognized,
          `"${example}" → ${
            match.best
              ? `venceu ${match.best.command.id} (${match.best.score})`
              : `alternativas [${match.alternatives.map((item) => item.command.id).join(", ")}]`
          } (esperado ${command.id})`
        ).toBe(true);
      }
    }
  });

  it("comandos da Fase 1 não são afetados pelo filtro de posts", () => {
    expect(OWNER_BOT_COMMANDS.every(ownerBotRuntimeEnabled)).toBe(true);
  });

  it("mantém a política de risco das ações sensíveis", () => {
    const byId = new Map(OWNER_BOT_COMMANDS.map((command) => [command.id, command]));

    // Preço exibido ao público e ajuste manual de saldo exigem CONFIRMAR.
    expect(byId.get("service.price")?.risk).toBe("SENSITIVE");
    expect(byId.get("fin.cash.movement")?.risk).toBe("SENSITIVE");

    // Todo broadcast é sensível e passa pelo teto de campanha.
    for (const command of OWNER_BOT_COMMANDS.filter((item) => item.broadcast)) {
      expect(command.risk, command.id).toBe("SENSITIVE");
    }
    expect(byId.get("campaign.inactive")?.broadcast).toBe(true);
    expect(byId.get("op.notify.today")?.broadcast).toBe(true);
  });
});

describe("filtro de capacidade em tempo de execução (POSTS_ENABLED)", () => {
  const original = process.env.POSTS_ENABLED;

  afterEach(() => {
    if (original === undefined) delete process.env.POSTS_ENABLED;
    else process.env.POSTS_ENABLED = original;
  });

  const fakePost = {
    id: "post.whatsapp.send",
    category: "MARKETING",
    risk: "SENSITIVE",
    triggers: [/^mandar post teste$/],
    keywords: ["post"],
    description: "Publicar post",
    examples: ["mandar post teste"],
    run: async () => ({ text: "" }),
  } as OwnerBotCommand;

  it("some do menu, do catálogo e do reconhecimento com a flag desligada", () => {
    process.env.POSTS_ENABLED = "false";

    expect(ownerBotRuntimeEnabled(fakePost)).toBe(false);

    const segmentCommands = ownerBotCommandsForSegment([...OWNER_BOT_COMMANDS, fakePost], SEGMENT);
    expect(segmentCommands.map((command) => command.id)).not.toContain("post.whatsapp.send");

    const catalog = buildOwnerBotCommandCatalog([...OWNER_BOT_COMMANDS, fakePost]);
    expect(catalog.total).toBe(OWNER_BOT_COMMANDS.length);
    expect(
      catalog.categories.some((category) =>
        category.commands.some((command) => command.id === "post.whatsapp.send")
      )
    ).toBe(false);
  });

  it("aparece normalmente com a flag ligada", () => {
    process.env.POSTS_ENABLED = "true";

    expect(ownerBotRuntimeEnabled(fakePost)).toBe(true);
    const segmentCommands = ownerBotCommandsForSegment([...OWNER_BOT_COMMANDS, fakePost], SEGMENT);
    expect(segmentCommands.map((command) => command.id)).toContain("post.whatsapp.send");
    expect(buildOwnerBotCommandCatalog([...OWNER_BOT_COMMANDS, fakePost]).total).toBe(
      OWNER_BOT_COMMANDS.length + 1
    );
  });
});
