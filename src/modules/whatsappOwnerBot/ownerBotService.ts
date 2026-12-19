import {
  normalizeWhatsAppPhone,
  downloadEvolutionMedia,
} from "@/shared/services/evolutionApiService";
import { getModuleLogger } from "@/shared/utils/logger";
import { AppError } from "@/shared/errors/AppError";
import { getPlatformWhatsAppSettings } from "@/shared/services/platformWhatsAppSettings";
import { availableImportTargets } from "@/modules/dataImport/dataImport.constants";
import { DataImportUseCases } from "@/modules/dataImport/dataImportUseCases";
import { validateImportFile } from "@/modules/dataImport/utils/fileValidation";
import { hashOwnerBotLinkCode, verifyOwnerBotLinkCode } from "./linkCode";
import { isPlatformInstance } from "./ownerBotWebhook";
import {
  formatDateLabel,
  formatRelativeDateLabel,
  maskPhone,
  OWNER_BOT_MESSAGES,
} from "./messages";
import { parseOwnerBotIntent } from "./intentParser";
import { parseOwnerBotDate, parseOwnerBotTime, todayInTimezone, normalizeText } from "./dateParser";
import { randomUUID } from "node:crypto";
import { getOwnerBotLabels, getOwnerBotSegmentProfile, ownerBotSupports } from "./segmentProfiles";
import { OwnerBotRepository } from "./ownerBotRepository";
import {
  createOwnerBotStore,
  type OwnerBotCampaignScope,
  type OwnerBotStore,
} from "./ownerBotStore";
import { EvolutionOwnerBotMessenger, type OwnerBotMessenger } from "./ownerBotMessenger";
import { createOwnerBotActions, type OwnerBotActions, type OwnerBotActor } from "./ownerBotActions";
import { hasOwnerBotAccess } from "./ownerBotSubscription";
import { getOwnerBotPreferences, type OwnerBotPreferences } from "./ownerBotPreferences";
import { sanitizeOwnerBotText, sanitizeOwnerBotValue } from "./privacy";
import {
  isOwnerBotBusinessError,
  ownerBotAccessMessage,
  ownerBotErrorMessage,
  OWNER_BOT_GENERIC_ERROR,
} from "./errors";
import {
  ACCESS_ALLOWED,
  evaluateDashboardAccess,
  evaluateOwnerLink,
  evaluateProductsInventoryAccess,
  evaluateUserCpfAccess,
  type AccessDecision,
} from "@/shared/services/accessPolicy";
import {
  OWNER_BOT_COMMANDS,
  getOwnerBotCommand,
  matchOwnerBotCommand,
  buildOwnerBotSegmentCatalog,
  ownerBotCommandsForSegment,
} from "./commands/registry";
import { resolveOwnerBotPeriod } from "./commands/periods";
import {
  extractOwnerBotAmount,
  extractOwnerBotPersonName,
  extractOwnerBotPhone,
  extractOwnerBotServiceName,
  extractOwnerBotSubject,
} from "./commands/extractors";
import { numberedList, truncateMessage, writeSummary } from "./commands/helpers";
import { formatBRL } from "./commands/money";
import { OwnerBotCommandExecutionError } from "./commands/types";
import type {
  OwnerBotCommand,
  OwnerBotCommandCategory,
  OwnerBotCommandContext,
  OwnerBotCommandOutcome,
  OwnerBotEntities,
  OwnerBotPeriod,
} from "./commands/types";
import type {
  OwnerBotCapability,
  OwnerBotConversationState,
  OwnerBotFlow,
  OwnerBotIncomingMessage,
  OwnerBotIntent,
  OwnerBotLinkContext,
} from "./types";

/**
 * Assistente de WhatsApp do dono.
 *
 * Regras que valem para tudo:
 * - o número que escreve precisa ser o telefone cadastrado no estabelecimento;
 * - toda ação que grava passa pelos use cases do app (nada de SQL solto);
 * - LEITURA executa direto; ESCRITA pede "1-Sim 2-Não"; SENSÍVEL pede
 *   "CONFIRMAR" — nunca executa no escuro;
 * - tudo o que acontece fica registrado em `owner_bot_action_logs`.
 */

const logger = getModuleLogger("owner-bot:service");

const MEMORY_TTL_MS = 30 * 60 * 1000;
const UNDO_TTL_MS = 2 * 60 * 1000;
/** Limpeza da chave de campanha; a cota em si é pelo dia local do salão. */
const CAMPAIGN_RESERVATION_TTL_SECONDS = 26 * 60 * 60;

/** Comandos de escrita cuja ação pode ser desfeita com segurança. */
const UNDOABLE_COMMANDS: Record<
  string,
  (ctx: OwnerBotCommandContext, affectedIds: string[]) => Promise<string>
> = {
  "fin.expense.create": async (ctx, affectedIds) => {
    await ctx.actions.deleteExpense(affectedIds[0] ?? "", ctx.actor);
    return "Despesa apagada.";
  },
  "account.block": async (ctx) => {
    await ctx.actions.updatePreferences(ctx.actor.barbershopId, { blocked: false });
    return "Assistente reativado.";
  },
};

/** Decisores de acesso do bot — mesmas regras dos middlewares HTTP. */
export type OwnerBotAccessEvaluators = {
  /** Assinatura/trial/adminPlanGrant do salão. */
  subscription?: (barbershopId: string) => Promise<AccessDecision>;
  /** CPF do dono bloqueado (inadimplência). */
  cpf?: (userId: string) => Promise<AccessDecision>;
  /** Plano com dashboard (categorias FINANCEIRO). */
  dashboard?: (barbershopId: string) => Promise<AccessDecision>;
  /** Capacidade de produtos/estoque (categorias ESTOQUE). */
  products?: (barbershopId: string, role?: string) => Promise<AccessDecision>;
};

/**
 * Ações ambíguas: mesma frase pode significar duas escritas diferentes.
 * O dono escolhe por número — o assistente nunca escolhe sozinho.
 */
const AMBIGUOUS_ACTION_PATTERNS: Array<{ pattern: RegExp; candidates: string[] }> = [
  // "comprei" pode ser despesa no caixa ou entrada de pedido de compra.
  {
    pattern: /\b(comprei|compramos|comprar)\b/,
    candidates: ["fin.expense.create", "purchase.order.create"],
  },
];

const AMBIGUOUS_ACTION_LABELS: Record<string, string> = {
  "fin.expense.create": "Despesa",
  "purchase.order.create": "Pedido de compra",
};

/** Candidatos de ação ambígua para a frase, ou null quando não é ambígua. */
export function matchAmbiguousAction(raw: string): string[] | null {
  const text = normalizeText(raw)
    .replace(/[.!?…\s]+$/u, "")
    .trim();
  for (const entry of AMBIGUOUS_ACTION_PATTERNS) {
    if (entry.pattern.test(text)) return entry.candidates;
  }
  return null;
}

/** Dia local do salão no formato YYYY-MM-DD. */
function ownerBotCampaignDayKey(now: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

/** "cancelar" sem objeto — só o verbo (o alvo vem da lista numerada). */
export function isBareCancelRequest(raw: string): boolean {
  const text = normalizeText(raw)
    .replace(/[.!?…\s]+$/u, "")
    .trim();
  return /^(quero |preciso |gostaria de |podemos )?(cancelar|cancela|cancele|cancelamento)$/.test(
    text
  );
}

export type OwnerBotServiceDeps = {
  repo?: OwnerBotRepository;
  store?: OwnerBotStore;
  messenger?: OwnerBotMessenger;
  actions?: OwnerBotActions;
  hasAccess?: (barbershopId: string) => Promise<boolean>;
  /**
   * Decisores de acesso (política compartilhada com os middlewares HTTP —
   * `shared/services/accessPolicy`). O padrão é a regra real (fail-closed);
   * testes injetam versões permissivas para não depender de banco.
   */
  access?: OwnerBotAccessEvaluators;
  now?: () => Date;
  /**
   * Pausa global de envios (kill switch do plataforma).
   *
   * Quando true, o assistente fica em SILÊNCIO TOTAL: nenhuma resposta sai,
   * nem recusa, nem confirmação. Sem isso, a pausa valeria só para as ações
   * que passam pelo ponto de envio — e uma recusa de importação (que acontece
   * antes dele) ainda chegaria ao dono.
   */
  isPaused?: () => Promise<boolean>;
};

type ActiveLink = Awaited<ReturnType<OwnerBotRepository["findActiveLinksByPhone"]>>[number];

type AppointmentAction = "CANCEL" | "RESCHEDULE" | "CHECK_IN" | "COMPLETE" | "NO_SHOW";

/** Capacidade do segmento rechecada antes de executar uma escrita legada. */
const LEGACY_FLOW_CAPABILITIES: Partial<Record<OwnerBotFlow["kind"], OwnerBotCapability>> = {
  SCHEDULE: "SCHEDULE",
  WALK_IN: "WALK_IN",
  CANCEL: "CANCEL",
  RESCHEDULE: "RESCHEDULE",
  CHECK_IN: "CHECK_IN",
  COMPLETE: "COMPLETE",
  NO_SHOW: "NO_SHOW",
};

export class OwnerBotService {
  private repo: OwnerBotRepository;
  private store: OwnerBotStore;
  private messenger: OwnerBotMessenger;
  private actions: OwnerBotActions;
  private hasAccess: (barbershopId: string) => Promise<boolean>;
  private access: Required<OwnerBotAccessEvaluators>;
  private now: () => Date;
  private isPaused: () => Promise<boolean>;

  constructor(deps: OwnerBotServiceDeps = {}) {
    this.repo = deps.repo ?? new OwnerBotRepository();
    this.store = deps.store ?? createOwnerBotStore();
    this.messenger = deps.messenger ?? new EvolutionOwnerBotMessenger();
    this.actions = deps.actions ?? createOwnerBotActions();
    this.hasAccess = deps.hasAccess ?? hasOwnerBotAccess;
    this.access = {
      subscription:
        deps.access?.subscription ??
        (async (barbershopId: string): Promise<AccessDecision> =>
          (await this.hasAccess(barbershopId))
            ? ACCESS_ALLOWED
            : {
                allowed: false,
                code: "SUBSCRIPTION_REQUIRED",
                message: OWNER_BOT_MESSAGES.subscriptionBlocked(),
              }),
      // Padrão = regra real (fail-closed). Testes injetam permissivas.
      cpf: deps.access?.cpf ?? evaluateUserCpfAccess,
      dashboard: deps.access?.dashboard ?? evaluateDashboardAccess,
      products: deps.access?.products ?? evaluateProductsInventoryAccess,
    };
    this.now = deps.now ?? (() => new Date());
    this.isPaused =
      deps.isPaused ??
      (async () => {
        const settings = await getPlatformWhatsAppSettings();
        return !settings.ownerBotGloballyEnabled || settings.outboundPaused;
      });
  }

  // ─── Entrada ───────────────────────────────────────────────────────────────

  async handleIncoming(message: OwnerBotIncomingMessage): Promise<void> {
    const phone = normalizeWhatsAppPhone(message.phone ?? "");
    const rawText = (message.text ?? "").trim();
    const media = message.media;
    if (!phone) return;
    if (!rawText && !media) return;

    // O texto livre é sanitizado antes de entrar no processamento. O
    // telefone citado pelo dono é extraído do original e mantido em campo
    // estruturado porque pode ser necessário para concluir a operação.
    const mentionedPhone = message.mentionedPhone ?? extractOwnerBotPhone(rawText);
    const text = sanitizeOwnerBotText(rawText);

    // Idempotência: a Evolution reenvia a mesma mensagem (key.id) em retries.
    // A marca só é concluída ao fim do processamento; falha transitória
    // libera a chave e relança para o BullMQ tentar de novo.
    const acquired = this.store.beginMessageProcessing
      ? await this.store.beginMessageProcessing(message.messageId)
      : !(await this.store.markMessageSeen(message.messageId));
    if (!acquired) return;

    try {
      await this.handleIncomingInner(message, phone, text, mentionedPhone);
      await this.store.completeMessageProcessing?.(message.messageId);
    } catch (err) {
      await this.store.releaseMessageProcessing?.(message.messageId).catch(() => undefined);
      throw err;
    }
  }

  private validLinks(phone: string, links: ActiveLink[]): ActiveLink[] {
    // Revalidação por mensagem: o número que escreve precisa ser o telefone
    // CADASTRADO no estabelecimento, o usuário precisa ser OWNER ativo e a
    // loja ativa. Regra única em `shared/services/accessPolicy` (a mesma dos
    // middlewares) — aqui é só o filtro de quem nem chega ao gate.
    return links.filter((link) => evaluateOwnerLink(link, phone).allowed);
  }

  private async handleIncomingInner(
    message: OwnerBotIncomingMessage,
    phone: string,
    text: string,
    mentionedPhone?: string
  ): Promise<void> {
    const media = message.media;
    const rawLinks = await this.repo.findActiveLinksByPhone(phone);
    // Mídia usa os vínculos brutos: `processMediaForLink` revalida cada
    // condição com log BLOCKED na ordem documentada. Texto usa filtrados.
    const links = media ? rawLinks : this.validLinks(phone, rawLinks);

    if (media) {
      await this.handleIncomingMedia(phone, message, links);
      return;
    }

    const intent = parseOwnerBotIntent(text);

    if (intent.type === "LINK_CODE") {
      await this.handleLinkCode(phone, intent.code, links);
      return;
    }

    if (!links.length) {
      // Anti-spam: número desconhecido responde no máximo uma vez a cada 10 min.
      if (await this.store.allowUnlinkedReply(phone)) {
        await this.reply(phone, OWNER_BOT_MESSAGES.notLinked());
      }
      return;
    }

    const state = (await this.store.getState(phone)) ?? { updatedAt: this.now().getTime() };

    // Escolha de unidade para importação de mídia pendente.
    // Qualquer resposta vale como tentativa de escolha — resposta que não é
    // número válido é inválida: a lista repete uma vez e, na segunda, cancela.
    const pendingMedia = state.pendingMediaImport;
    if (pendingMedia && state.lastList?.kind === "SHOPS") {
      const expired = Date.now() - pendingMedia.createdAt > 10 * 60 * 1000;
      if (expired) {
        state.pendingMediaImport = undefined;
        state.lastList = undefined;
        await this.saveState(phone, state);
        await this.reply(phone, "A importação expirou. Reenvie o arquivo para tentar de novo.");
        return;
      }
      const digits = text.match(/^(\d{1,2})$/);
      const index = digits ? Number(digits[1]) : 0;
      const item = index > 0 ? state.lastList.items[index - 1] : undefined;
      if (!item) {
        pendingMedia.retryCount += 1;
        if (pendingMedia.retryCount >= 2) {
          state.pendingMediaImport = undefined;
          state.lastList = undefined;
          await this.saveState(phone, state);
          await this.reply(
            phone,
            "Importação cancelada. Reenvie o arquivo se quiser tentar de novo."
          );
        } else {
          await this.saveState(phone, state);
          await this.reply(phone, this.shopChoiceMessage(state.lastList.items));
        }
        return;
      }
      state.pendingMediaImport = undefined;
      state.lastList = undefined;
      await this.saveState(phone, state);
      const chosenLink = links.find((l) => l.barbershopId === item.id);
      if (!chosenLink) {
        await this.reply(phone, "Unidade não encontrada. Reenvie o arquivo.");
        return;
      }
      await this.processMediaForLink(
        phone,
        chosenLink,
        pendingMedia.media,
        pendingMedia.messageId,
        message.instanceName,
        message.remoteJid
      );
      return;
    }

    // Escolha de unidade ANTES de resolver o contexto: sem unidade ativa e
    // com vários vínculos, `resolveContext` só repete a lista — a resposta
    // do dono nunca era consumida como seleção (loop sem saída).
    if (intent.type === "SELECT" && state.lastList?.kind === "SHOPS") {
      const item = state.lastList.items[intent.index - 1];
      const chosenLink = item ? links.find((l) => l.barbershopId === item.id) : undefined;
      if (!item || !chosenLink) {
        await this.reply(phone, OWNER_BOT_MESSAGES.invalidSelection());
        return;
      }
      const replay = state.pendingReplayText;
      const replayPhone = state.pendingReplayPhone;
      state.activeShopId = item.id;
      state.lastList = undefined;
      state.pendingReplayText = undefined;
      state.pendingReplayPhone = undefined;
      state.memory = undefined;
      state.undo = undefined;
      state.flow = undefined;
      await this.saveState(phone, state);
      await this.store.setSelectedShop?.(phone, item.id);
      const chosenContext = this.toContext(chosenLink);
      await this.repo.touchLink(chosenContext.linkId).catch(() => undefined);
      const chosenPreferences = await this.checkGates(chosenContext, phone);
      if (!chosenPreferences) return;
      await this.reply(phone, OWNER_BOT_MESSAGES.switchShop(item.label));
      // Repete o pedido original que disparou a escolha (não descartar).
      if (replay) {
        await this.dispatchMessage(
          chosenContext,
          state,
          parseOwnerBotIntent(replay),
          replay,
          phone,
          chosenPreferences,
          replayPhone
        );
      }
      return;
    }

    const context = await this.resolveContext(
      phone,
      links,
      state,
      intent.type === "SELECT" ? undefined : text,
      mentionedPhone
    );
    if (!context) return;

    await this.repo.touchLink(context.linkId).catch(() => undefined);

    const preferences = await this.checkGates(context, phone);
    if (!preferences) return;

    if (state.flow) {
      const consumed = await this.continueFlow(
        context,
        state,
        intent,
        text,
        phone,
        preferences,
        mentionedPhone
      );
      if (consumed) return;
    }

    await this.dispatchMessage(context, state, intent, text, phone, preferences, mentionedPhone);
  }

  // ─── Vínculo ───────────────────────────────────────────────────────────────

  /** Mensagem com a lista numerada das unidades vinculadas. */
  private shopChoiceMessage(items: Array<{ id: string; label: string }>): string {
    return `Você tem ${items.length} unidades vinculadas. Para qual delas importar este arquivo?\n${items
      .map((item, index) => `${index + 1}. ${item.label}`)
      .join("\n")}`;
  }

  private async handleIncomingMedia(
    phone: string,
    message: OwnerBotIncomingMessage,
    links: Awaited<ReturnType<OwnerBotRepository["findActiveLinksByPhone"]>>
  ): Promise<void> {
    const media = message.media!;

    // 1. Número não vinculado.
    //    Sem vínculo não há salão para atribuir o log — e `barbershopId` é
    //    obrigatório e tem foreign key. Não se inventa id: não há log.
    if (!links.length) {
      if (await this.store.allowUnlinkedReply(phone)) {
        await this.reply(phone, OWNER_BOT_MESSAGES.notLinked());
      }
      return;
    }

    // 2+ vínculos: pedir escolha de salão, sem baixar/processar.
    if (links.length > 1) {
      const state = (await this.store.getState(phone)) ?? { updatedAt: this.now().getTime() };
      const pending = state.pendingMediaImport;
      const expired = pending && Date.now() - pending.createdAt > 10 * 60 * 1000;
      if (pending && !expired && pending.messageId === message.messageId) {
        // já perguntado; aguarda resposta numérica
        return;
      }
      state.pendingMediaImport = {
        messageId: message.messageId,
        media,
        retryCount: 0,
        createdAt: Date.now(),
      };
      state.lastList = {
        kind: "SHOPS",
        items: links.map((link) => ({ id: link.barbershopId, label: link.barbershop.name })),
      };
      await this.saveState(phone, state);
      await this.reply(phone, this.shopChoiceMessage(state.lastList.items));
      return;
    }

    const link = links[0];
    await this.processMediaForLink(
      phone,
      link,
      media,
      message.messageId,
      message.instanceName,
      message.remoteJid
    );
    return;
  }

  private async processMediaForLink(
    phone: string,
    link: Awaited<ReturnType<OwnerBotRepository["findActiveLinksByPhone"]>>[number],
    media: NonNullable<OwnerBotIncomingMessage["media"]>,
    messageId: string,
    instanceName?: string,
    remoteJid?: string
  ): Promise<void> {
    // A ordem das checagens abaixo é fixa: nada é baixado antes de saber que
    // a importação vai acontecer. Download só vem depois de todas recusarem
    // ou passarem.

    // 0. A mídia chegou para este salão — fica registrada.
    await this.repo
      .logAction({
        barbershopId: link.barbershopId,
        userId: link.userId,
        action: "IMPORT_MEDIA_RECEIVED",
        status: "SUCCESS",
        request: { messageId: messageId, mediaType: media.type },
      })
      .catch(() => undefined);

    // 1. Vínculo ativo.
    if (link.barbershop.active === false) {
      await this.reply(
        phone,
        "Este estabelecimento está inativo. Fale com o suporte para reativar."
      );
      await this.repo
        .logAction({
          barbershopId: link.barbershopId,
          userId: link.userId,
          action: "IMPORT_MEDIA_REJECTED",
          status: "BLOCKED",
          request: { messageId: messageId, mediaType: media.type },
          errorMessage: "estabelecimento inativo",
        })
        .catch(() => undefined);
      return;
    }

    // 2. Papel OWNER.
    if (link.user?.role !== "OWNER" || link.user?.active === false) {
      await this.reply(phone, "Apenas o dono do estabelecimento pode importar dados.");
      await this.repo
        .logAction({
          barbershopId: link.barbershopId,
          userId: link.userId,
          action: "IMPORT_MEDIA_REJECTED",
          status: "BLOCKED",
          request: { messageId: messageId, mediaType: media.type },
          errorMessage: "usuário não é OWNER ativo",
        })
        .catch(() => undefined);
      return;
    }

    // 2b. O remetente é o telefone cadastrado no salão.
    if (normalizeWhatsAppPhone(link.barbershop.whatsapp ?? "") !== phone) {
      await this.reply(phone, OWNER_BOT_MESSAGES.notLinked());
      await this.repo
        .logAction({
          barbershopId: link.barbershopId,
          userId: link.userId,
          action: "IMPORT_MEDIA_REJECTED",
          status: "BLOCKED",
          request: { messageId: messageId, mediaType: media.type },
          errorMessage: "telefone do estabelecimento diferente do remetente",
        })
        .catch(() => undefined);
      return;
    }

    // 3. Assinatura/trial ativo.
    if (!(await this.hasAccess(link.barbershopId))) {
      await this.reply(phone, OWNER_BOT_MESSAGES.subscriptionBlocked());
      await this.repo
        .logAction({
          barbershopId: link.barbershopId,
          userId: link.userId,
          action: "IMPORT_MEDIA_REJECTED",
          status: "BLOCKED",
          request: { messageId: messageId, mediaType: media.type },
          errorMessage: "assinatura/trial inativo",
        })
        .catch(() => undefined);
      return;
    }

    // 4. Segmento permite importação.
    const segment = link.barbershop.businessSegment as Parameters<typeof availableImportTargets>[0];
    const targets = availableImportTargets(segment);
    if (!targets.length) {
      await this.reply(
        phone,
        "A importação de dados não está disponível para o segmento deste estabelecimento."
      );
      await this.repo
        .logAction({
          barbershopId: link.barbershopId,
          userId: link.userId,
          action: "IMPORT_MEDIA_REJECTED",
          status: "BLOCKED",
          request: { messageId: messageId, mediaType: media.type },
          errorMessage: "segmento sem alvos de importação",
        })
        .catch(() => undefined);
      return;
    }

    // 5. Cota de importações (5 por hora, 1 ativa).
    const useCases = new DataImportUseCases();
    try {
      await useCases.checkImportQuota(link.barbershopId);
    } catch (err) {
      const motivo = err instanceof AppError ? err.message : "limite de importações atingido";
      await this.reply(phone, motivo);
      await this.repo
        .logAction({
          barbershopId: link.barbershopId,
          userId: link.userId,
          action: "IMPORT_MEDIA_REJECTED",
          status: "BLOCKED",
          request: { messageId: messageId, mediaType: media.type },
          errorMessage: motivo,
        })
        .catch(() => undefined);
      return;
    }

    // 6. Kill switch / modo seguro / outboundPaused.
    //    Envio pausado = silêncio: não responde e não importa.
    let platformSettings;
    try {
      platformSettings = await getPlatformWhatsAppSettings();
    } catch {
      platformSettings = null;
    }
    if (
      !platformSettings ||
      !platformSettings.ownerBotGloballyEnabled ||
      platformSettings.outboundPaused
    ) {
      return;
    }

    // 7. Instância da plataforma.
    if (!isPlatformInstance(instanceName)) {
      logger.warn({ instanceName }, "Mídia recebida em outra instância — ignorada");
      return;
    }

    // 8. Tipo de mídia suportado.
    if (media.type === "image") {
      await this.reply(
        phone,
        "Recebi a imagem. Importação automática de imagem ainda não está disponível — envie a planilha (.xlsx, .xls, .ods, .xlsm, PDF com texto ou .csv) para importar clientes, serviços, agenda e outros dados."
      );
      await this.repo
        .logAction({
          barbershopId: link.barbershopId,
          userId: link.userId,
          action: "IMPORT_MEDIA_REJECTED",
          status: "BLOCKED",
          request: { messageId: messageId, mediaType: media.type },
          errorMessage: "imagem não suportada (sem OCR)",
        })
        .catch(() => undefined);
      return;
    }
    if (media.type !== "document") {
      await this.reply(
        phone,
        "Só consigo importar planilhas por aqui. Envie um arquivo .xlsx, .xls, .ods, .xlsm, PDF com texto ou .csv."
      );
      await this.repo
        .logAction({
          barbershopId: link.barbershopId,
          userId: link.userId,
          action: "IMPORT_MEDIA_REJECTED",
          status: "BLOCKED",
          request: { messageId: messageId, mediaType: media.type },
          errorMessage: "tipo de mídia não suportado",
        })
        .catch(() => undefined);
      return;
    }

    // 9. Tamanho do arquivo (metadados da Evolution).
    const fileLength = (media as { fileLength?: number }).fileLength;
    if (typeof fileLength === "number" && fileLength > 10 * 1024 * 1024) {
      await this.reply(phone, "O arquivo passa de 10 MB. Envie um arquivo menor.");
      await this.repo
        .logAction({
          barbershopId: link.barbershopId,
          userId: link.userId,
          action: "IMPORT_MEDIA_REJECTED",
          status: "BLOCKED",
          request: { messageId: messageId, mediaType: media.type, fileLength },
          errorMessage: "arquivo maior que 10 MB",
        })
        .catch(() => undefined);
      return;
    }

    // 10. Download + validação do arquivo.
    const downloaded = await downloadEvolutionMedia(
      instanceName,
      messageId,
      remoteJid ?? `${phone}@s.whatsapp.net`
    );
    if (!downloaded) {
      await this.reply(
        phone,
        "Não consegui baixar o arquivo enviado. Tente novamente ou envie pelo painel (Configurações > Importar dados)."
      );
      await this.repo
        .logAction({
          barbershopId: link.barbershopId,
          userId: link.userId,
          action: "IMPORT_MEDIA_RECEIVED",
          status: "ERROR",
          request: { messageId: messageId, mediaType: media.type },
          errorMessage: "falha no download",
        })
        .catch(() => undefined);
      return;
    }

    let fileNameToUpload: string;
    try {
      const validated = validateImportFile(
        downloaded.fileName ?? media.fileName ?? "arquivo",
        downloaded.buffer
      );
      fileNameToUpload = validated.fileName;
    } catch (err) {
      await this.reply(
        phone,
        err instanceof AppError ? err.message : "Arquivo inválido para importação."
      );
      await this.repo
        .logAction({
          barbershopId: link.barbershopId,
          userId: link.userId,
          action: "IMPORT_MEDIA_RECEIVED",
          status: "ERROR",
          request: { messageId: messageId, mediaType: media.type },
          errorMessage: err instanceof AppError ? err.message : "arquivo inválido",
        })
        .catch(() => undefined);
      return;
    }

    try {
      const result = await useCases.upload({
        barbershopId: link.barbershopId,
        userId: link.userId,
        fileName: fileNameToUpload,
        buffer: downloaded.buffer,
        source: "WHATSAPP_OWNER_BOT",
        ipAddress: null,
      });
      await this.repo
        .logAction({
          barbershopId: link.barbershopId,
          userId: link.userId,
          action: "IMPORT_MEDIA_CREATED",
          status: "SUCCESS",
          request: { messageId: messageId, mediaType: media.type },
          result: { batchId: result.id },
          affectedIds: [result.id],
        })
        .catch(() => undefined);
      await this.reply(
        phone,
        `Arquivo recebido (${fileNameToUpload}). Abra o AgendAI → Configurações → Importar dados para revisar, mapear e confirmar (lote ${result.id}).`
      );
    } catch (err) {
      await this.repo
        .logAction({
          barbershopId: link.barbershopId,
          userId: link.userId,
          action: "IMPORT_MEDIA_RECEIVED",
          status: "ERROR",
          request: { messageId: messageId, mediaType: media.type },
          errorMessage: err instanceof AppError ? err.message : "falha ao registrar importação",
        })
        .catch(() => undefined);
      await this.reply(
        phone,
        err instanceof AppError
          ? err.message
          : "Não foi possível registrar a importação. Tente pelo painel."
      );
    }
  }

  private async handleLinkCode(phone: string, code: string, _links: ActiveLink[]): Promise<void> {
    const codeHash = hashOwnerBotLinkCode(code);
    const pending = await this.repo.findPendingLinkCode(codeHash);

    if (!pending) {
      await this.reply(phone, OWNER_BOT_MESSAGES.linkInvalidCode());
      return;
    }

    // Comparação em tempo constante com o hash gravado.
    if (!verifyOwnerBotLinkCode(code, pending.codeHash)) {
      await this.reply(phone, OWNER_BOT_MESSAGES.linkInvalidCode());
      return;
    }

    if (pending.expiresAt.getTime() <= this.now().getTime()) {
      await this.repo.incrementLinkCodeAttempts(pending.id);
      await this.reply(phone, OWNER_BOT_MESSAGES.linkInvalidCode());
      return;
    }

    if (pending.attempts >= pending.maxAttempts) {
      await this.reply(phone, OWNER_BOT_MESSAGES.linkTooManyAttempts());
      return;
    }

    const shop = await this.repo.findShop(pending.barbershopId);
    if (!shop || !shop.active) {
      await this.reply(phone, OWNER_BOT_MESSAGES.linkInvalidCode());
      return;
    }

    const owner = await this.repo.findUser(pending.userId);
    if (!owner || !owner.active) {
      await this.reply(phone, OWNER_BOT_MESSAGES.linkInvalidCode());
      return;
    }

    // O número que escreve tem que ser o telefone cadastrado no salão.
    const shopPhone = normalizeWhatsAppPhone(shop.whatsapp ?? "");
    if (!shopPhone || shopPhone !== phone) {
      await this.reply(phone, OWNER_BOT_MESSAGES.linkPhoneMismatch(maskPhone(shopPhone || phone)));
      return;
    }

    if (!(await this.hasAccess(shop.id))) {
      await this.reply(phone, OWNER_BOT_MESSAGES.subscriptionBlocked());
      return;
    }

    const existing = await this.repo.findActiveLinkByPhoneAndShop(phone, shop.id);
    if (existing) {
      await this.repo.consumeLinkCode(pending.id);
      await this.reply(phone, OWNER_BOT_MESSAGES.alreadyLinked(shop.name));
      return;
    }

    // Um número pertence a um dono: vínculos de outros donos são revogados.
    // Consumo do código + vínculo na mesma transação (atômico contra
    // entregas concorrentes do mesmo código).
    if (typeof this.repo.createLinkConsumingCode === "function") {
      const linked = await this.repo.createLinkConsumingCode({
        codeId: pending.id,
        userId: pending.userId,
        barbershopId: shop.id,
        normalizedPhone: phone,
      });
      if (!linked) {
        await this.reply(phone, OWNER_BOT_MESSAGES.linkInvalidCode());
        return;
      }
    } else {
      await this.repo.revokeLinksOfOtherUsers(phone, pending.userId);
      await this.repo.createLink({
        userId: pending.userId,
        barbershopId: shop.id,
        normalizedPhone: phone,
      });
      await this.repo.consumeLinkCode(pending.id);
    }

    await this.repo
      .logAction({
        barbershopId: shop.id,
        userId: pending.userId,
        phoneMasked: maskPhone(phone),
        action: "LINK",
        status: "SUCCESS",
        request: { linked: true },
      })
      .catch(() => undefined);

    await this.store.clearState(phone);
    await this.reply(
      phone,
      OWNER_BOT_MESSAGES.linkSuccess(shop.name, owner.name, maskPhone(phone))
    );
  }

  // ─── Contexto ──────────────────────────────────────────────────────────────

  private toContext(link: ActiveLink): OwnerBotLinkContext {
    return {
      linkId: link.id,
      userId: link.userId,
      barbershopId: link.barbershopId,
      barbershopName: link.barbershop.name,
      normalizedPhone: link.normalizedPhone,
      segment: link.barbershop.businessSegment ?? "OTHER",
      ownerName: link.user.name,
      timezone: link.barbershop.timezone ?? "America/Sao_Paulo",
    };
  }

  /**
   * Gates de entrada (kill switch, preferências do salão, assinatura).
   * Retorna as preferências quando pode prosseguir; null = já respondeu.
   */
  private async checkGates(
    context: OwnerBotLinkContext,
    phone: string
  ): Promise<OwnerBotPreferences | null> {
    // Feature flag global (desligar rápido em produção).
    if (process.env.OWNER_BOT_ENABLED === "false") {
      await this.reply(phone, "O assistente está temporariamente indisponível.");
      return null;
    }
    const preferences = await getOwnerBotPreferences(this.repo, context.barbershopId);
    if (preferences.blocked) {
      if (await this.store.allowUnlinkedReply(`blocked:${phone}`)) {
        await this.reply(
          phone,
          "O assistente está bloqueado para este estabelecimento. Reative pela seção do app (Configurações > Assistente no WhatsApp)."
        );
      }
      return null;
    }
    if (!preferences.enabled) {
      await this.reply(phone, "O assistente está desativado para este estabelecimento.");
      return null;
    }
    // Política compartilhada (mesma fonte dos middlewares HTTP): assinatura
    // ou trial/adminPlanGrant, e CPF do dono sem bloqueio de inadimplência.
    const subscription = await this.access.subscription(context.barbershopId);
    if (!subscription.allowed) {
      await this.reply(phone, ownerBotAccessMessage(subscription));
      return null;
    }
    const cpf = await this.access.cpf(context.userId);
    if (!cpf.allowed) {
      await this.reply(phone, ownerBotAccessMessage(cpf));
      return null;
    }

    return preferences;
  }

  /**
   * Capacidade do plano para a categoria do comando (dashboard para
   * FINANCEIRO, produtos/estoque para ESTOQUE). Aplicado no início da
   * execução e de novo na confirmação (o gate roda em toda chamada de
   * `runCommand`).
   */
  private async checkCategoryCapability(
    context: OwnerBotLinkContext,
    category: OwnerBotCommandCategory
  ): Promise<AccessDecision> {
    if (category === "FINANCEIRO") return this.access.dashboard(context.barbershopId);
    if (category === "ESTOQUE") return this.access.products(context.barbershopId, "OWNER");
    return ACCESS_ALLOWED;
  }

  /** Define a unidade ativa. Com mais de uma, pergunta ao dono qual é. */
  private async resolveContext(
    phone: string,
    links: ActiveLink[],
    state: OwnerBotConversationState,
    raw?: string,
    mentionedPhone?: string
  ): Promise<OwnerBotLinkContext | null> {
    const active = state.activeShopId
      ? links.find((link) => link.barbershopId === state.activeShopId)
      : undefined;
    if (active) return this.toContext(active);

    // Unidade escolhida anteriormente (vive além do TTL de 15 min do estado).
    if (this.store.getSelectedShop) {
      const selectedId = await this.store.getSelectedShop(phone);
      const selected = selectedId
        ? links.find((link) => link.barbershopId === selectedId)
        : undefined;
      if (selected) {
        state.activeShopId = selected.barbershopId;
        await this.saveState(phone, state);
        return this.toContext(selected);
      }
    }

    if (links.length === 1) {
      state.activeShopId = links[0].barbershopId;
      await this.saveState(phone, state);
      return this.toContext(links[0]);
    }

    state.lastList = {
      kind: "SHOPS",
      items: links.map((link) => ({ id: link.barbershopId, label: link.barbershop.name })),
    };
    // O pedido que disparou a pergunta é repetido após a escolha.
    if (raw) state.pendingReplayText = raw;
    if (mentionedPhone) state.pendingReplayPhone = mentionedPhone;
    await this.saveState(phone, state);
    await this.reply(
      phone,
      `Você tem ${links.length} unidades vinculadas. Qual delas?\n${links
        .map((link, index) => `${index + 1}. ${link.barbershop.name}`)
        .join("\n")}`
    );
    return null;
  }

  private async selectShop(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    index: number,
    phone: string
  ): Promise<void> {
    const item = state.lastList?.items[index - 1];
    if (!item) {
      await this.reply(phone, OWNER_BOT_MESSAGES.invalidSelection());
      return;
    }
    state.activeShopId = item.id;
    state.lastList = undefined;
    state.pendingReplayText = undefined;
    state.pendingReplayPhone = undefined;
    // Trocar de unidade invalida memória/desfazer do contexto anterior.
    state.memory = undefined;
    state.undo = undefined;
    state.flow = undefined;
    await this.saveState(phone, state);
    await this.store.setSelectedShop?.(phone, item.id);
    await this.reply(phone, OWNER_BOT_MESSAGES.switchShop(item.label));
  }

  // ─── Dispatch por registry ────────────────────────────────────────────────

  private async dispatchMessage(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    intent: OwnerBotIntent,
    raw: string,
    phone: string,
    preferences: OwnerBotPreferences,
    mentionedPhone?: string
  ): Promise<void> {
    const entities = this.buildEntities(raw, context, state, mentionedPhone);

    // Lista com continuação (ambiguidade de ação, alvo de cancelamento...):
    // o número escolhido reexecuta um comando com a entidade escolhida.
    if (intent.type === "SELECT" && state.lastList?.resume) {
      await this.resumeList(context, state, intent.index, entities, phone, preferences);
      return;
    }

    if (intent.type === "SELECT" && state.lastList?.kind === "COMMANDS") {
      await this.showCategory(context, state, intent.index, phone);
      return;
    }

    // "desfazer" (janela de 2 minutos).
    if (/\b(desfazer|desfaz|voltar atras|voltar atrás)\b/.test(normalizeText(raw))) {
      await this.handleUndo(context, state, phone);
      return;
    }

    // "comprei ..." sem objeto claro: despesa ou pedido de compra? Lista
    // numerada — nunca lança escrita no escuro (e o pedido de compra ainda
    // não existe: responderá que está indisponível até a Fase 4).
    const ambiguousCandidates = matchAmbiguousAction(raw);
    if (ambiguousCandidates) {
      await this.askAmbiguousAction(context, state, ambiguousCandidates, raw, phone, entities);
      return;
    }

    // "cancelar" sem objeto: lista dos alvos canceláveis do registry.
    if (intent.type === "CANCEL" && isBareCancelRequest(raw)) {
      await this.askCancelTarget(context, state, phone);
      return;
    }

    // Só o que existe no segmento é executável: campanha, nota média, fila e
    // comissão não respondem nem por texto em segmento sem esse recurso.
    const segmentCommands = ownerBotCommandsForSegment(OWNER_BOT_COMMANDS, context.segment);
    const match = matchOwnerBotCommand(raw, segmentCommands, context.segment);

    // Comando casado vem antes de saudação/troca: "oi, como foi o
    // faturamento?" executa o pedido em vez de só responder o boas-vindas.
    if (match.best) {
      await this.runCommand(match.best.command, context, state, entities, phone, preferences);
      return;
    }

    if (intent.type === "GREETING") {
      await this.reply(
        phone,
        OWNER_BOT_MESSAGES.welcome(context.barbershopName, context.ownerName)
      );
      return;
    }

    if (intent.type === "SWITCH_SHOP") {
      await this.listShops(context, state, phone);
      return;
    }

    if (match.alternatives.length) {
      await this.askDisambiguation(match.alternatives, state, phone, raw, entities);
      return;
    }

    // Sem comando: memória curta (follow-ups como "e amanhã?").
    const remembered = this.recallMemory(state, entities, context.barbershopId);
    if (remembered) {
      const command = getOwnerBotCommand(remembered.commandId);
      if (command && command.risk === "READ") {
        await this.runCommand(command, context, state, remembered.entities, phone, preferences);
        return;
      }
    }

    await this.reply(
      phone,
      `${OWNER_BOT_MESSAGES.unknown()}\n\nExemplos: "agenda de hoje", "faturamento do mês", "quem é a Maria?", "menu".`
    );
  }

  private async showCategory(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    index: number,
    phone: string
  ): Promise<void> {
    const item = state.lastList?.items[index - 1];
    if (!item) {
      await this.reply(phone, OWNER_BOT_MESSAGES.invalidSelection());
      return;
    }
    state.lastList = undefined;
    await this.saveState(phone, state);

    const catalog = buildOwnerBotSegmentCatalog(OWNER_BOT_COMMANDS, context.segment);
    const category = catalog.categories.find(
      (entry) => entry.id === item.id || entry.label === item.label
    );
    if (!category) {
      await this.reply(phone, OWNER_BOT_MESSAGES.invalidSelection());
      return;
    }

    const lines = category.commands.map(
      (command) => `• ${command.description}: "${command.examples[0]}"`
    );
    await this.reply(
      phone,
      `${category.label} — o que dá para pedir:\n${lines.join("\n")}\n\nPode escrever do seu jeito.`
    );
  }

  private async askDisambiguation(
    alternatives: Array<{ command: OwnerBotCommand; score: number }>,
    state: OwnerBotConversationState,
    phone: string,
    raw: string,
    entities: OwnerBotEntities
  ): Promise<void> {
    const unique = alternatives.filter(
      (item, index, arr) => arr.findIndex((other) => other.command.id === item.command.id) === index
    );
    if (!unique.length) {
      await this.reply(
        phone,
        'Não entendi. Envie "menu" para ver as categorias ou "ajuda" para exemplos.'
      );
      return;
    }

    state.lastList = {
      kind: "COMMANDS",
      items: unique.map((item) => ({
        id: item.command.id,
        label: `${item.command.description} ("${item.command.examples[0]}")`,
      })),
      // Uma lista de comandos é uma continuação: escolher o número
      // executa o comando selecionado com a frase original.
      resume: { mode: "COMMAND" },
      operationId: randomUUID(),
      raw: sanitizeOwnerBotText(raw),
      entities: this.persistableEntities(entities),
    };
    await this.saveState(phone, state);
    await this.reply(
      phone,
      `Você quis dizer:\n${unique
        .map((item, index) => `${index + 1}. ${item.command.description}`)
        .join("\n")}\n\nResponda com o número.`
    );
  }

  /** Continua uma lista numerada com `resume` (ambiguidade ou alvo). */
  private async resumeList(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    index: number,
    entities: OwnerBotEntities,
    phone: string,
    preferences: OwnerBotPreferences
  ): Promise<void> {
    const list = state.lastList;
    const resume = list?.resume;
    const item = list?.items[index - 1];
    if (!list || !resume || !item) {
      await this.reply(phone, OWNER_BOT_MESSAGES.invalidSelection());
      return;
    }
    const commandId = resume.mode === "COMMAND" ? item.id : resume.commandId;
    const command = getOwnerBotCommand(commandId);
    if (!command) {
      // Ação prevista no fluxo mas ainda sem comando no registry.
      state.lastList = undefined;
      await this.saveState(phone, state);
      await this.log(context, phone, commandId, "WRITE", entities, "ERROR", "COMMAND_UNAVAILABLE");
      await this.reply(phone, "Este comando ainda não está disponível no assistente.");
      return;
    }

    const persistedEntities = list.entities as OwnerBotEntities | undefined;
    const resumedEntities =
      resume.mode === "ENTITY"
        ? ({
            ...(persistedEntities ??
              (list.raw ? this.buildEntities(list.raw, context, state) : entities)),
            [resume.entityKey]: item.id,
          } as OwnerBotEntities)
        : persistedEntities ??
          (list.raw
            ? // Continuação de ação ambígua: as entidades vêm da FRASE ORIGINAL
              // (o número da resposta não carrega valor nem objeto nenhum).
              this.buildEntities(list.raw, context, state)
            : entities);
    const completed = await this.runCommand(
      command,
      context,
      state,
      resumedEntities,
      phone,
      preferences,
      false,
      list.operationId
    );
    if (!completed) {
      // A falha transitória não apaga a lista original: o dono pode repetir
      // a escolha sem perder o contexto já coletado.
      state.lastList = list;
      await this.saveState(phone, state);
    }
  }

  /** "comprei..." → escolhe entre despesa e pedido de compra. */
  private async askAmbiguousAction(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    candidates: string[],
    raw: string,
    phone: string,
    entities: OwnerBotEntities
  ): Promise<void> {
    const items = candidates.map((id) => ({
      id,
      label: AMBIGUOUS_ACTION_LABELS[id] ?? getOwnerBotCommand(id)?.description ?? id,
    }));
    state.lastList = {
      kind: "AMBIGUOUS_ACTIONS",
      items,
      resume: { mode: "COMMAND" },
      operationId: randomUUID(),
      raw: sanitizeOwnerBotText(raw),
      entities: this.persistableEntities(entities),
    };
    await this.saveState(phone, state);
    await this.reply(phone, `Você quis dizer:\n${numberedList(items)}\n\nResponda com o número.`);
  }

  /** "cancelar" (só o verbo) → lista dos alvos canceláveis do registry. */
  private async askCancelTarget(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    phone: string
  ): Promise<void> {
    const commands = ownerBotCommandsForSegment(OWNER_BOT_COMMANDS, context.segment).filter(
      (command) => command.id.endsWith(".cancel")
    );
    if (!commands.length) {
      await this.reply(
        phone,
        'Não há nada cancelável por aqui. Diga o que você quer cancelar (ex.: "cancelar horário da Maria").'
      );
      return;
    }
    const items = commands.map((command) => ({ id: command.id, label: command.description }));
    state.lastList = {
      kind: "CANCEL_TARGETS",
      items,
      resume: { mode: "COMMAND" },
      operationId: randomUUID(),
    };
    await this.saveState(phone, state);
    await this.reply(
      phone,
      `O que você quer cancelar?\n${numberedList(items)}\n\nResponda com o número.`
    );
  }

  /** Executa um comando do registry com a classe de risco respeitada. */
  private async runCommand(
    command: OwnerBotCommand,
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    entities: OwnerBotEntities,
    phone: string,
    preferences: OwnerBotPreferences,
    confirmed = false,
    operationIdOverride?: string
  ): Promise<boolean> {
    // O comando pode ter ficado pendente enquanto o segmento do salão ou a
    // feature flag mudavam. A lista ativa é a mesma usada no menu e no
    // reconhecimento, então a rechecagem usa exatamente a mesma fonte.
    const commandStillAvailable = ownerBotCommandsForSegment(
      OWNER_BOT_COMMANDS,
      context.segment
    ).some((candidate) => candidate.id === command.id);
    if (!commandStillAvailable) {
      await this.log(
        context,
        phone,
        command.id,
        command.risk,
        entities,
        "ERROR",
        "COMMAND_UNAVAILABLE"
      );
      if (confirmed) {
        state.flow = undefined;
        state.lastList = undefined;
        await this.saveState(phone, state);
      }
      await this.reply(
        phone,
        "Esta ação não está mais disponível para este estabelecimento. Envie o pedido novamente se quiser tentar."
      );
      return true;
    }

    // Capacidade do plano para a categoria (dashboard em FINANCEIRO,
    // produtos/estoque em ESTOQUE). Vem antes do teto de escritas: uma
    // tentativa bloqueada não consome cota. Roda de novo na confirmação.
    const capability = await this.checkCategoryCapability(context, command.category);
    if (!capability.allowed) {
      await this.log(context, phone, command.id, command.risk, entities, "ERROR", capability.code);
      await this.reply(phone, ownerBotAccessMessage(capability));
      return true;
    }

    // Teto de escritas por minuto (só para ações que alteram algo).
    // Conta o pedido e a execução confirmada — senão a confirmação livra o teto.
    if (command.risk !== "READ") {
      if (!(await this.store.allowWriteAction(phone))) {
        // A cota é temporária: o fluxo continua pendente para uma nova
        // confirmação depois da janela, em vez de ficar preso sem saída.
        await this.reply(phone, "Muitas ações em pouco tempo. Aguarde um minuto e tente de novo.");
        return true;
      }
    }

    // operationId estável da operação lógica: nasce uma vez e sobrevive às
    // etapas AMOUNT/TEXT/lista do MESMO comando; é consumido uma única vez
    // na confirmação.
    const previousFlow = state.flow;
    const operationId =
      operationIdOverride ??
      (previousFlow?.commandId === command.id && previousFlow.operationId
        ? previousFlow.operationId
        : randomUUID());

    // A reserva da operação e a cota de campanha são adquiridas juntas, de
    // forma atômica. Assim, duas confirmações concorrentes não podem queimar
    // a cota sem executar o comando, e o Redis indisponível falha fechado.
    let campaignReserved = false;
    let campaignScope: OwnerBotCampaignScope | undefined;
    if (confirmed) {
      if (!this.store.reserveExecution) {
        await this.log(
          context,
          phone,
          command.id,
          command.risk,
          entities,
          "ERROR",
          "IDEMPOTENCY_UNAVAILABLE"
        );
        await this.reply(phone, "Não consegui confirmar esta ação agora. Tente de novo em instantes.");
        return true;
      }

      campaignScope = command.broadcast
        ? {
            barbershopId: context.barbershopId,
            dayKey: ownerBotCampaignDayKey(this.now(), context.timezone),
            ttlSeconds: CAMPAIGN_RESERVATION_TTL_SECONDS,
          }
        : undefined;
      let reservation;
      try {
        reservation = await this.store.reserveExecution(operationId, campaignScope);
      } catch (error) {
        logger.warn(
          { err: error, commandId: command.id },
          "Falha ao coordenar a reserva da execução"
        );
        await this.log(
          context,
          phone,
          command.id,
          command.risk,
          entities,
          "ERROR",
          "IDEMPOTENCY_UNAVAILABLE"
        );
        await this.reply(phone, "Não consegui confirmar esta ação agora. Tente de novo em instantes.");
        return true;
      }

      if (reservation.status === "DUPLICATE") return true;
      if (reservation.status === "CAMPAIGN_LIMIT") {
        await this.log(context, phone, command.id, command.risk, entities, "ERROR", "CAMPAIGN_LIMIT");
        await this.reply(
          phone,
          "Já houve um disparo em massa hoje para este salão. Tente de novo amanhã."
        );
        return true;
      }
      campaignReserved = Boolean(campaignScope);
    }

    const ctx = this.buildCommandContext(
      context,
      state,
      entities,
      preferences,
      confirmed,
      operationId
    );

    let outcome;
    try {
      outcome = await command.run(ctx, entities);
    } catch (error: unknown) {
      const message = ownerBotErrorMessage(error);
      const businessError = isOwnerBotBusinessError(error);
      logger.warn({ err: error, commandId: command.id }, "Falha ao executar comando do assistente");
      await this.log(context, phone, command.id, command.risk, entities, "ERROR", message);
      const knownNoSideEffect =
        error instanceof OwnerBotCommandExecutionError && error.sideEffectCompleted === false;

      // A cota de broadcast só é liberada quando o comando informa
      // explicitamente que não houve efeito externo. Uma exceção comum
      // significa "efeito desconhecido" e mantém a cota para não duplicar
      // mensagens.
      if (campaignReserved && knownNoSideEffect && campaignScope) {
        try {
          await this.store.releaseCampaign?.(campaignScope.barbershopId, {
            dayKey: campaignScope.dayKey,
            reservationToken: operationId,
          });
        } catch (releaseError) {
          logger.warn({ err: releaseError }, "Falha ao liberar cota de campanha");
        }
        campaignReserved = false;
      }

      if (confirmed) {
        if (knownNoSideEffect) {
          // Falha declarada antes de qualquer efeito: a mesma operação pode
          // ser retentada. Se o release não for confirmado, o operationId
          // original permanece — trocar o id burlaria a trava do Redis.
          try {
            await this.store.releaseOperation?.(operationId);
          } catch (releaseError) {
            logger.warn({ err: releaseError }, "Falha ao liberar reserva da operação");
          }
        } else if (command.broadcast) {
          // Efeito externo desconhecido: não libera a operação nem a cota e
          // encerra o fluxo para impedir uma repetição automática.
          state.flow = undefined;
          state.lastList = undefined;
        } else if (businessError) {
          // Regra de negócio explícita: a operação não se aplica e o fluxo
          // pode ser encerrado com segurança.
          state.flow = undefined;
          state.lastList = undefined;
        } else {
          // Falha transitória sem broadcast: libera a reserva e mantém o
          // fluxo para uma nova confirmação. A operação continua sendo
          // executada uma única vez quando for concluída.
          try {
            await this.store.releaseOperation?.(operationId);
          } catch (releaseError) {
            logger.warn({ err: releaseError }, "Falha ao liberar reserva da operação");
          }
        }
        await this.saveState(phone, state);
      }
      await this.reply(
        phone,
        message === OWNER_BOT_GENERIC_ERROR
          ? 'Não consegui concluir agora. Tente de novo ou use "ajuda".'
          : `Não consegui concluir: ${message}. Tente de novo ou use "ajuda".`
      );
      return false;
    }

    // Uma confirmação que ainda devolve etapa, lista ou outro pedido de
    // confirmação só pode liberar a reserva quando o comando informa que
    // NÃO houve efeito externo. Com efeito feito (ou desconhecido), a
    // operação consumida não vira um novo id executável.
    let continuationOperationId = operationId;
    const knownNoSideEffect = outcome.sideEffectCompleted === false;
    if (confirmed && (outcome.flow || outcome.confirmation || outcome.list) && knownNoSideEffect) {
      try {
        await this.store.releaseOperation?.(operationId);
      } catch (releaseError) {
        logger.warn({ err: releaseError }, "Falha ao liberar reserva antes da continuação");
      }
      if (campaignReserved && campaignScope) {
        try {
          await this.store.releaseCampaign?.(campaignScope.barbershopId, {
            dayKey: campaignScope.dayKey,
            reservationToken: operationId,
          });
        } catch (releaseError) {
          logger.warn({ err: releaseError }, "Falha ao liberar cota antes da continuação");
        }
        campaignReserved = false;
      }
      continuationOperationId = randomUUID();
    }

    // O comando pode informar explicitamente que não houve efeito externo
    // (por exemplo, uma campanha sem destinatários). Nesse caso, a cota
    // reservada não deve consumir o dia do salão.
    if (campaignReserved && knownNoSideEffect && campaignScope) {
      try {
        await this.store.releaseCampaign?.(campaignScope.barbershopId, {
          dayKey: campaignScope.dayKey,
          reservationToken: operationId,
        });
      } catch (releaseError) {
        logger.warn({ err: releaseError }, "Falha ao liberar cota de campanha sem envio");
      }
      campaignReserved = false;
    }

    // Fluxo legado (agendar/cancelar/etc.): encaminha para o fluxo multi-passo.
    if (outcome.flow && outcome.flow.kind !== "COMMAND") {
      await this.startLegacyFlow(
        context,
        state,
        outcome.flow,
        outcome.list,
        phone,
        continuationOperationId,
        command.risk
      );
      return true;
    }

    if (outcome.flow?.kind === "COMMAND") {
      const flow: OwnerBotFlow = {
        kind: "COMMAND",
        step: outcome.flow.step,
        commandId: command.id,
        entities: {
          ...this.persistableEntities(entities),
          ...this.persistableEntities((outcome.flow.entities ?? {}) as OwnerBotEntities),
        } as Record<string, unknown>,
        riskClass: command.risk,
        operationId: continuationOperationId,
        ...(outcome.flow.field ? { field: outcome.flow.field } : {}),
        ...(outcome.flow.confirmationSummary || outcome.confirmation
          ? {
              confirmationSummary:
                outcome.flow.confirmationSummary ?? outcome.confirmation?.summary,
            }
          : {}),
      };
      state.flow = flow;
      if (outcome.list) {
        state.lastList = {
          ...outcome.list,
          operationId: continuationOperationId,
          raw: sanitizeOwnerBotText(outcome.list.raw ?? entities.raw),
          entities: {
            ...this.persistableEntities(entities),
            ...this.persistableEntities((outcome.list.entities ?? {}) as OwnerBotEntities),
          },
        };
      } else state.lastList = undefined;
      await this.saveState(phone, state);
      // Etapa FIELD sem texto do comando: o prompt do campo é a mensagem.
      await this.reply(phone, outcome.text || flow.field?.prompt || "");
      return true;
    }

    if (outcome.confirmation) {
      // ESCRITA: resumo + "1-Sim 2-Não". SENSÍVEL: "digite CONFIRMAR".
      state.flow = {
        kind: "COMMAND",
        step: "CONFIRM",
        commandId: command.id,
        entities: this.persistableEntities(entities) as Record<string, unknown>,
        riskClass: command.risk,
        operationId: continuationOperationId,
        confirmationSummary: outcome.confirmation.summary,
      };
      await this.saveState(phone, state);
      const prompt =
        command.risk === "SENSITIVE"
          ? /digite confirmar/i.test(outcome.text)
            ? ""
            : "\n\n⚠️ Esta ação é sensível. Para confirmar, digite CONFIRMAR."
          : /responda 1|1-sim|confirma\?/i.test(outcome.text)
            ? ""
            : "\n\nPara confirmar, responda 1-Sim ou 2-Não.";
      await this.reply(phone, `${outcome.text}${prompt}`);
      return true;
    }

    await this.finishCommand(
      command,
      context,
      state,
      entities,
      outcome,
      phone,
      continuationOperationId
    );
    return true;
  }

  private async finishCommand(
    command: OwnerBotCommand,
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    entities: OwnerBotEntities,
    outcome: OwnerBotCommandOutcome,
    phone: string,
    operationId: string
  ): Promise<void> {
    state.flow = undefined;
    state.lastList = outcome.list
      ? ({
          ...outcome.list,
          operationId,
          raw: sanitizeOwnerBotText(outcome.list.raw ?? entities.raw),
          entities: {
            ...this.persistableEntities(entities),
            ...this.persistableEntities((outcome.list.entities ?? {}) as OwnerBotEntities),
          },
        } as OwnerBotConversationState["lastList"])
      : undefined;
    state.memory = {
      commandId: command.id,
      entities: this.persistableEntities(entities) as Record<string, unknown>,
      at: this.now().getTime(),
      barbershopId: context.barbershopId,
    };

    const canUndo = command.risk === "WRITE" && Boolean(UNDOABLE_COMMANDS[command.id]);
    const logId = await this.logCommand(context, phone, command, entities, outcome, canUndo);
    if (canUndo) {
      state.undo = {
        logId,
        commandId: command.id,
        affectedIds: outcome.affectedIds ?? [],
        at: this.now().getTime(),
      };
    }
    await this.saveState(phone, state);

    // Resultado padronizado de escrita: sempre visível como concluído.
    const alreadyMarked = ["✅", "⚠️", "❌"].some((mark) => outcome.text.startsWith(mark));
    const body = command.risk !== "READ" && !alreadyMarked ? `✅ ${outcome.text}` : outcome.text;
    const parts = [body];
    if (outcome.suggestions?.length) {
      parts.push(`\nQuer ver ${outcome.suggestions[0]}?`);
    }
    await this.reply(phone, parts.join(""));
  }

  /** Encaminha o fluxo legado devolvido por appointment.* e waitlist.*. */
  private async startLegacyFlow(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    pendingFlow: OwnerBotFlow,
    list: OwnerBotConversationState["lastList"] | { kind: never; items: never[] } | undefined,
    phone: string,
    operationId: string,
    riskClass: OwnerBotCommand["risk"]
  ): Promise<void> {
    const flow: OwnerBotFlow = { ...pendingFlow, operationId, riskClass };
    switch (flow.kind) {
      case "SCHEDULE":
        await this.startServiceStep(context, state, "SCHEDULE", phone, operationId, riskClass);
        return;
      case "WALK_IN":
        await this.startServiceStep(context, state, "WALK_IN", phone, operationId, riskClass);
        return;
      case "CANCEL":
      case "RESCHEDULE":
      case "CHECK_IN":
      case "COMPLETE":
      case "NO_SHOW":
        await this.startAppointmentAction(
          context,
          state,
          flow.kind,
          phone,
          operationId,
          riskClass
        );
        return;
      case "UNLINK":
        await this.startUnlinkFlow(context, state, phone, operationId, riskClass);
        return;
      default: {
        // Fluxos já com lista própria (waitlist, lembrete, mensagem ao cliente).
        state.flow = flow;
        state.lastList = list
          ? ({ ...list, operationId } as OwnerBotConversationState["lastList"])
          : undefined;
        await this.saveState(phone, state);
        if (flow.step === "CLIENT_NAME") {
          await this.reply(phone, `Qual o nome do cliente?`);
          return;
        }
        if (flow.step === "CLIENT_PHONE") {
          await this.reply(phone, "Qual o WhatsApp? (DDD + número)");
          return;
        }
        if (flow.step === "CLIENT_MESSAGE_TEXT") {
          await this.reply(
            phone,
            flow.clientName
              ? `O que devo mandar para ${flow.clientName}?`
              : "Qual mensagem devo enviar?"
          );
          return;
        }
        if (flow.step === "WAITLIST_DATE") {
          if (flow.kind === "WAITLIST_OFFER") {
            await this.reply(phone, "Para quem é a vaga? Responda com o número.");
          } else {
            await this.reply(phone, 'Para que dia? Responda "hoje", "amanha" ou dd/mm.');
          }
          return;
        }
        if (flow.step === "WAITLIST_CONFIRM") {
          // O primeiro número escolhe o alvo; somente o passo seguinte
          // confirma a remoção. Não presume a primeira pessoa da lista.
          await this.reply(phone, "Quem saiu da lista de espera? Responda com o número.");
          return;
        }
        if (flow.step === "REMINDER_CONFIRM") {
          await this.reply(phone, "Para quem é o lembrete? Responda com o número.");
          return;
        }
        await this.reply(phone, "Como posso ajudar?");
      }
    }
  }

  // ─── Fluxos ────────────────────────────────────────────────────────────────

  private async startServiceStep(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    kind: "SCHEDULE" | "WALK_IN",
    phone: string,
    operationId: string,
    riskClass: OwnerBotCommand["risk"]
  ): Promise<void> {
    if (!ownerBotSupports(context.segment, kind === "SCHEDULE" ? "SCHEDULE" : "WALK_IN")) {
      await this.reply(phone, "Essa ação não está disponível para este tipo de estabelecimento.");
      return;
    }
    const services = await this.actions.listServices(context.barbershopId);
    if (!services.length) {
      await this.reply(phone, "Não há serviços cadastrados neste estabelecimento.");
      return;
    }
    state.flow = { kind, step: "SERVICE", operationId, riskClass };
    state.lastList = {
      kind: "SERVICES",
      items: services.map((service) => ({ id: service.id, label: service.name })),
      operationId,
    };
    await this.saveState(phone, state);
    const labels = getOwnerBotLabels(context.segment);
    await this.reply(
      phone,
      `${OWNER_BOT_MESSAGES.servicesHeader(labels.service)}\n${services
        .map((service, index) => OWNER_BOT_MESSAGES.serviceItem(index + 1, service.name))
        .join("\n")}`
    );
  }

  private async startAppointmentAction(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    kind: AppointmentAction,
    phone: string,
    operationId: string,
    riskClass: OwnerBotCommand["risk"]
  ): Promise<void> {
    if (!ownerBotSupports(context.segment, kind)) {
      await this.reply(phone, "Essa ação não está disponível para este tipo de estabelecimento.");
      return;
    }

    const today = todayInTimezone(this.now(), context.timezone);
    const appointments = await this.actions.listAppointments(context.barbershopId, today);
    const candidates = appointments.filter((item) => this.isSelectable(item.status, kind));

    if (!candidates.length) {
      await this.reply(phone, "Não há horários elegíveis hoje para essa ação.");
      return;
    }

    state.flow = {
      kind,
      step: "APPOINTMENT",
      operationId,
      riskClass,
      // Preço do serviço por agendamento: no encerramento, o dono só é
      // perguntado sobre valor e pagamento quando há cobrança.
      ...(kind === "COMPLETE"
        ? {
            entities: {
              prices: Object.fromEntries(
                candidates.map((item) => [item.id, Number(item.servicePrice ?? 0)])
              ),
            },
          }
        : {}),
    };
    state.lastList = {
      kind: "APPOINTMENTS",
      items: candidates.map((item) => ({
        id: item.id,
        label: `${item.time} — ${item.customerName} (${item.serviceName ?? "serviço"})`,
      })),
      operationId,
    };
    await this.saveState(phone, state);

    const actionLabel = {
      CANCEL: "cancelar",
      RESCHEDULE: "remarcar",
      CHECK_IN: "fazer check-in",
      COMPLETE: "encerrar",
      NO_SHOW: "marcar falta",
    }[kind];
    await this.reply(
      phone,
      `${OWNER_BOT_MESSAGES.appointmentsHeader(actionLabel)}\n${candidates
        .map((item, index) =>
          OWNER_BOT_MESSAGES.appointmentItem(
            index + 1,
            item.time,
            item.customerName,
            item.serviceName ?? "serviço"
          )
        )
        .join("\n")}`
    );
  }

  /** O agendamento tem cobrança (serviço com preço)? */
  private appointmentHasCharge(flow: OwnerBotFlow, appointmentId: string): boolean {
    const prices = (flow.entities as { prices?: Record<string, number> } | undefined)?.prices;
    const price = Number(prices?.[appointmentId] ?? 0);
    return Number.isFinite(price) && price > 0;
  }

  private isSelectable(status: string, kind: AppointmentAction): boolean {
    if (kind === "COMPLETE") return status === "CHECKED_IN" || status === "CONFIRMED";
    return status === "CONFIRMED";
  }

  private appointmentActionLabel(kind: AppointmentAction): string {
    switch (kind) {
      case "CANCEL":
        return "Cancelar horário";
      case "RESCHEDULE":
        return "Remarcar horário";
      case "CHECK_IN":
        return "Fazer check-in";
      case "COMPLETE":
        return "Encerrar atendimento";
      case "NO_SHOW":
        return "Marcar falta";
    }
  }

  private async startUnlinkFlow(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    phone: string,
    operationId: string,
    riskClass: OwnerBotCommand["risk"]
  ): Promise<void> {
    const summary = writeSummary("Desvincular o número", context.barbershopName);
    state.flow = {
      kind: "UNLINK",
      step: "CONFIRM",
      operationId,
      riskClass,
      summary,
    };
    state.lastList = undefined;
    await this.saveState(phone, state);
    await this.reply(phone, `${summary}\n\nConfirma? Responda 1-Sim ou 2-Nao.`);
  }

  /** Continua um fluxo em andamento. true = a mensagem foi consumida pelo fluxo. */
  private async continueFlow(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    intent: OwnerBotIntent,
    text: string,
    phone: string,
    preferences: OwnerBotPreferences,
    mentionedPhone?: string
  ): Promise<boolean> {
    const flow = state.flow;
    if (!flow) return false;

    // Campo de texto livre (ex.: motivo do cancelamento da NFS-e): o texto pode
    // legitimamente conter "não"/"cancelar" ("cliente não compareceu"). Aqui só a
    // mensagem INTEIRA "não"/"cancelar"/"sair"... aborta; frase longa vira resposta.
    const isFreeTextField =
      flow.kind === "COMMAND" && flow.step === "FIELD" && flow.field?.input === "TEXT";
    const abort = isFreeTextField
      ? /^(?:quero |vou |melhor )?(?:nao|n|no|nunca|cancelar|cancela|cancele|parar|pare|esquece|esquecer|sair|desfazer|desisto|desistir)$/.test(
          normalizeText(text).replace(/[\s.!?,…]+$/u, "").trim()
        )
      : intent.type === "DENY" ||
        intent.type === "CANCEL" ||
        // Abort universal dentro do fluxo: "não", "parar", "esquece", "sair" etc.
        // não podem virar dado de etapa (ex.: nome do cliente).
        /\b(nao|não|cancelar|cancela|parar|esquece|sair|desfazer|desisto)\b/.test(
          normalizeText(text)
        );
    if (abort) {
      state.flow = undefined;
      state.lastList = undefined;
      await this.saveState(phone, state);
      await this.reply(phone, OWNER_BOT_MESSAGES.cancelledFlow());
      return true;
    }

    // Toda confirmação pendente ganha um operationId consumível uma vez:
    // duas mensagens de confirmação concorrentes não executam duas vezes.
    // Os passos legados de waitlist/lembrete também entram no mesmo regime.
    if (
      (flow.step === "CONFIRM" ||
        flow.step === "WAITLIST_CONFIRM" ||
        flow.step === "REMINDER_CONFIRM") &&
      !flow.operationId
    ) {
      flow.operationId = randomUUID();
      await this.saveState(phone, state);
    }

    // ─── Fluxo de comando do registry ────────────────────────────────────────
    if (flow.kind === "COMMAND") {
      if (flow.step === "CONFIRM") {
        const isSensitive = flow.riskClass === "SENSITIVE";
        const confirmed = isSensitive
          ? text.trim() === "CONFIRMAR"
          : intent.type === "CONFIRM" || (intent.type === "SELECT" && intent.index === 1);
        const denied =
          !confirmed && (intent.type === "SELECT" && intent.index === 2 ? true : false);

        if (confirmed) {
          const command = getOwnerBotCommand(flow.commandId ?? "");
          if (!command) {
            state.flow = undefined;
            await this.saveState(phone, state);
            await this.reply(phone, OWNER_BOT_MESSAGES.unknown());
            return true;
          }
          await this.runCommand(
            command,
            context,
            state,
            flow.entities as OwnerBotEntities,
            phone,
            preferences,
            true
          );
          return true;
        }

        if (denied) {
          state.flow = undefined;
          state.lastList = undefined;
          await this.saveState(phone, state);
          await this.reply(phone, OWNER_BOT_MESSAGES.cancelledFlow());
          return true;
        }

        if (isSensitive) {
          await this.reply(
            phone,
            `Para executar, digite CONFIRMAR (em maiúsculas). Ou responda 2 para cancelar.`
          );
          return true;
        }

        await this.reply(
          phone,
          OWNER_BOT_MESSAGES.askConfirmation(flow.confirmationSummary ?? "Confirma esta ação?")
        );
        return true;
      }

      if (flow.step === "AMOUNT") {
        const amount = extractOwnerBotAmount(text);
        if (!amount || amount <= 0) {
          await this.reply(phone, "Qual o valor? (ex.: 80 ou R$ 1.200,50)");
          return true;
        }
        flow.entities = { ...(flow.entities ?? {}), amount };
        flow.step = "CONFIRM";
        await this.saveState(phone, state);
        const command = getOwnerBotCommand(flow.commandId ?? "");
        if (command) {
          await this.runCommand(
            command,
            context,
            state,
            flow.entities as OwnerBotEntities,
            phone,
            preferences
          );
          return true;
        }
        await this.reply(phone, OWNER_BOT_MESSAGES.unknown());
        return true;
      }

      if (flow.step === "TEXT") {
        const safeText = sanitizeOwnerBotText(text);
        flow.entities = { ...(flow.entities ?? {}), subject: safeText, raw: safeText };
        flow.step = "CONFIRM";
        await this.saveState(phone, state);
        const command = getOwnerBotCommand(flow.commandId ?? "");
        if (command) {
          await this.runCommand(
            command,
            context,
            state,
            flow.entities as OwnerBotEntities,
            phone,
            preferences
          );
          return true;
        }
        await this.reply(phone, OWNER_BOT_MESSAGES.unknown());
        return true;
      }

      // Campo genérico (continuação): um por etapa, prompt e limite vêm do
      // comando (limite do schema Zod). Preenchido, o fluxo avança para
      // `nextStep` (padrão: CONFIRM) ou reexecuta o comando.
      if (flow.step === "FIELD" && flow.field) {
        const field = flow.field;
        const answer = text.trim();
        if (!answer) {
          await this.reply(phone, field.prompt);
          return true;
        }
        if (field.maxLength && answer.length > field.maxLength) {
          await this.reply(
            phone,
            `Resposta muito longa (até ${field.maxLength} caracteres). ${field.prompt}`
          );
          return true;
        }
        const fieldEntities: Record<string, unknown> = {
          ...(flow.entities ?? {}),
        };
        if (field.input === "AMOUNT") {
          const amount = extractOwnerBotAmount(answer);
          if (!amount || amount <= 0) {
            await this.reply(phone, "Qual o valor? (ex.: 80 ou R$ 1.200,50)");
            return true;
          }
          fieldEntities[field.key] = amount;
          fieldEntities.amount = amount;
        } else if (field.input === "DATE") {
          const date = parseOwnerBotDate(
            answer,
            todayInTimezone(this.now(), context.timezone)
          );
          if (!date) {
            await this.reply(phone, field.prompt);
            return true;
          }
          fieldEntities[field.key] = date;
          fieldEntities.date = date;
        } else if (field.input === "TIME") {
          const time = parseOwnerBotTime(answer);
          if (!time) {
            await this.reply(phone, field.prompt);
            return true;
          }
          fieldEntities[field.key] = time;
          fieldEntities.time = time;
        } else if (field.input === "LIST") {
          if (intent.type !== "SELECT") {
            await this.reply(phone, OWNER_BOT_MESSAGES.invalidSelection());
            return true;
          }
          const item = state.lastList?.items[intent.index - 1];
          if (!item) {
            await this.reply(phone, OWNER_BOT_MESSAGES.invalidSelection());
            return true;
          }
          fieldEntities[field.key] = item.id;
        } else {
          fieldEntities[field.key] = sanitizeOwnerBotText(answer);
        }
        fieldEntities.raw = sanitizeOwnerBotText(answer);
        flow.entities = fieldEntities;
        flow.field = undefined;
        flow.step = field.nextStep ?? "CONFIRM";
        await this.saveState(phone, state);

        if (flow.step === "CONFIRM" && flow.confirmationSummary) {
          // O comando já deixou o resumo: pede a confirmação sem reexecutar.
          const summary = flow.confirmationSummary;
          await this.reply(
            phone,
            flow.riskClass === "SENSITIVE"
              ? `${summary}\n\n⚠️ Esta ação é sensível. Para confirmar, digite CONFIRMAR.`
              : OWNER_BOT_MESSAGES.askConfirmation(summary)
          );
          return true;
        }

        const fieldCommand = getOwnerBotCommand(flow.commandId ?? "");
        if (fieldCommand) {
          await this.runCommand(
            fieldCommand,
            context,
            state,
            fieldEntities as OwnerBotEntities,
            phone,
            preferences
          );
          return true;
        }
        await this.reply(phone, OWNER_BOT_MESSAGES.unknown());
        return true;
      }
    }

    // ─── Fluxos legados ──────────────────────────────────────────────────────

    // Encerramento de atendimento com cobrança: valor e forma de pagamento.
    if (flow.kind === "COMPLETE" && flow.step === "AMOUNT") {
      const amount = extractOwnerBotAmount(text);
      if (!amount || amount <= 0) {
        await this.reply(phone, "Qual o valor do atendimento? (ex.: 350 ou R$ 1.200,50)");
        return true;
      }
      flow.entities = { ...(flow.entities ?? {}), amount };
      flow.step = "PAYMENT";
      await this.saveState(phone, state);
      await this.reply(phone, "Forma de pagamento? Responda: Pix, Dinheiro, Cartão ou Fiado.");
      return true;
    }

    if (flow.kind === "COMPLETE" && flow.step === "PAYMENT") {
      const paymentMethod = parseOwnerBotPaymentMethod(text);
      if (!paymentMethod) {
        await this.reply(phone, "Forma de pagamento? Responda: Pix, Dinheiro, Cartão ou Fiado.");
        return true;
      }
      const amount = Number((flow.entities as { amount?: number } | undefined)?.amount ?? 0);
      flow.entities = { ...(flow.entities ?? {}), paymentMethod };
      flow.summary = writeSummary(
        "Encerrar atendimento",
        flow.targetLabel ?? "atendimento",
        [`Valor: ${formatBRL(amount)}`, `Pagamento: ${paymentMethod}`]
      );
      flow.step = "CONFIRM";
      await this.saveState(phone, state);
      await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(flow.summary));
      return true;
    }

    // Passo CONFIRM dos fluxos legados (agendar, cancelar, unlink, lembrete...).
    if (flow.step === "CONFIRM" && flow.kind !== "COMMAND") {
      const confirmed =
        flow.riskClass === "SENSITIVE"
          ? text.trim() === "CONFIRMAR"
          : intent.type === "CONFIRM" || (intent.type === "SELECT" && intent.index === 1);
      if (confirmed) {
        await this.executeConfirmedAction(context, state, phone);
        return true;
      }
      if (intent.type === "SELECT" && intent.index === 2) {
        state.flow = undefined;
        state.lastList = undefined;
        await this.saveState(phone, state);
        await this.reply(phone, OWNER_BOT_MESSAGES.cancelledFlow());
        return true;
      }
      await this.reply(
        phone,
        OWNER_BOT_MESSAGES.askConfirmation(flow.summary ?? "Confirma esta ação?")
      );
      return true;
    }

    if (intent.type === "SELECT" && flow.step === "APPOINTMENT") {
      const item = state.lastList?.items[intent.index - 1];
      if (!item) {
        await this.reply(phone, OWNER_BOT_MESSAGES.invalidSelection());
        return true;
      }
      flow.appointmentId = item.id;
      flow.targetLabel = item.label;
      flow.summary = writeSummary(
        this.appointmentActionLabel(flow.kind as AppointmentAction),
        item.label
      );
      if (flow.kind === "RESCHEDULE") {
        flow.step = "DATE";
        await this.saveState(phone, state);
        await this.reply(phone, OWNER_BOT_MESSAGES.askDate());
        return true;
      }
      if (flow.kind === "COMPLETE" && this.appointmentHasCharge(flow, item.id)) {
        // Há cobrança: pergunta só o valor e a forma de pagamento.
        flow.step = "AMOUNT";
        await this.saveState(phone, state);
        await this.reply(phone, "Qual o valor do atendimento? (ex.: 350 ou R$ 1.200,50)");
        return true;
      }
      flow.step = "CONFIRM";
      await this.saveState(phone, state);
      await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(flow.summary ?? item.label));
      return true;
    }

    if (intent.type === "SELECT" && flow.step === "SERVICE") {
      const item = state.lastList?.items[intent.index - 1];
      if (!item) {
        await this.reply(phone, OWNER_BOT_MESSAGES.invalidSelection());
        return true;
      }
      flow.serviceId = item.id;
      flow.serviceName = item.label;
      if (flow.kind === "WALK_IN") {
        flow.step = "CLIENT_NAME";
        await this.saveState(phone, state);
        await this.reply(phone, OWNER_BOT_MESSAGES.askClientName());
        return true;
      }
      flow.step = "DATE";
      await this.saveState(phone, state);
      await this.reply(phone, OWNER_BOT_MESSAGES.askDate());
      return true;
    }

    if (flow.step === "DATE") {
      const date = parseOwnerBotDate(text, todayInTimezone(this.now(), context.timezone));
      if (!date) {
        await this.reply(phone, OWNER_BOT_MESSAGES.askDate());
        return true;
      }
      flow.date = date;
      flow.step = "TIME";
      await this.saveState(phone, state);
      await this.reply(phone, OWNER_BOT_MESSAGES.askTime());
      return true;
    }

    if (flow.step === "TIME") {
      const time = parseOwnerBotTime(text);
      if (!time) {
        await this.reply(phone, OWNER_BOT_MESSAGES.askTime());
        return true;
      }
      flow.time = time;
      flow.step = flow.kind === "RESCHEDULE" ? "CONFIRM" : "CLIENT_NAME";
      await this.saveState(phone, state);
      if (flow.kind === "RESCHEDULE") {
        const summary = writeSummary(
          "Remarcar horário",
          flow.targetLabel ?? "horário",
          [`Quando: ${formatDateLabel(flow.date ?? "")} às ${flow.time ?? ""}`]
        );
        flow.summary = summary;
        await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(summary));
        return true;
      }
      await this.reply(phone, OWNER_BOT_MESSAGES.askClientName());
      return true;
    }

    if (flow.step === "CLIENT_NAME") {
      const name = text.trim();
      if (!name) {
        await this.reply(phone, OWNER_BOT_MESSAGES.askClientName());
        return true;
      }
      flow.clientName = name;
      flow.step = "CLIENT_PHONE";
      await this.saveState(phone, state);
      await this.reply(phone, OWNER_BOT_MESSAGES.askClientPhone());
      return true;
    }

    if (flow.step === "CLIENT_PHONE") {
      const clientPhone = normalizeWhatsAppPhone(mentionedPhone ?? text);
      if (clientPhone.length < 12) {
        await this.reply(phone, OWNER_BOT_MESSAGES.askClientPhone());
        return true;
      }
      flow.clientPhone = clientPhone;

      if (flow.kind === "CLIENT_CREATE") {
        flow.step = "CONFIRM";
        flow.summary = writeSummary("Cadastrar cliente", flow.clientName ?? "cliente", [
          `WhatsApp: ${maskPhone(clientPhone)}`,
        ]);
        await this.saveState(phone, state);
        await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(flow.summary));
        return true;
      }

      if (flow.kind === "CLIENT_UPDATE") {
        flow.step = "CONFIRM";
        flow.summary = writeSummary("Atualizar WhatsApp", flow.clientName ?? "cliente", [
          `Novo WhatsApp: ${maskPhone(clientPhone)}`,
        ]);
        await this.saveState(phone, state);
        await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(flow.summary));
        return true;
      }

      flow.step = "CONFIRM";
      flow.summary = this.scheduleSummary(context, flow);
      await this.saveState(phone, state);
      await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(flow.summary));
      return true;
    }

    // ─── Fluxos com lista própria (waitlist / lembrete / mensagem) ──────────

    if (flow.kind === "WAITLIST_REMOVE" && flow.step === "WAITLIST_CONFIRM") {
      if (intent.type === "SELECT") {
        const item = state.lastList?.items[intent.index - 1];
        if (!item) {
          await this.reply(phone, OWNER_BOT_MESSAGES.invalidSelection());
          return true;
        }
        flow.appointmentId = item.id;
        flow.targetLabel = item.label;
        flow.summary = writeSummary("Remover da lista de espera", item.label);
        // A escolha do alvo e a confirmação são etapas distintas. Depois de
        // "1" (alvo), o próximo "1" confirma a ação.
        flow.step = "CONFIRM";
        await this.saveState(phone, state);
        await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(flow.summary));
        return true;
      }
      if (!flow.appointmentId) {
        await this.reply(phone, "Escolha quem saiu da lista de espera respondendo pelo número.");
        return true;
      }
      const confirmed =
        flow.riskClass === "SENSITIVE"
          ? text.trim() === "CONFIRMAR"
          : intent.type === "CONFIRM";
      if (confirmed) {
        await this.executeConfirmedAction(context, state, phone);
        return true;
      }
      await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(flow.summary ?? "Confirma?"));
      return true;
    }

    if (flow.kind === "WAITLIST_OFFER") {
      if (flow.step === "WAITLIST_DATE") {
        if (intent.type === "SELECT") {
          const item = state.lastList?.items[intent.index - 1];
          if (!item) {
            await this.reply(phone, OWNER_BOT_MESSAGES.invalidSelection());
            return true;
          }
          flow.appointmentId = item.id;
          flow.targetLabel = item.label;
          await this.saveState(phone, state);
          await this.reply(phone, OWNER_BOT_MESSAGES.askDate());
          return true;
        }
        if (!flow.appointmentId) {
          await this.reply(phone, "Escolha quem recebe a vaga respondendo pelo número.");
          return true;
        }
        const date = parseOwnerBotDate(text, todayInTimezone(this.now(), context.timezone));
        if (!date) {
          await this.reply(phone, OWNER_BOT_MESSAGES.askDate());
          return true;
        }
        flow.date = date;
        flow.step = "WAITLIST_TIME";
        await this.saveState(phone, state);
        await this.reply(phone, OWNER_BOT_MESSAGES.askTime());
        return true;
      }
      if (flow.step === "WAITLIST_TIME") {
        const time = parseOwnerBotTime(text);
        if (!time) {
          await this.reply(phone, OWNER_BOT_MESSAGES.askTime());
          return true;
        }
        flow.time = time;
        flow.step = "WAITLIST_CONFIRM";
        flow.targetLabel = flow.targetLabel ?? state.lastList?.items[0]?.label ?? "cliente";
        flow.summary = writeSummary(
          "Oferecer vaga",
          flow.targetLabel,
          [`Quando: ${formatDateLabel(flow.date ?? "")} às ${time}`]
        );
        await this.saveState(phone, state);
        await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(flow.summary));
        return true;
      }
      if (flow.step === "WAITLIST_CONFIRM") {
        const confirmed =
          flow.riskClass === "SENSITIVE"
            ? text.trim() === "CONFIRMAR"
            : intent.type === "CONFIRM" || (intent.type === "SELECT" && intent.index === 1);
        if (confirmed) {
          await this.executeConfirmedAction(context, state, phone);
          return true;
        }
        await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(flow.summary ?? "Confirma?"));
        return true;
      }
    }

    if (flow.kind === "REMINDER" && flow.step === "REMINDER_CONFIRM") {
      if (intent.type === "SELECT") {
        const item = state.lastList?.items[intent.index - 1];
        if (!item) {
          await this.reply(phone, OWNER_BOT_MESSAGES.invalidSelection());
          return true;
        }
        flow.appointmentId = item.id;
        flow.targetLabel = item.label;
        flow.summary = writeSummary("Enviar lembrete", item.label);
        // O próximo número confirma o lembrete do alvo escolhido.
        flow.step = "CONFIRM";
        await this.saveState(phone, state);
        await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(flow.summary));
        return true;
      }
      if (!flow.appointmentId) {
        await this.reply(phone, "Escolha para quem enviar o lembrete respondendo pelo número.");
        return true;
      }
      const confirmed =
        flow.riskClass === "SENSITIVE" ? text.trim() === "CONFIRMAR" : intent.type === "CONFIRM";
      if (confirmed) {
        await this.executeConfirmedAction(context, state, phone);
        return true;
      }
      await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(flow.summary ?? "Confirma?"));
      return true;
    }

    if (flow.kind === "CLIENT_MESSAGE" && flow.step === "CLIENT_MESSAGE_TEXT") {
      const message = text.trim();
      if (!message) {
        await this.reply(phone, "Qual mensagem devo enviar?");
        return true;
      }
      flow.message = message;
      flow.step = "CONFIRM";
      flow.summary = writeSummary(
        "Enviar mensagem",
        flow.clientName ?? "cliente",
        [`Mensagem: "${message.slice(0, 120)}"`]
      );
      await this.saveState(phone, state);
      await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(flow.summary));
      return true;
    }

    return false;
  }

  private scheduleSummary(context: OwnerBotLinkContext, flow: OwnerBotFlow): string {
    const labels = getOwnerBotLabels(context.segment);
    const serviceName = flow.serviceName ?? labels.service;
    return writeSummary("Agendar horário", flow.clientName ?? "cliente", [
      `${labels.service}: ${serviceName}`,
      `Quando: ${formatDateLabel(flow.date ?? "")} às ${flow.time ?? ""}`,
    ]);
  }

  // ─── Execução ──────────────────────────────────────────────────────────────

  private async executeConfirmedAction(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    phone: string
  ): Promise<void> {
    const flow = state.flow;
    if (!flow) return;

    // O segmento pode ter mudado entre o pedido e a confirmação. A escrita
    // legada não pode escapar da política do segmento nesse intervalo.
    const requiredCapability = LEGACY_FLOW_CAPABILITIES[flow.kind];
    if (requiredCapability && !ownerBotSupports(context.segment, requiredCapability)) {
      await this.clearFlow(state, phone);
      await this.reply(
        phone,
        "Esta ação não está disponível para este tipo de estabelecimento."
      );
      return;
    }

    // Confirmações concorrentes da mesma operação executam uma só vez.
    // Sem suporte de idempotência, a escrita falha fechada.
    if (!flow.operationId) {
      await this.log(
        context,
        phone,
        flow.kind,
        flow.riskClass ?? "WRITE",
        flow,
        "ERROR",
        "IDEMPOTENCY_UNAVAILABLE"
      );
      await this.reply(phone, "Não consegui confirmar esta ação agora. Tente de novo em instantes.");
      return;
    }
    if (!this.store.consumeOperation) {
      await this.log(
        context,
        phone,
        flow.kind,
        flow.riskClass ?? "WRITE",
        flow,
        "ERROR",
        "IDEMPOTENCY_UNAVAILABLE"
      );
      await this.reply(phone, "Não consegui confirmar esta ação agora. Tente de novo em instantes.");
      return;
    }
    if (!(await this.store.consumeOperation(flow.operationId))) {
      return;
    }

    const actor: OwnerBotActor = {
      userId: context.userId,
      role: "OWNER",
      barbershopId: context.barbershopId,
    };
    let sideEffectCompleted = false;

    try {
      switch (flow.kind) {
        case "SCHEDULE": {
          const created = await this.actions.createAppointment(
            {
              barbershopId: context.barbershopId,
              serviceId: flow.serviceId ?? "",
              customerName: flow.clientName ?? "",
              whatsapp: flow.clientPhone ?? "",
              date: flow.date ?? "",
              time: flow.time ?? "",
            },
            actor
          );
          sideEffectCompleted = true;
          await this.log(context, phone, "SCHEDULE", "WRITE", flow, "SUCCESS");
          await this.clearFlow(state, phone);
          await this.reply(
            phone,
            OWNER_BOT_MESSAGES.scheduleSuccess(
              created.customerName,
              formatRelativeDateLabel(
                flow.date ?? "",
                todayInTimezone(this.now(), context.timezone)
              ),
              created.time,
              created.serviceName ?? "serviço"
            )
          );
          return;
        }

        case "WALK_IN": {
          await this.actions.joinQueue(
            {
              barbershopId: context.barbershopId,
              serviceId: flow.serviceId ?? "",
              customerName: flow.clientName ?? "",
              whatsapp: flow.clientPhone ?? "",
            },
            actor
          );
          sideEffectCompleted = true;
          await this.log(context, phone, "WALK_IN", "WRITE", flow, "SUCCESS");
          await this.clearFlow(state, phone);
          await this.reply(phone, OWNER_BOT_MESSAGES.walkInSuccess(flow.summary ?? ""));
          return;
        }

        case "CANCEL": {
          await this.actions.cancelAppointment(flow.appointmentId ?? "", actor);
          sideEffectCompleted = true;
          await this.log(context, phone, "CANCEL", "WRITE", flow, "SUCCESS");
          await this.clearFlow(state, phone);
          await this.reply(phone, OWNER_BOT_MESSAGES.cancelSuccess(flow.summary ?? ""));
          return;
        }

        case "RESCHEDULE": {
          await this.actions.rescheduleAppointment(
            flow.appointmentId ?? "",
            { date: flow.date ?? "", time: flow.time ?? "" },
            actor
          );
          sideEffectCompleted = true;
          await this.log(context, phone, "RESCHEDULE", "WRITE", flow, "SUCCESS");
          await this.clearFlow(state, phone);
          await this.reply(phone, OWNER_BOT_MESSAGES.rescheduleSuccess(flow.summary ?? ""));
          return;
        }

        case "CHECK_IN": {
          await this.actions.checkIn(flow.appointmentId ?? "", actor);
          sideEffectCompleted = true;
          await this.log(context, phone, "CHECK_IN", "WRITE", flow, "SUCCESS");
          await this.clearFlow(state, phone);
          await this.reply(phone, OWNER_BOT_MESSAGES.checkInSuccess(flow.summary ?? ""));
          return;
        }

        case "COMPLETE": {
          const flowEntities = flow.entities as
            { amount?: number; paymentMethod?: string } | undefined;
          await this.actions.completeAppointment(flow.appointmentId ?? "", actor, {
            ...(flowEntities?.amount !== undefined ? { finalPrice: flowEntities.amount } : {}),
            ...(flowEntities?.paymentMethod ? { paymentMethod: flowEntities.paymentMethod } : {}),
          });
          sideEffectCompleted = true;
          await this.log(context, phone, "COMPLETE", "WRITE", flow, "SUCCESS");
          await this.clearFlow(state, phone);
          const next = await this.nextClientLabel(context);
          await this.reply(
            phone,
            `${OWNER_BOT_MESSAGES.completeSuccess(flow.summary ?? "")}\n\n${OWNER_BOT_MESSAGES.nextClient(
              next
            )}`
          );
          return;
        }

        case "NO_SHOW": {
          await this.actions.markNoShow(flow.appointmentId ?? "", actor);
          sideEffectCompleted = true;
          await this.log(context, phone, "NO_SHOW", "WRITE", flow, "SUCCESS");
          await this.clearFlow(state, phone);
          await this.reply(phone, OWNER_BOT_MESSAGES.noShowSuccess(flow.summary ?? ""));
          return;
        }

        case "WAITLIST_REMOVE": {
          await this.actions.removeWaitlistEntry(context.barbershopId, flow.appointmentId ?? "");
          sideEffectCompleted = true;
          await this.log(context, phone, "WAITLIST_REMOVE", "WRITE", flow, "SUCCESS");
          await this.clearFlow(state, phone);
          await this.reply(phone, "Removido da lista de espera.");
          return;
        }

        case "WAITLIST_OFFER": {
          await this.actions.offerWaitlistSlot(context.barbershopId, flow.appointmentId ?? "", {
            date: flow.date ?? "",
            time: flow.time ?? "",
            staffId: "",
          });
          sideEffectCompleted = true;
          await this.log(context, phone, "WAITLIST_OFFER", "WRITE", flow, "SUCCESS");
          await this.clearFlow(state, phone);
          await this.reply(phone, `Vaga oferecida: ${flow.summary ?? ""}`);
          return;
        }

        case "REMINDER": {
          const appointments = await this.actions.listAppointments(
            context.barbershopId,
            todayInTimezone(this.now(), context.timezone)
          );
          const appointment = appointments.find((item) => item.id === flow.appointmentId);
          if (appointment?.whatsapp) {
            await this.actions.sendToShopClient(
              context.barbershopId,
              appointment.whatsapp,
              `Olá ${appointment.customerName}! Lembrete do seu horário às ${appointment.time} (${appointment.serviceName ?? "serviço"}).`,
              {
                clientId: null,
                type: "APPOINTMENT_REMINDER",
                idempotencyKey: flow.operationId
                  ? `ownerbot:reminder:${flow.operationId}`
                  : undefined,
              }
            );
          }
          sideEffectCompleted = true;
          await this.log(context, phone, "REMINDER", "WRITE", flow, "SUCCESS");
          await this.clearFlow(state, phone);
          await this.reply(phone, `Lembrete enviado para ${flow.summary ?? "o cliente"}.`);
          return;
        }

        case "CLIENT_CREATE": {
          const created = await this.actions.createClient(
            {
              name: flow.clientName ?? "",
              whatsapp: flow.clientPhone ?? undefined,
            },
            actor
          );
          sideEffectCompleted = true;
          await this.log(context, phone, "CLIENT_CREATE", flow.riskClass ?? "WRITE", flow, "SUCCESS");
          await this.clearFlow(state, phone);
          await this.reply(phone, `Cliente ${created.name} cadastrado.`);
          return;
        }

        case "CLIENT_UPDATE": {
          await this.actions.updateClient(
            flow.clientId ?? "",
            { whatsapp: flow.clientPhone ?? "" },
            actor
          );
          sideEffectCompleted = true;
          await this.log(context, phone, "CLIENT_UPDATE", flow.riskClass ?? "WRITE", flow, "SUCCESS");
          await this.clearFlow(state, phone);
          await this.reply(
            phone,
            `WhatsApp de ${flow.clientName ?? "cliente"} atualizado para ${maskPhone(
              flow.clientPhone ?? ""
            )}.`
          );
          return;
        }

        case "CLIENT_MESSAGE": {
          const clients = await this.actions.listClients(context.barbershopId, { limit: 50 });
          const client = clients.find((item) => item.id === flow.clientId);
          if (client?.whatsapp) {
            const sent = await this.actions.sendToShopClient(
              context.barbershopId,
              client.whatsapp,
              flow.message ?? "",
              {
                clientId: client.id,
                type: "OWNER_BOT_MESSAGE",
                idempotencyKey: flow.operationId
                  ? `ownerbot:message:${flow.operationId}`
                  : undefined,
              }
            );
            if (!sent.ok) throw new AppError(sent.error ?? "WhatsApp indisponível");
          }
          sideEffectCompleted = true;
          await this.log(context, phone, "CLIENT_MESSAGE", "WRITE", flow, "SUCCESS");
          await this.clearFlow(state, phone);
          await this.reply(phone, `Mensagem enviada para ${flow.clientName ?? "o cliente"}.`);
          return;
        }

        case "UNLINK": {
          await this.repo.revokeLink(context.linkId);
          sideEffectCompleted = true;
          await this.log(context, phone, "UNLINK", "WRITE", flow, "SUCCESS");
          state.activeShopId = undefined;
          await this.clearFlow(state, phone);
          await this.reply(phone, OWNER_BOT_MESSAGES.unlinked());
          return;
        }
      }
    } catch (error: unknown) {
      const businessError = isOwnerBotBusinessError(error);
      const message = ownerBotErrorMessage(error);
      logger.warn(
        { err: error, flowKind: flow.kind },
        "Falha ao executar ação confirmada do assistente"
      );
      await this.log(context, phone, flow.kind, flow.riskClass ?? "WRITE", flow, "ERROR", message);
      if (sideEffectCompleted) {
        // A escrita já foi concluída; uma falha posterior (auditoria, estado ou
        // próxima consulta) não pode liberar a reserva e permitir duplicação.
        state.flow = undefined;
        state.lastList = undefined;
        await this.saveState(phone, state).catch((err: unknown) => {
          logger.warn({ err }, "Falha ao limpar estado após ação concluída");
        });
        await this.reply(phone, "Ação concluída, mas não consegui atualizar o resumo.");
        return;
      }
      if (businessError) {
        // Erro de negócio explícito: a operação não se aplica — encerra o fluxo.
        await this.clearFlow(state, phone);
        await this.reply(
          phone,
          message === OWNER_BOT_GENERIC_ERROR
            ? "Não consegui concluir esta ação."
            : `Não consegui concluir: ${message}.`
        );
      } else {
        // Falha transitória: libera a reserva e mantém o fluxo para nova
        // confirmação. Sem o release, a tentativa seguinte ficaria presa.
        if (flow.operationId) {
          try {
            await this.store.releaseOperation?.(flow.operationId);
          } catch (releaseError) {
            // Se o Redis não confirmou o cancelamento, a tentativa seguinte
            // recebe um id novo. A reserva antiga fica sem efeito para este
            // fluxo e não pode duplicar a ação.
            logger.warn({ err: releaseError }, "Falha ao liberar reserva da operação");
            flow.operationId = randomUUID();
          }
        }
        await this.saveState(phone, state);
        await this.reply(
          phone,
          "Não consegui concluir agora. Tente confirmar de novo em instantes."
        );
      }
    }
  }

  private async nextClientLabel(context: OwnerBotLinkContext): Promise<string | null> {
    const waiting = await this.actions.listWaitingQueue(context.barbershopId);
    const next = waiting[0];
    if (next) return `${next.customerName} (${next.serviceName ?? "serviço"})`;

    const today = todayInTimezone(this.now(), context.timezone);
    const appointments = await this.actions.listAppointments(context.barbershopId, today);
    const nowTime = this.now().toISOString().slice(11, 16);
    const upcoming = appointments.find(
      (item) => item.status === "CONFIRMED" && item.time > nowTime
    );
    return upcoming ? `${upcoming.time} — ${upcoming.customerName}` : null;
  }

  // ─── Desfazer ──────────────────────────────────────────────────────────────

  private async handleUndo(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    phone: string
  ): Promise<void> {
    const undo = state.undo;
    const fresh = undo && this.now().getTime() - undo.at <= UNDO_TTL_MS ? undo : undefined;
    if (!fresh) {
      await this.reply(
        phone,
        "Não tenho nenhuma ação recente para desfazer (a janela é de 2 minutos)."
      );
      return;
    }

    const undoFn = UNDOABLE_COMMANDS[fresh.commandId];
    if (!undoFn) {
      state.undo = undefined;
      await this.saveState(phone, phone ? state : state);
      await this.reply(phone, "Essa ação não pode ser desfeita com segurança.");
      return;
    }

    const ctx = this.buildCommandContext(
      context,
      state,
      { raw: "desfazer" },
      OWNER_BOT_DEFAULT_PREFS,
      true
    );
    try {
      const message = await undoFn(ctx, fresh.affectedIds);
      if (fresh.logId) await this.repo.markActionUndone(fresh.logId).catch(() => undefined);
      state.undo = undefined;
      await this.saveState(phone, state);
      await this.log(context, phone, `UNDO:${fresh.commandId}`, "WRITE", {}, "SUCCESS");
      await this.reply(phone, `${message} Quer ver o resultado atual?`);
    } catch (error: unknown) {
      logger.warn({ err: error }, "Falha ao desfazer ação do assistente");
      const msg = ownerBotErrorMessage(error);
      await this.reply(
        phone,
        msg === OWNER_BOT_GENERIC_ERROR
          ? "Não consegui desfazer agora. Tente de novo em instantes."
          : `Não consegui desfazer: ${msg}.`
      );
    }
  }

  // ─── Contexto de comando ──────────────────────────────────────────────────

  /**
   * Entidades seguras para o estado efêmero. Campos livres são sanitizados;
   * o telefone permanece estruturado porque pode ser necessário para concluir
   * a operação e o estado expira em 15 minutos.
   */
  private persistableEntities(entities: OwnerBotEntities): OwnerBotEntities {
    const safe = sanitizeOwnerBotValue({ ...entities }) as OwnerBotEntities;
    if (entities.phone) safe.phone = entities.phone;
    return safe;
  }

  /**
   * Estado seguro para Redis. Texto livre, rótulos e mensagens são
   * sanitizados; telefones necessários à operação ficam nos campos
   * estruturados e expiram junto com o estado.
   */
  private persistableState(state: OwnerBotConversationState): OwnerBotConversationState {
    const safe: OwnerBotConversationState = {
      ...state,
      ...(state.pendingReplayText
        ? { pendingReplayText: sanitizeOwnerBotText(state.pendingReplayText) }
        : {}),
      ...(state.pendingReplayPhone ? { pendingReplayPhone: state.pendingReplayPhone } : {}),
      ...(state.pendingMediaImport
        ? {
            pendingMediaImport: {
              ...state.pendingMediaImport,
              media: {
                ...state.pendingMediaImport.media,
                ...(state.pendingMediaImport.media.fileName
                  ? {
                      fileName: sanitizeOwnerBotText(state.pendingMediaImport.media.fileName),
                    }
                  : {}),
              },
            },
          }
        : {}),
    };

    if (state.flow) {
      safe.flow = {
        ...state.flow,
        ...(state.flow.entities
          ? {
              entities: this.persistableEntities(
                state.flow.entities as OwnerBotEntities
              ) as Record<string, unknown>,
            }
          : {}),
        ...(state.flow.clientName
          ? { clientName: sanitizeOwnerBotText(state.flow.clientName) }
          : {}),
        ...(state.flow.serviceName
          ? { serviceName: sanitizeOwnerBotText(state.flow.serviceName) }
          : {}),
        ...(state.flow.auxiliaryValue
          ? { auxiliaryValue: sanitizeOwnerBotText(state.flow.auxiliaryValue) }
          : {}),
        ...(state.flow.field
          ? {
              field: {
                ...state.flow.field,
                prompt: sanitizeOwnerBotText(state.flow.field.prompt),
              },
            }
          : {}),
        ...(state.flow.summary ? { summary: sanitizeOwnerBotText(state.flow.summary) } : {}),
        ...(state.flow.confirmationSummary
          ? { confirmationSummary: sanitizeOwnerBotText(state.flow.confirmationSummary) }
          : {}),
        ...(state.flow.targetLabel
          ? { targetLabel: sanitizeOwnerBotText(state.flow.targetLabel) }
          : {}),
        ...(state.flow.message ? { message: sanitizeOwnerBotText(state.flow.message) } : {}),
      };
    }

    if (state.lastList) {
      safe.lastList = {
        ...state.lastList,
        items: state.lastList.items.map((item) => ({
          ...item,
          label: sanitizeOwnerBotText(item.label),
        })),
        ...(state.lastList.raw ? { raw: sanitizeOwnerBotText(state.lastList.raw) } : {}),
        ...(state.lastList.entities
          ? {
              entities: this.persistableEntities(
                state.lastList.entities as OwnerBotEntities
              ) as Record<string, unknown>,
            }
          : {}),
      };
    }

    if (state.memory) {
      safe.memory = {
        ...state.memory,
        entities: this.persistableEntities(
          state.memory.entities as OwnerBotEntities
        ) as Record<string, unknown>,
      };
    }

    return safe;
  }

  private buildEntities(
    raw: string,
    context: OwnerBotLinkContext,
    _state: OwnerBotConversationState,
    mentionedPhone?: string
  ): OwnerBotEntities {
    const timezone = context.timezone;
    const now = this.now();
    const period =
      resolveOwnerBotPeriod(normalizeText(raw), timezone, now) ??
      resolveOwnerBotPeriod(normalizeText(raw), timezone, now, "day");
    const entities: OwnerBotEntities = {
      raw: normalizeText(raw),
      period: period as OwnerBotPeriod,
    };
    const amount = extractOwnerBotAmount(raw);
    if (amount) entities.amount = amount;
    const phone = mentionedPhone ?? extractOwnerBotPhone(raw);
    if (phone) entities.phone = phone;
    const clientName = extractOwnerBotPersonName(raw);
    if (clientName) entities.clientName = clientName;
    const serviceName = extractOwnerBotServiceName(raw);
    if (serviceName) entities.serviceName = serviceName;
    const subject = extractOwnerBotSubject(raw);
    if (subject) entities.subject = subject;
    const time = raw.match(/\b(\d{1,2}:\d{2})\b/)?.[1];
    if (time) entities.time = time;
    return entities;
  }

  private recallMemory(
    state: OwnerBotConversationState,
    entities: OwnerBotEntities,
    barbershopId?: string
  ): { commandId: string; entities: OwnerBotEntities } | null {
    const memory = state.memory;
    if (!memory) return null;
    if (this.now().getTime() - memory.at > MEMORY_TTL_MS) return null;
    // Memória da unidade anterior não vaza para a nova.
    if (barbershopId && memory.barbershopId && memory.barbershopId !== barbershopId) return null;

    const merged: OwnerBotEntities = { ...(memory.entities as OwnerBotEntities), ...entities };
    // Follow-up curto ("e amanhã?", "e da maria?") herda o que faltou.
    const isFollowUp =
      /^(e|e ai|e ai|e dai|e dai|e depois|e o que mais)\b/.test(entities.raw) ||
      /^(amanha|ontem|hoje|semana passada|mes passado)\b/.test(entities.raw);
    if (!isFollowUp && !entities.clientName && !entities.period && !entities.amount) {
      return null;
    }
    return { commandId: memory.commandId, entities: merged };
  }

  private buildCommandContext(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    entities: OwnerBotEntities,
    preferences: OwnerBotPreferences,
    confirmed: boolean,
    operationId?: string
  ): OwnerBotCommandContext {
    const timezone = context.timezone;
    const now = this.now();
    const profile = getOwnerBotSegmentProfile(context.segment);
    const labels = getOwnerBotLabels(context.segment);

    return {
      link: context,
      actor: {
        userId: context.userId,
        role: "OWNER",
        barbershopId: context.barbershopId,
      },
      segment: context.segment,
      labels: {
        client: labels.client ?? "cliente",
        clientPlural: labels.clientPlural ?? "clientes",
        service: labels.service ?? "serviço",
        servicePlural: labels.servicePlural ?? "serviços",
        professional: labels.professional ?? "profissional",
        professionalPlural: labels.professionalPlural ?? "profissionais",
        queue: labels.queue ?? "fila",
        staff: labels.staff ?? "equipe",
        appointment: labels.appointment ?? "horário",
        shopNoun: profile.vocabulary.todayNoun,
        ticketUnit: profile.vocabulary.ticketUnit,
      },
      linkedShops: [],
      raw: entities.raw,
      commands: ownerBotCommandsForSegment(OWNER_BOT_COMMANDS, context.segment),
      actions: this.actions,
      preferences,
      state,
      now,
      timezone,
      periods: {
        day: resolveOwnerBotPeriod("", timezone, now, "day")!,
        week: resolveOwnerBotPeriod("", timezone, now, "week")!,
        month: resolveOwnerBotPeriod("", timezone, now, "month")!,
      },
      confirmed,
      ...(operationId ? { operationId } : {}),
    };
  }

  private async listShops(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    phone: string
  ): Promise<void> {
    const links = await this.repo.findActiveLinksByUser(context.userId);
    if (links.length <= 1) {
      await this.reply(phone, OWNER_BOT_MESSAGES.activeShop(context.barbershopName));
      return;
    }
    state.lastList = {
      kind: "SHOPS",
      items: links.map((link) => ({ id: link.barbershopId, label: link.barbershop.name })),
    };
    await this.saveState(phone, state);
    await this.reply(
      phone,
      `Qual unidade?\n${links
        .map((link, index) => `${index + 1}. ${link.barbershop.name}`)
        .join("\n")}`
    );
  }

  // ─── Auditoria ─────────────────────────────────────────────────────────────

  private async logCommand(
    context: OwnerBotLinkContext,
    phone: string,
    command: OwnerBotCommand,
    entities: OwnerBotEntities,
    outcome: { affectedIds?: string[] },
    canUndo: boolean
  ): Promise<string | undefined> {
    try {
      return await this.repo.logAction({
        barbershopId: context.barbershopId,
        userId: context.userId,
        phoneMasked: maskPhone(phone),
        action: command.id,
        status: "SUCCESS",
        request: { raw: sanitizeOwnerBotText(entities.raw).slice(0, 200) },
        commandId: command.id,
        riskClass: command.risk,
        affectedIds: outcome.affectedIds ?? [],
        canUndo,
      });
    } catch (err) {
      logger.warn({ err }, "Falha ao registrar ação do assistente");
      return undefined;
    }
  }

  private async log(
    context: OwnerBotLinkContext,
    phone: string,
    action: string,
    riskClass: string,
    request: unknown,
    status: "SUCCESS" | "ERROR" = "SUCCESS",
    errorMessage?: string
  ): Promise<void> {
    await this.repo
      .logAction({
        barbershopId: context.barbershopId,
        userId: context.userId,
        phoneMasked: maskPhone(phone),
        action,
        status,
        request: sanitizeOwnerBotValue(request),
        errorMessage: errorMessage ? sanitizeOwnerBotText(errorMessage) : null,
        riskClass,
      })
      .catch((err: unknown) => logger.warn({ err }, "Falha ao registrar ação do assistente"));
  }

  // ─── Utilidades ────────────────────────────────────────────────────────────

  private async reply(phone: string, text: string): Promise<void> {
    // Pausado = silêncio total. Vale para toda resposta, inclusive as recusas
    // que acontecem antes do ponto de envio.
    if (await this.isPaused()) return;
    if (!text.trim()) return;
    // Privacidade: nenhuma resposta sai com CPF/CNPJ/telefone/e-mail inteiros.
    const parts = splitMessage(sanitizeOwnerBotText(text));
    for (const part of parts) {
      try {
        const sent = await this.messenger.send(phone, part, true);
        if (!sent) {
          logger.warn({ phone: maskPhone(phone) }, "Resposta do assistente não enviada");
        }
      } catch (err) {
        logger.warn({ err }, "Erro ao enviar resposta do assistente");
      }
    }
  }

  private async clearFlow(state: OwnerBotConversationState, phone: string): Promise<void> {
    state.flow = undefined;
    state.lastList = undefined;
    await this.saveState(phone, state);
  }

  private async saveState(phone: string, state: OwnerBotConversationState): Promise<void> {
    state.updatedAt = this.now().getTime();
    await this.store.setState(phone, this.persistableState(state));
  }
}

const OWNER_BOT_DEFAULT_PREFS = {
  enabled: true,
  blocked: false,
  briefingEnabled: false,
  briefingTime: "07:30",
  summaryEnabled: false,
  summaryTime: "21:00",
  alertsEnabled: true,
  alertTypes: [],
  tone: "FRIENDLY",
  language: "pt-BR",
} as OwnerBotPreferences;

/** Divide a resposta em partes de no máximo 1500 caracteres (limite do WhatsApp). */
export function splitMessage(text: string, max = 1500): string[] {
  const truncated = truncateMessage(text, max);
  if (truncated.length <= max) return [truncated];
  const parts: string[] = [];
  let remaining = truncated;
  while (remaining.length > max) {
    const cut = remaining.lastIndexOf("\n", max);
    const index = cut > 0 ? cut : max;
    parts.push(remaining.slice(0, index).trimEnd());
    remaining = remaining.slice(index).trimStart();
  }
  if (remaining) parts.push(remaining);
  return parts;
}

/**
 * Forma de pagamento digitada pelo dono no encerramento do atendimento.
 * Aceita "pix", "dinheiro", "cartao"/"credito"/"debito" e "fiado".
 */
export function parseOwnerBotPaymentMethod(text: string): string | null {
  const normalized = normalizeText(text);
  if (!normalized) return null;
  if (/\bfiado\b/.test(normalized)) return "fiado";
  if (/\bpix\b/.test(normalized)) return "pix";
  if (/\bdinheiro\b|\bcedula\b|\bcaixa\b/.test(normalized)) return "cash";
  if (/\bcredito\b/.test(normalized)) return "credit_card";
  if (/\bdebito\b/.test(normalized)) return "debit_card";
  if (/\bcartao\b|\bcard\b/.test(normalized)) return "credit_card";
  return null;
}
