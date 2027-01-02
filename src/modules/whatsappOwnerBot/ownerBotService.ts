import type { OwnerBotAddon } from "./types";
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
import { prisma } from "@/libs/prismaClient";
import { findSalonScope, isPlatformInstance, isStaffOnlyPhone, salonScope, shopAllowsPhone } from "./salonBot";
import { setNumberConnection } from "./extraNumbers";
import { changeNumber, describeNumbers, parseNumberCommand } from "./numberCommands";
import { hashOwnerBotLinkCode, verifyOwnerBotLinkCode } from "./linkCode";
import {
  formatDateLabel,
  formatRelativeDateLabel,
  maskPhone,
  OWNER_BOT_MESSAGES,
} from "./messages";
import { parseOwnerBotIntent } from "./intentParser";
import { resolveListChoice } from "./listChoice";
import { LATE_AFTER_MS, lateQuestion, loadValidUntil } from "./lateMessage";
import {
  formatPrice,
  numbered,
  serviceCategories,
  serviceLines,
  servicesOfCategory,
} from "./serviceMenu";
import { restoreMentionedPhone } from "./commands/extractors";
import { parseOwnerBotDate, parseOwnerBotFutureDate, splitOwnerBotTime, isAmbiguousWhen, parseOwnerBotTime, todayInTimezone, normalizeText } from "./dateParser";
import { randomUUID } from "node:crypto";
import { getOwnerBotLabels, getOwnerBotSegmentProfile, ownerBotSupports } from "./segmentProfiles";
import { OwnerBotRepository } from "./ownerBotRepository";
import { createOwnerBotStore, type OwnerBotStore } from "./ownerBotStore";
import { EvolutionOwnerBotMessenger, type OwnerBotMessenger } from "./ownerBotMessenger";
import { createOwnerBotActions, type OwnerBotActions, type OwnerBotActor } from "./ownerBotActions";
import { getOwnerBotPreferences, type OwnerBotPreferences } from "./ownerBotPreferences";
import {
  evaluateBarbershopAccess,
  type BarbershopAccessDecision,
  type BarbershopAccessRequirement,
} from "@/shared/services/barbershopAccessPolicy";
import {
  ownerBotActorHasPermission,
  ownerBotCommandAccess,
  ownerBotCommandPlanRequirements,
  ownerBotCommandRuntimeAvailable,
} from "./commands/access";
import { isAdvertisingRestricted } from "@/shared/segments/advertising";
import { isPostsEnabled } from "@/config/env";
import type { AccessDecision } from "@/shared/services/accessPolicy";
import { toSafeOwnerBotError } from "./ownerBotErrors";
import { ownerBotAccessMessage } from "./errors";
import { ownerBotSafeLogError, sanitizeOwnerBotText } from "./ownerBotPrivacy";
import { parseOwnerBotContinuationValue, parseOwnerBotListSelection } from "./ownerBotContinuation";
import {
  OWNER_BOT_COMMANDS,
  getOwnerBotCommand,
  matchOwnerBotCommand,
  buildOwnerBotSegmentCatalog,
  ownerBotCommandsForSegment,
} from "./commands/registry";
import { resolveOwnerBotPeriod } from "./commands/periods";
import { isContinuationQuestion, isDayQuestion } from "./commands/askedDate";
import {
  extractOwnerBotAmount,
  extractOwnerBotPersonName,
  extractOwnerBotPhone,
  extractOwnerBotServiceName,
  extractOwnerBotStaffName,
  extractOwnerBotSubject,
} from "./commands/extractors";
import { truncateMessage } from "./commands/helpers";
import type {
  OwnerBotCommand,
  OwnerBotCommandContext,
  OwnerBotCommandOutcome,
  OwnerBotEntities,
  OwnerBotPeriod,
} from "./commands/types";
import type {
  OwnerBotConversationState,
  OwnerBotFlow,
  OwnerBotIncomingMessage,
  OwnerBotIntent,
  OwnerBotLinkContext,
} from "./types";
import { replyToClient } from "./clientSelfService";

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

export type OwnerBotServiceDeps = {
  /** Remarcar/cancelar pedido por cliente no número da plataforma. */
  clientReply?: typeof replyToClient;
  repo?: OwnerBotRepository;
  store?: OwnerBotStore;
  messenger?: OwnerBotMessenger;
  actions?: OwnerBotActions;
  /** Compatibilidade com testes e integrações que injetam só o booleano. */
  hasAccess?: (barbershopId: string) => Promise<boolean>;
  /** Política compartilhada; recebe ator e requisitos do comando. */
  evaluateAccess?: (input: {
    barbershopId: string;
    userId?: string | null;
    role?: string | null;
    requirements?: BarbershopAccessRequirement[];
    now?: Date;
  }) => Promise<BarbershopAccessDecision>;
  /**
   * Decisores de acesso individuais (design legado dos middlewares HTTP —
   * `shared/services/accessPolicy`). Testes injetam versões permissivas
   * para não depender de banco.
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

const appointmentSnapshot = (item: { date: Date | string; time: string; status: string }) =>
  `${(item.date instanceof Date ? item.date.toISOString() : String(item.date)).slice(0, 10)}|${item.time}|${item.status}`;

/** Importação de planilha/foto pelo WhatsApp: desligada, salvo `OWNER_BOT_FILE_IMPORT=on`. */
const fileImportEnabled = () => process.env.OWNER_BOT_FILE_IMPORT === "on";

const FILE_IMPORT_DISABLED_MESSAGE =
  "O cadastro por planilha ou foto pelo WhatsApp está desativado. Para cadastrar suas informações, acesse o painel do AgendaJá.";

export class OwnerBotService {
  private clientReply: typeof replyToClient;
  private repo: OwnerBotRepository;
  private store: OwnerBotStore;
  private messenger: OwnerBotMessenger;
  private actions: OwnerBotActions;
  private hasAccess?: (barbershopId: string) => Promise<boolean>;
  private evaluateAccess: NonNullable<OwnerBotServiceDeps["evaluateAccess"]>;
  /** Decisores legados de acesso (design dos middlewares HTTP — `access`). */
  private access?: OwnerBotAccessEvaluators;
  private now: () => Date;
  private isPaused: () => Promise<boolean>;

  constructor(deps: OwnerBotServiceDeps = {}) {
    this.clientReply = deps.clientReply ?? replyToClient;
    this.repo = deps.repo ?? new OwnerBotRepository();
    this.store = deps.store ?? createOwnerBotStore();
    this.messenger = deps.messenger ?? new EvolutionOwnerBotMessenger();
    this.actions = deps.actions ?? createOwnerBotActions();
    this.hasAccess = deps.hasAccess;
    this.evaluateAccess = deps.evaluateAccess ?? evaluateBarbershopAccess;
    this.access = deps.access;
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
    const text = restoreMentionedPhone((message.text ?? "").trim(), message.mentionedPhone);
    const media = message.media;
    if (!phone) return;
    if (!text && !media) return;

    // Idempotência: a Evolution reenvia a mesma mensagem (key.id) em retries.
    // A marca só é concluída ao fim do processamento; falha transitória
    // libera a chave e relança para o BullMQ tentar de novo.
    const acquired = this.store.beginMessageProcessing
      ? await this.store.beginMessageProcessing(message.messageId)
      : !(await this.store.markMessageSeen(message.messageId));
    if (!acquired) return;

    try {
      if (message.instanceName?.startsWith("shop-")) {
        const scope = await findSalonScope(message.instanceName, phone);
        if (scope) await salonScope.run(scope, () => this.handleIncomingInner(message, phone, text));
      } else {
        await this.handleIncomingInner(message, phone, text);
      }
      await this.store.completeMessageProcessing?.(message.messageId);
    } catch (err) {
      await this.store.releaseMessageProcessing?.(message.messageId).catch(() => undefined);
      throw err;
    }
  }

  private validLinks(phone: string, links: ActiveLink[]): ActiveLink[] {
    // Revalidação por mensagem: o número que escreve precisa ser o telefone
    // CADASTRADO no salão (principal ou extra), o usuário precisa ser OWNER ativo e a loja ativa
    // (o repositório já filtra dono/loja; o telefone é conferido aqui porque
    // o formato gravado pode variar).
    return links.filter(
      (link) =>
        (!salonScope.getStore() || link.barbershopId === salonScope.getStore()!.barbershopId) &&
        link.user?.role === "OWNER" &&
        link.user?.active !== false &&
        link.barbershop.active !== false &&
        shopAllowsPhone(link.barbershop, phone)
    );
  }

  /** Vincula o número aos salões que o têm cadastrado. */
  private async linkByShopPhone(phone: string): Promise<boolean> {
    if (typeof this.repo.findOwnerShopsByPhone !== "function") return false;
    let linked = false;
    const scope = salonScope.getStore();
    const shops = scope
      ? await prisma.user.findMany({
          where: { barbershopId: scope.barbershopId, role: "OWNER", active: true, deletedAt: null },
          select: { id: true },
          take: 1,
        }).then((users) => users.map((u) => ({ barbershopId: scope.barbershopId, userId: u.id })))
      : await this.repo.findOwnerShopsByPhone(phone);
    for (const { barbershopId, userId } of shops) {
      if (await this.repo.findActiveLinkByPhoneAndShop(phone, barbershopId)) continue;
      await this.repo.createLink({ userId, barbershopId, normalizedPhone: phone });
      await this.repo
        .logAction({
          barbershopId,
          userId,
          phoneMasked: maskPhone(phone),
          action: "LINK",
          status: "SUCCESS",
          request: { linked: true, automatic: true },
        })
        .catch(() => undefined);
      linked = true;
    }
    return linked;
  }

  /** true = mensagem atrasada: não executar. */
  private async holdLateMessage(
    message: OwnerBotIncomingMessage,
    phone: string,
    text: string,
    links: ActiveLink[]
  ): Promise<boolean> {
    const { receivedAt } = message;
    const now = this.now().getTime();
    if (!receivedAt || now - receivedAt <= LATE_AFTER_MS) return false;
    const link = links[0];
    // Sem salão vinculado não há expediente: descarta só o que é muito antigo.
    if (!link) return now - receivedAt > 30 * 60_000;
    const timezone = link.barbershop.timezone || "America/Sao_Paulo";
    if (now <= (await loadValidUntil(link.barbershopId, timezone, receivedAt))) {
      await this.reply(phone, lateQuestion(text, receivedAt, timezone));
    }
    return true;
  }

  private async handleIncomingInner(
    message: OwnerBotIncomingMessage,
    phone: string,
    text: string
  ): Promise<void> {
    const media = message.media;
    const intent = parseOwnerBotIntent(text);
    let rawLinks = await this.repo.findActiveLinksByPhone(phone);
    // Número cadastrado no salão é reconhecido sozinho, sem código.
    if (intent.type !== "LINK_CODE" && !this.validLinks(phone, rawLinks).length) {
      if (await this.linkByShopPhone(phone)) {
        rawLinks = await this.repo.findActiveLinksByPhone(phone);
      }
    }
    // Mídia usa os vínculos brutos: `processMediaForLink` revalida cada
    // condição com log BLOCKED na ordem documentada. Texto usa filtrados.
    const links = media ? rawLinks : this.validLinks(phone, rawLinks);

    const staffOnly =
      links.length > 0 && links.every((link) => isStaffOnlyPhone(link.barbershop, phone));
    if (staffOnly && (media || intent.type === "LINK_CODE")) {
      await this.reply(phone, "Pelo seu número dá para ver e marcar a agenda. Escreva o que precisa.");
      return;
    }

    if (await this.holdLateMessage(message, phone, text, links)) return;

    if (media) {
      await this.handleIncomingMedia(phone, message, links);
      return;
    }

    if (intent.type === "LINK_CODE") {
      await this.handleLinkCode(phone, intent.code, links);
      return;
    }

    if (!links.length) {
      // Quem não é dono nem equipe só é atendido para remarcar ou cancelar.
      // Sem passar pelo filtro de privacidade, que quebraria o link.
      if (!message.instanceName?.startsWith("shop-") && !(await this.isPaused())) {
        const answer = await this.clientReply(phone, text);
        if (answer) await this.messenger.send(phone, answer, true);
      }
      return;
    }

    const state = (await this.store.getState(phone)) ?? { updatedAt: this.now().getTime() };

    if (!staffOnly && await this.handleNumberCommand(phone, text, links, state)) return;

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
      const choice = resolveListChoice(text, state.lastList.items, (entry) => entry.label);
      const item = choice.status === "ok" ? choice.item : undefined;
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
      state.activeShopId = item.id;
      state.lastList = undefined;
      state.pendingReplayText = undefined;
      state.memory = undefined;
      state.undo = undefined;
      state.flow = undefined;
      state.operationId = undefined;
      state.operationCommandId = undefined;
      state.operationWriteCounted = undefined;
      state.pendingDisambiguation = undefined;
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
          chosenPreferences
        );
      }
      return;
    }

    const context = await this.resolveContext(
      phone,
      links,
      state,
      intent.type === "SELECT" ? undefined : text
    );
    if (!context) return;

    await this.repo.touchLink(context.linkId).catch(() => undefined);

    const preferences = await this.checkGates(context, phone);
    if (!preferences) return;

    if (state.flow) {
      const consumed = await this.continueFlow(context, state, intent, text, phone, preferences);
      if (consumed) return;
    }

    await this.dispatchMessage(context, state, intent, text, phone, preferences);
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
      // Quem não é dono nem equipe só recebe notificações: sem resposta.
      return;
    }

    // 2+ vínculos: pedir escolha de salão, sem baixar/processar. Com a
    // importação desligada não há o que escolher.
    if (links.length > 1 && fileImportEnabled()) {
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
      await this.store.setState(phone, state);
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
    if (!shopAllowsPhone(link.barbershop, phone)) {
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

    // 3. Assinatura/trial ativo (a mesma política do app, com CPF do dono).
    const access = await this.evaluateOwnerAccess(this.toContext(link), ["SUBSCRIPTION"]);
    if (!access.allowed) {
      await this.reply(phone, access.safeMessage);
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

    // 3b. Importação por arquivo ou foto desligada (padrão). Nada é baixado.
    //     Respeita o envio pausado e a instância, como o restante do fluxo.
    if (!fileImportEnabled() && media.type !== "audio") {
      const settings = await getPlatformWhatsAppSettings().catch(() => null);
      if (!settings?.ownerBotGloballyEnabled || settings.outboundPaused) return;
      if (!isPlatformInstance(instanceName)) return;
      await this.reply(phone, FILE_IMPORT_DISABLED_MESSAGE);
      await this.repo
        .logAction({
          barbershopId: link.barbershopId,
          userId: link.userId,
          action: "IMPORT_MEDIA_REJECTED",
          status: "BLOCKED",
          request: { messageId: messageId, mediaType: media.type },
          errorMessage: "importação pelo WhatsApp desativada",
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
      const safe = toSafeOwnerBotError(err);
      const motivo = safe.message;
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
    if (media.type === "audio") {
      await this.reply(phone, "Ainda não consigo ouvir áudios. Escreva o que você precisa, por favor.");
      await this.repo
        .logAction({
          barbershopId: link.barbershopId,
          userId: link.userId,
          action: "IMPORT_MEDIA_REJECTED",
          status: "BLOCKED",
          request: { messageId: messageId, mediaType: media.type },
          errorMessage: "áudio não suportado",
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
      const safe = toSafeOwnerBotError(err);
      await this.reply(phone, safe.message);
      await this.repo
        .logAction({
          barbershopId: link.barbershopId,
          userId: link.userId,
          action: "IMPORT_MEDIA_RECEIVED",
          status: "ERROR",
          request: { messageId: messageId, mediaType: media.type },
          errorMessage: safe.message,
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
      const safe = toSafeOwnerBotError(err);
      await this.repo
        .logAction({
          barbershopId: link.barbershopId,
          userId: link.userId,
          action: "IMPORT_MEDIA_RECEIVED",
          status: "ERROR",
          request: { messageId: messageId, mediaType: media.type },
          errorMessage: safe.message,
        })
        .catch(() => undefined);
      await this.reply(phone, safe.message);
    }
  }

  /** Só o número principal do salão gerencia os extras, e incluir pede confirmação. */
  private async handleNumberCommand(
    phone: string,
    text: string,
    links: ActiveLink[],
    state: OwnerBotConversationState
  ): Promise<boolean> {
    const command = parseNumberCommand(text);
    const pending = state.pendingNumber;
    if (!command && !pending) return false;

    const shopId = pending?.barbershopId ?? state.activeShopId;
    const link =
      links.find((item) => item.barbershopId === shopId) ??
      (links.length === 1 ? links[0] : undefined);

    if (pending) {
      state.pendingNumber = undefined;
      await this.saveState(phone, state);
      if (!command) {
        const answer = text.trim().toLowerCase();
        if (/^(n[aã]o|cancelar)$/.test(answer)) {
          await this.reply(phone, "Certo, não adicionei.");
          return true;
        }
        if (answer !== "sim") return false;
      }
    }

    if (!link) {
      await this.reply(
        phone,
        "Envie *unidades* para escolher o salão, ou cadastre o número em Configurações > WhatsApp."
      );
      return true;
    }
    if (normalizeWhatsAppPhone(link.barbershop.whatsapp ?? "") !== phone) {
      await this.reply(phone, "Só o número principal do salão pode gerenciar os números.");
      return true;
    }
    const access = await this.evaluateOwnerAccess(this.toContext(link), ["SUBSCRIPTION"]);
    if (!access.allowed) {
      await this.reply(phone, access.safeMessage);
      return true;
    }

    if (!command) {
      await this.reply(phone, await changeNumber("ADD", link.barbershopId, pending!.phone));
    } else if (command.type === "LIST") {
      await this.reply(phone, await describeNumbers(link.barbershopId));
    } else if (!command.phone) {
      await this.reply(
        phone,
        `Escreva o número junto, com DDD. Ex.: *${command.type === "ADD" ? "adicionar" : "remover"} número 11 99999-9999*`
      );
    } else if (command.type === "REMOVE") {
      await this.reply(phone, await changeNumber("REMOVE", link.barbershopId, command.phone));
    } else {
      state.pendingNumber = { phone: command.phone, barbershopId: link.barbershopId };
      state.flow = undefined;
      await this.saveState(phone, state);
      await this.reply(
        phone,
        `Liberar o número ${command.phone} no ${link.barbershop.name}?\n` +
          "Ele terá o *mesmo acesso que você*, inclusive ao faturamento.\n\nResponda *sim* ou *não*."
      );
    }
    return true;
  }

  private async handleLinkCode(phone: string, code: string, links: ActiveLink[]): Promise<void> {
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
    if (!owner || !owner.active || owner.role !== "OWNER") {
      await this.reply(phone, OWNER_BOT_MESSAGES.linkInvalidCode());
      return;
    }

    // O número que escreve tem que ser o telefone cadastrado no salão.
    const shopPhone = normalizeWhatsAppPhone(shop.whatsapp ?? "");
    // Código gerado no painel e enviado por um número desconectado = reconectar.
    const disconnected = shop.extraWhatsappNumbers?.find(
      (item) => item.normalizedPhone === phone && item.disconnectedAt
    );
    if (disconnected) await setNumberConnection(shop.id, phone, true);
    else if (!shopAllowsPhone(shop, phone)) {
      await this.reply(phone, OWNER_BOT_MESSAGES.linkPhoneMismatch(maskPhone(shopPhone || phone)));
      return;
    }

    const access = await this.evaluateOwnerAccess(
      { barbershopId: shop.id, userId: pending.userId, role: owner.role },
      ["SUBSCRIPTION"]
    );
    if (!access.allowed) {
      await this.reply(phone, access.safeMessage);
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
    const staffOnly = isStaffOnlyPhone(link.barbershop, link.normalizedPhone);
    return {
      linkId: link.id,
      userId: link.userId,
      barbershopId: link.barbershopId,
      barbershopName: link.barbershop.name,
      normalizedPhone: link.normalizedPhone,
      segment: link.barbershop.businessSegment ?? "OTHER",
      ownerName: link.user.name,
      role: staffOnly ? "EMPLOYEE" : link.user.role,
      staffOnly,
      timezone: link.barbershop.timezone ?? "America/Sao_Paulo",
      permissions: staffOnly
        ? ["APPOINTMENTS_VIEW_ALL", "APPOINTMENTS_MANAGE"]
        : (link.user.permissions ?? []),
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
    const decision = await this.evaluateOwnerAccess(context, ["SUBSCRIPTION"]);
    if (!decision.allowed) {
      await this.log(
        context,
        phone,
        "ACCESS",
        "READ",
        { code: decision.code },
        "BLOCKED",
        decision.safeMessage
      );
      await this.reply(phone, decision.safeMessage);
      return null;
    }
    // CPF do dono bloqueado (inadimplência) — decisor legado (`access`),
    // mesma fonte dos middlewares HTTP.
    if (this.access?.cpf) {
      const cpf = await this.access.cpf(context.userId);
      if (!cpf.allowed) {
        const message = ownerBotAccessMessage(cpf);
        await this.log(context, phone, "ACCESS", "READ", { code: cpf.code }, "BLOCKED", message);
        await this.reply(phone, message);
        return null;
      }
    }
    return preferences;
  }

  /** Avalia a política compartilhada usando o ator real do vínculo. */
  private async evaluateOwnerAccess(
    context: Pick<OwnerBotLinkContext, "barbershopId" | "userId" | "role">,
    requirements: BarbershopAccessRequirement[]
  ): Promise<BarbershopAccessDecision> {
    if (this.hasAccess) {
      const allowed = await this.hasAccess(context.barbershopId);
      return allowed
        ? { allowed: true }
        : {
            allowed: false,
            code: "SUBSCRIPTION_REQUIRED",
            statusCode: 402,
            message: "Assinatura inativa",
            safeMessage: OWNER_BOT_MESSAGES.subscriptionBlocked(),
          };
    }

    return this.evaluateAccess({
      barbershopId: context.barbershopId,
      userId: context.userId,
      role: context.role,
      requirements,
      now: this.now(),
    });
  }

  /** Define a unidade ativa. Com mais de uma, pergunta ao dono qual é. */
  private async resolveContext(
    phone: string,
    links: ActiveLink[],
    state: OwnerBotConversationState,
    raw?: string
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
    // Trocar de unidade invalida memória/desfazer do contexto anterior. A
    // operação também não atravessa a fronteira: o mesmo id em outro salão
    // poderia colidir com um marker de idempotência já concluído.
    state.memory = undefined;
    state.undo = undefined;
    state.flow = undefined;
    state.operationId = undefined;
    state.operationCommandId = undefined;
    state.operationWriteCounted = undefined;
    state.pendingDisambiguation = undefined;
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
    preferences: OwnerBotPreferences
  ): Promise<void> {
    const openList = state.lastList;
    if (
      openList &&
      (openList.kind === "COMMANDS" || openList.resume) &&
      intent.type !== "SELECT" &&
      !this.isOtherRequest(context, intent, raw)
    ) {
      const choice = resolveListChoice(raw, openList.items, (item) => item.label);
      if (choice.status === "ok") intent = { type: "SELECT", index: choice.index };
      else if (choice.status === "ambiguous") {
        await this.replyInvalidChoice(phone, raw, openList.items);
        return;
      }
    }

    if (intent.type === "SELECT" && state.lastList?.kind === "COMMANDS") {
      if (state.lastList.purpose === "COMMAND_DISAMBIGUATION") {
        await this.selectDisambiguatedCommand(context, state, intent.index, phone, preferences);
      } else {
        await this.showCategory(context, state, intent.index, phone);
      }
      return;
    }

    // "desfazer" (janela de 2 minutos).
    if (/\b(desfazer|desfaz|voltar atras|voltar atrás)\b/.test(normalizeText(raw))) {
      await this.handleUndo(context, state, phone);
      return;
    }

    const entities = this.buildEntities(raw, context, state);

    // Lista numerada com continuação (`resume`): a escolha reentra no
    // comando que gerou a lista (alvo de cancelamento, ambiguidade etc.).
    if (intent.type === "SELECT" && state.lastList?.resume) {
      await this.resumeList(context, state, intent.index, entities, phone, preferences);
      return;
    }

    // Só o que existe no segmento é executável: campanha, nota média, fila e
    // comissão não respondem nem por texto em segmento sem esse recurso.
    const segmentCommands = ownerBotCommandsForSegment(
      OWNER_BOT_COMMANDS,
      context.segment,
      this.runtimeCapabilities()
    );
    // Frase que só pergunta por um dia ("e 24?", "como tá sexta?") vem antes do
    // casamento por palavras-chave, que confundiria "agendamento", "clientes"…
    if (isDayQuestion(raw)) {
      // "e 24?" depois de outra consulta continua no mesmo assunto.
      const previous = isContinuationQuestion(raw)
        ? this.recallMemory(state, entities, context.barbershopId)
        : null;
      const command = segmentCommands.find(
        (item) => item.id === (previous?.commandId ?? "agenda.today")
      );
      if (command && command.risk === "READ") {
        await this.runCommand(command, context, state, previous?.entities ?? entities, phone, preferences);
        return;
      }
    }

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
      await this.askDisambiguation(match.alternatives, state, phone, entities);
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

    const unknown = OWNER_BOT_MESSAGES.unknown();
    await this.reply(
      phone,
      context.staffOnly ? unknown.replace("\n• *faturamento do mês*", "") : unknown
    );
  }

  private isOtherRequest(
    context: OwnerBotLinkContext,
    intent: OwnerBotIntent,
    text: string
  ): boolean {
    if (["GREETING", "HELP", "SWITCH_SHOP", "CONFIRM", "DENY"].includes(intent.type)) return true;
    const commands = ownerBotCommandsForSegment(
      OWNER_BOT_COMMANDS,
      context.segment,
      this.runtimeCapabilities()
    );
    return Boolean(matchOwnerBotCommand(text, commands, context.segment).best);
  }

  private async replyInvalidChoice(
    phone: string,
    text: string,
    items: Array<{ label: string }>
  ): Promise<void> {
    const labels = items.map((item) => item.label);
    const choice = resolveListChoice(text, labels, (label) => label);
    await this.reply(
      phone,
      choice.status === "ambiguous"
        ? OWNER_BOT_MESSAGES.ambiguousSelection(labels, choice.indexes)
        : OWNER_BOT_MESSAGES.invalidSelection(labels)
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
        : (persistedEntities ??
          (list.raw
            ? // Continuação de ação ambígua: as entidades vêm da FRASE ORIGINAL
              // (o número da resposta não carrega valor nem objeto nenhum).
              this.buildEntities(list.raw, context, state)
            : entities));
    await this.runCommand(command, context, state, resumedEntities, phone, preferences);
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

    const catalog = buildOwnerBotSegmentCatalog(
      OWNER_BOT_COMMANDS,
      context.segment,
      this.runtimeCapabilities()
    );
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
      purpose: "COMMAND_DISAMBIGUATION",
      items: unique.map((item) => ({
        id: item.command.id,
        label: `${item.command.description} ("${item.command.examples[0]}")`,
      })),
    };
    state.pendingDisambiguation = {
      commandId: unique[0].command.id,
      entities: { ...entities } as Record<string, unknown>,
    };
    await this.saveState(phone, state);
    await this.reply(
      phone,
      `Você quis dizer:\n${unique
        .map((item, index) => `${index + 1}. ${item.command.description}`)
        .join("\n")}\n\nResponda com o número.`
    );
  }

  /** Executa o comando escolhido na desambiguação, preservando o pedido original. */
  private async selectDisambiguatedCommand(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    index: number,
    phone: string,
    preferences: OwnerBotPreferences
  ): Promise<void> {
    const item = state.lastList?.items[index - 1];
    const command = item ? getOwnerBotCommand(item.id) : undefined;
    if (!item || !command) {
      await this.reply(phone, OWNER_BOT_MESSAGES.invalidSelection());
      return;
    }

    const entities = (state.pendingDisambiguation?.entities ?? { raw: "" }) as OwnerBotEntities;
    state.lastList = undefined;
    state.pendingDisambiguation = undefined;
    await this.saveState(phone, state);
    await this.runCommand(command, context, state, entities, phone, preferences);
  }

  /** Executa um comando do registry com a classe de risco respeitada. */
  private async runCommand(
    command: OwnerBotCommand,
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    entities: OwnerBotEntities,
    phone: string,
    preferences: OwnerBotPreferences,
    confirmed = false
  ): Promise<void> {
    const operationId = this.ensureOperation(state, command.id);
    const authorization = await this.authorizeCommand(command, context, confirmed, operationId);
    if (!authorization.allowed) {
      await this.log(
        context,
        phone,
        command.id,
        command.risk,
        {
          operationId,
          code: authorization.code,
        },
        "BLOCKED",
        authorization.message
      );
      await this.reply(phone, authorization.message);
      return;
    }

    const isWrite = command.risk !== "READ";
    const isCampaign = ownerBotCommandAccess(command).campaign === true;

    // A confirmação reserva a operação atomicamente. A reserva vem antes do
    // rate limit para que duas confirmações concorrentes não consumam duas
    // cotas de escrita.
    if (isWrite && confirmed && !(await this.claimOperation(operationId))) return;

    // Teto de escritas por minuto. A confirmação também conta, para que uma
    // operação não consuma o teto apenas no pedido inicial.
    if (isWrite && confirmed) {
      if (!(await this.store.allowWriteAction(phone))) {
        await this.releaseOperation(operationId);
        if (isCampaign) {
          await this.releaseCampaign(context.barbershopId, operationId);
        }
        await this.reply(phone, "Muitas ações em pouco tempo. Aguarde um minuto e tente de novo.");
        return;
      }
    }

    // O "sim" vale para o que foi mostrado. Se os dados mudaram desde a
    // pergunta, nada é executado: mostra o resumo novo e pergunta de novo.
    const pending = state.flow;
    if (
      isWrite &&
      confirmed &&
      pending?.kind === "COMMAND" &&
      pending.step === "CONFIRM" &&
      pending.confirmationSummary
    ) {
      let preview: OwnerBotCommandOutcome;
      try {
        preview = await command.run(
          await this.buildCommandContext(context, state, entities, preferences, false, operationId),
          entities
        );
      } catch (error: unknown) {
        await this.releaseOperation(operationId);
        if (isCampaign) await this.releaseCampaign(context.barbershopId, operationId);
        await this.reply(
          phone,
          `Não consegui conferir os dados, então nada foi feito: ${toSafeOwnerBotError(error).message}`
        );
        return;
      }
      const summary = preview.confirmation
        ? this.formatConfirmation(context, preview.confirmation)
        : null;
      if (summary !== pending.confirmationSummary) {
        await this.releaseOperation(operationId);
        if (isCampaign) await this.releaseCampaign(context.barbershopId, operationId);
        if (!preview.confirmation || !summary) {
          await this.clearOperation(state, phone);
          await this.reply(
            phone,
            `Os dados mudaram e nada foi feito. Faça o pedido de novo.\n\n${preview.text ?? ""}`.trim()
          );
          return;
        }
        const strong = command.risk === "SENSITIVE" || preview.confirmation.strong === true;
        pending.confirmationSummary = summary;
        pending.confirmationStrong = preview.confirmation.strong === true;
        await this.saveState(phone, state);
        await this.reply(
          phone,
          `Os dados mudaram desde a pergunta. Nada foi feito ainda.\n\n${summary}` +
            (strong
              ? "\n\n⚠️ Para confirmar, digite CONFIRMAR."
              : "\n\nConfirma? Responda 1-Sim ou 2-Não.")
        );
        return;
      }
    }

    const ctx = await this.buildCommandContext(
      context,
      state,
      entities,
      preferences,
      confirmed,
      operationId
    );

    let outcome: OwnerBotCommandOutcome;
    try {
      outcome = await command.run(ctx, entities);
    } catch (error: unknown) {
      const safe = toSafeOwnerBotError(error);
      if (isWrite && confirmed) {
        if (safe.statusCode && safe.statusCode < 500) {
          await this.completeOperation(operationId);
          await this.clearOperation(state, phone);
        } else {
          await this.releaseOperation(operationId);
        }
        if (isCampaign) {
          await this.releaseCampaign(context.barbershopId, operationId);
        }
      }
      await this.log(
        context,
        phone,
        command.id,
        command.risk,
        { operationId },
        "ERROR",
        safe.message
      );
      await this.reply(phone, `Não consegui concluir: ${safe.message}`);
      return;
    }

    if (isWrite && !confirmed) {
      // Uma escrita só pode começar por uma coleta, por uma confirmação ou
      // por um texto informativo (bloqueio, candidatos esgotados etc. — as
      // saídas de bloqueio do comando). Sem nada a mostrar, o handler não
      // teria como iniciar a operação e responderia no escuro.
      if (!outcome.flow && !outcome.confirmation && !outcome.text) {
        await this.log(
          context,
          phone,
          command.id,
          command.risk,
          { operationId },
          "ERROR",
          "escrita sem confirmação"
        );
        await this.reply(phone, "Não consegui preparar esta ação. Tente de novo.");
        return;
      }

      if (!state.operationWriteCounted) {
        if (!(await this.store.allowWriteAction(phone))) {
          await this.reply(
            phone,
            "Muitas ações em pouco tempo. Aguarde um minuto e tente de novo."
          );
          return;
        }
        state.operationWriteCounted = true;
      }
    }

    // Uma confirmação que volta a pedir dados não executou nada. Libera a
    // reserva para o próximo passo e nunca marca a operação como concluída.
    if (isWrite && confirmed && (outcome.flow || outcome.confirmation)) {
      await this.releaseOperation(operationId);
      if (isCampaign) {
        await this.releaseCampaign(context.barbershopId, operationId);
      }
      if (outcome.flow) {
        const pendingFlow: OwnerBotFlow = {
          ...outcome.flow,
          commandId: outcome.flow.commandId ?? command.id,
        };
        await this.startLegacyFlow(context, state, pendingFlow, outcome.list, phone);
        return;
      }
      await this.clearOperation(state, phone);
      await this.reply(phone, "Ainda preciso de um dado para concluir esta ação.");
      return;
    }

    // Só uma execução terminal encerra a operação. A marca DONE impede que
    // uma segunda confirmação concorra pelo mesmo efeito.
    if (isWrite && confirmed) await this.completeOperation(operationId);

    // Fluxo legado (agendar/cancelar/etc.): encaminha para o fluxo multi-passo.
    if (outcome.flow && outcome.flow.kind !== "COMMAND") {
      const legacyFlow: OwnerBotFlow = {
        ...outcome.flow,
        commandId: outcome.flow.commandId ?? command.id,
      };
      await this.startLegacyFlow(context, state, legacyFlow, outcome.list, phone);
      return;
    }

    if (outcome.flow?.kind === "COMMAND") {
      const flow: OwnerBotFlow = {
        ...outcome.flow,
        kind: "COMMAND",
        step: outcome.flow.step,
        commandId: command.id,
        entities: {
          ...entities,
          ...(outcome.flow.entities ?? {}),
        } as Record<string, unknown>,
        riskClass: command.risk,
        operationId,
      };
      state.flow = flow;
      state.operationId = operationId;
      state.operationCommandId = command.id;
      if (outcome.list) {
        state.lastList = {
          ...outcome.list,
          purpose: outcome.list.selection ? "ENTITY_SELECTION" : outcome.list.purpose,
        };
      } else {
        state.lastList = undefined;
      }
      await this.saveState(phone, state);
      await this.reply(phone, outcome.text);
      return;
    }

    if (outcome.confirmation && !confirmed) {
      // ESCRITA: resumo + "1-Sim 2-Não". SENSÍVEL: "digite CONFIRMAR".
      const summary = this.formatConfirmation(context, outcome.confirmation);
      state.flow = {
        kind: "COMMAND",
        step: "CONFIRM",
        commandId: command.id,
        entities: { ...entities } as Record<string, unknown>,
        riskClass: command.risk,
        operationId,
        confirmationSummary: summary,
        confirmationStrong: outcome.confirmation.strong === true,
      };
      state.operationId = operationId;
      state.operationCommandId = command.id;
      await this.saveState(phone, state);
      const strong = command.risk === "SENSITIVE" || outcome.confirmation.strong === true;
      const suffix = strong
        ? "\n\n⚠️ Esta ação é sensível. Para confirmar, digite CONFIRMAR."
        : "\n\nConfirma? Responda 1-Sim ou 2-Não.";
      await this.reply(phone, `${summary}${suffix}`);
      return;
    }

    await this.finishCommand(command, context, state, entities, outcome, phone);
  }

  /** Cria uma única identidade para a operação e a mantém entre etapas. */
  private ensureOperation(state: OwnerBotConversationState, commandId: string): string {
    const flowOperationId =
      state.flow?.commandId === commandId ? state.flow.operationId : undefined;
    const current =
      state.operationId && state.operationCommandId === commandId
        ? state.operationId
        : flowOperationId;
    if (current) {
      state.operationId = current;
      state.operationCommandId = commandId;
      return current;
    }
    state.operationId = randomUUID();
    state.operationCommandId = commandId;
    state.operationWriteCounted = false;
    return state.operationId;
  }

  /** Revalida segmento, runtime, permissão, plano, publicidade e envio. */
  private async authorizeCommand(
    command: OwnerBotCommand,
    context: OwnerBotLinkContext,
    confirmed: boolean,
    operationId: string
  ): Promise<{ allowed: true } | { allowed: false; code: string; message: string }> {
    const capabilities = this.runtimeCapabilities();
    if (!ownerBotCommandRuntimeAvailable(command, capabilities)) {
      return {
        allowed: false,
        code: "RUNTIME_FEATURE_UNAVAILABLE",
        message: "Este recurso está desativado no momento.",
      };
    }

    const available = ownerBotCommandsForSegment(OWNER_BOT_COMMANDS, context.segment, capabilities);
    if (!available.some((entry) => entry.id === command.id)) {
      return {
        allowed: false,
        code: "SEGMENT_FEATURE_UNAVAILABLE",
        message: "Este recurso não está disponível para o segmento.",
      };
    }

    const access = ownerBotCommandAccess(command);
    const outsideStaffScope =
      context.staffOnly && command.category !== "AGENDA" && !command.id.startsWith("help.");
    if (outsideStaffScope || !ownerBotActorHasPermission(context.role, context.permissions, access.permissions)) {
      return {
        allowed: false,
        code: "PERMISSION_DENIED",
        message: "Você não tem permissão para executar esta ação.",
      };
    }

    const decision = await this.evaluateOwnerAccess(
      context.staffOnly ? { ...context, role: "OWNER" } : context,
      ownerBotCommandPlanRequirements(command)
    );
    if (!decision.allowed) {
      return { allowed: false, code: decision.code, message: decision.safeMessage };
    }

    // Capacidade do plano por categoria — decisores legados (`access`):
    // dashboard para FINANCEIRO, produtos/estoque para ESTOQUE. Aplicado no
    // início da execução e de novo na confirmação (roda em toda chamada).
    if (this.access) {
      const capability =
        command.category === "FINANCEIRO"
          ? await this.access.dashboard?.(context.barbershopId)
          : command.category === "ESTOQUE"
            ? await this.access.products?.(context.barbershopId, "OWNER")
            : undefined;
      if (capability && !capability.allowed) {
        return {
          allowed: false,
          code: capability.code,
          message: ownerBotAccessMessage(capability),
        };
      }
    }

    if (access.advertising && isAdvertisingRestricted(context.segment)) {
      return {
        allowed: false,
        code: "ADVERTISING_RESTRICTED",
        message: "Este recurso não está disponível para o segmento.",
      };
    }

    if (access.send) {
      const instanceName = await this.actions.shopInstanceName(context.barbershopId);
      if (!instanceName) {
        return {
          allowed: false,
          code: "WHATSAPP_NOT_CONNECTED",
          message: "O WhatsApp deste estabelecimento não está conectado.",
        };
      }
    }

    if (
      access.campaign &&
      confirmed &&
      !(await this.store.allowCampaign(context.barbershopId, operationId))
    ) {
      return {
        allowed: false,
        code: "CAMPAIGN_LIMIT_REACHED",
        message: "Uma campanha já foi agendada para envio hoje. Tente novamente amanhã.",
      };
    }

    return { allowed: true };
  }

  /** Resumo canônico de escrita: Registro, Valor, Destinatário e Unidade. */
  private formatConfirmation(
    context: OwnerBotLinkContext,
    confirmation: {
      summary: string;
      registro?: string;
      valor?: string;
      destinatario?: string;
    }
  ): string {
    return sanitizeOwnerBotText(
      [
        `Registro: ${confirmation.registro ?? confirmation.summary}`,
        `Valor: ${confirmation.valor ?? "—"}`,
        `Destinatário: ${confirmation.destinatario ?? "—"}`,
        `Unidade: ${context.barbershopName}`,
      ].join("\n")
    );
  }

  private runtimeCapabilities(): { postsEnabled: boolean } {
    return { postsEnabled: isPostsEnabled() };
  }

  private async claimOperation(operationId: string): Promise<boolean> {
    if (this.store.claimOperation) return this.store.claimOperation(operationId);
    if (this.store.consumeOperation) return this.store.consumeOperation(operationId);
    return true;
  }

  private async completeOperation(operationId: string): Promise<void> {
    await this.store.completeOperation?.(operationId);
  }

  private async releaseOperation(operationId: string): Promise<void> {
    await this.store.releaseOperation?.(operationId);
  }

  private async releaseCampaign(barbershopId: string, operationId: string): Promise<void> {
    await this.store.releaseCampaign(barbershopId, operationId);
  }

  /** Limpa a operação e o fluxo associated after cancel, deny or completion. */
  private async clearOperation(state: OwnerBotConversationState, phone: string): Promise<void> {
    state.flow = undefined;
    state.lastList = undefined;
    state.operationId = undefined;
    state.operationCommandId = undefined;
    state.operationWriteCounted = undefined;
    state.pendingDisambiguation = undefined;
    await this.saveState(phone, state);
  }

  private async finishCommand(
    command: OwnerBotCommand,
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    entities: OwnerBotEntities,
    outcome: OwnerBotCommandOutcome,
    phone: string
  ): Promise<void> {
    const operationId = state.operationId;
    state.flow = undefined;
    state.lastList = outcome.list
      ? {
          ...outcome.list,
          purpose: outcome.list.selection ? "ENTITY_SELECTION" : outcome.list.purpose,
        }
      : undefined;
    state.operationId = undefined;
    state.operationCommandId = undefined;
    state.operationWriteCounted = undefined;
    state.pendingDisambiguation = undefined;
    state.memory = {
      commandId: command.id,
      entities: { ...entities } as Record<string, unknown>,
      at: this.now().getTime(),
      barbershopId: context.barbershopId,
    };

    const canUndo = command.risk === "WRITE" && Boolean(UNDOABLE_COMMANDS[command.id]);
    const logId = await this.logCommand(
      context,
      phone,
      command,
      entities,
      outcome,
      canUndo,
      operationId
    );
    if (canUndo) {
      state.undo = {
        logId,
        commandId: command.id,
        affectedIds: outcome.affectedIds ?? [],
        at: this.now().getTime(),
      };
    }
    await this.saveState(phone, state);

    const parts = [outcome.text];
    const next = outcome.suggestions?.[0];
    // Não repete o que o próprio texto já manda enviar.
    if (next && !outcome.text.includes(`"${next}"`)) {
      parts.push(`\n\nVocê também pode enviar "${next}".`);
    }
    await this.reply(phone, parts.join(""));
  }

  /** Encaminha o fluxo legado devolvido por appointment.* e waitlist.*. */
  private async startLegacyFlow(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    flow: OwnerBotFlow,
    list: OwnerBotConversationState["lastList"] | { kind: never; items: never[] } | undefined,
    phone: string
  ): Promise<void> {
    switch (flow.kind) {
      case "SCHEDULE":
        await this.startServiceStep(context, state, "SCHEDULE", phone);
        return;
      case "WALK_IN":
        await this.startServiceStep(context, state, "WALK_IN", phone);
        return;
      case "CANCEL":
      case "RESCHEDULE":
      case "CHECK_IN":
      case "COMPLETE":
      case "NO_SHOW":
        await this.startAppointmentAction(context, state, flow.kind, phone);
        return;
      case "UNLINK":
        await this.startUnlinkFlow(context, state, phone);
        return;
      default: {
        // Fluxos já com lista própria (waitlist, lembrete, mensagem ao cliente).
        const operationId = state.operationId ?? flow.operationId ?? randomUUID();
        flow.operationId = operationId;
        state.flow = flow;
        state.operationId = operationId;
        state.operationCommandId = flow.commandId ?? flow.kind;
        state.operationWriteCounted = true;
        state.lastList = list as OwnerBotConversationState["lastList"];
        await this.saveState(phone, state);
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
          await this.reply(phone, 'Para que dia? Responda "hoje", "amanha" ou dd/mm.');
          return;
        }
        if (flow.step === "WAITLIST_CONFIRM") {
          const label = state.lastList?.items[0]?.label ?? "este item";
          await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(label));
          return;
        }
        if (flow.step === "REMINDER_CONFIRM") {
          await this.reply(phone, OWNER_BOT_MESSAGES.appointmentsHeader("enviar o lembrete"));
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
    phone: string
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
    const operationId = state.operationId ?? randomUUID();
    const commandId = state.operationCommandId ?? kind;
    state.flow = { kind, step: "SERVICE", operationId, commandId };
    state.operationId = operationId;
    state.operationCommandId = commandId;
    state.operationWriteCounted = true;
    const categories = serviceCategories(services);
    state.lastList = {
      kind: "SERVICES",
      items: categories.length
        ? categories.map((name) => ({ id: `${CATEGORY_ID}${name}`, label: name }))
        : services.map((service) => ({ id: service.id, label: service.name })),
    };
    await this.saveState(phone, state);
    const labels = getOwnerBotLabels(context.segment);
    await this.reply(
      phone,
      categories.length
        ? `Qual tipo de ${labels.service}? Responda com o número ou o nome:\n${numbered(categories)}`
        : `${OWNER_BOT_MESSAGES.servicesHeader(labels.service)}\n${serviceLines(services)}`
    );
  }

  private async startAppointmentAction(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    kind: AppointmentAction,
    phone: string
  ): Promise<void> {
    if (!ownerBotSupports(context.segment, kind)) {
      await this.reply(phone, "Essa ação não está disponível para este tipo de estabelecimento.");
      return;
    }

    const today = todayInTimezone(this.now(), context.timezone);
    const appointments = await this.actions.listAppointments(context.barbershopId, today);
    let candidates: Array<{
      id: string;
      time: string;
      date: Date | string;
      status: string;
      customerName: string;
      serviceName?: string | null;
      servicePrice?: unknown;
    }> = appointments.filter((item) => this.isSelectable(item.status, kind));

    // Encerrar também vale para quem entrou na fila sem horário marcado.
    if (kind === "COMPLETE") {
      const open = await this.actions.openDay(context.barbershopId, today, context.timezone);
      const walkIns = open.queue
        .filter((item) => !item.appointmentId)
        .sort((a, b) => Number(b.status === "IN_CHAIR") - Number(a.status === "IN_CHAIR"))
        .map((item) => ({
          id: `queue:${item.id}`,
          time: item.status === "IN_CHAIR" ? "Atendendo" : "Na fila",
          date: today,
          status: item.status,
          customerName: item.customerName,
          serviceName: item.serviceName,
          servicePrice: item.price,
        }));
      candidates = [
        ...walkIns,
        ...candidates.filter((item) => !open.billedAppointmentIds.includes(item.id)),
      ];
    }

    if (!candidates.length) {
      await this.reply(
        phone,
        kind === "COMPLETE"
          ? "Não há ninguém na fila nem atendimento para encerrar hoje. ✅"
          : "Não há horários elegíveis hoje para essa ação."
      );
      return;
    }

    const operationId = state.operationId ?? randomUUID();
    const commandId = state.operationCommandId ?? kind;
    state.flow = {
      kind,
      step: "APPOINTMENT",
      operationId,
      commandId,
      snapshots: Object.fromEntries(
        candidates
          .filter((item) => !item.id.startsWith("queue:"))
          .map((item) => [item.id, appointmentSnapshot(item)])
      ),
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
    state.operationId = operationId;
    state.operationCommandId = commandId;
    state.operationWriteCounted = true;
    state.lastList = {
      kind: "APPOINTMENTS",
      items: candidates.map((item) => ({
        id: item.id,
        label: `${item.time} — ${item.customerName} (${item.serviceName ?? "serviço"})`,
      })),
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
        .join("\n")}${kind === "COMPLETE" ? '\n\nPara fechar o dia de uma vez, envie "encerrar todas".' : ""}`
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

  private async startUnlinkFlow(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    phone: string
  ): Promise<void> {
    const operationId = state.operationId ?? randomUUID();
    const commandId = state.operationCommandId ?? "account.unlink";
    state.flow = { kind: "UNLINK", step: "CONFIRM", operationId, commandId };
    state.operationId = operationId;
    state.operationCommandId = commandId;
    state.operationWriteCounted = true;
    state.lastList = undefined;
    await this.saveState(phone, state);
    await this.reply(
      phone,
      `Desvincular o número do ${context.barbershopName}?\n\nConfirma? Responda 1-Sim ou 2-Nao.`
    );
  }

  /** Continua um fluxo em andamento. true = a mensagem foi consumida pelo fluxo. */
  private async continueFlow(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    intent: OwnerBotIntent,
    text: string,
    phone: string,
    preferences: OwnerBotPreferences
  ): Promise<boolean> {
    const flow = state.flow;
    if (!flow) return false;

    if (intent.type === "DENY" || intent.type === "CANCEL") {
      await this.clearOperation(state, phone);
      await this.reply(phone, OWNER_BOT_MESSAGES.cancelledFlow());
      return true;
    }

    // Abort universal dentro do fluxo: "parar", "esquece", "sair" etc. não
    // podem virar dado de etapa (ex.: nome do cliente).
    if (/\b(cancelar|cancela|parar|esquece|sair|desfazer|desisto)\b/.test(normalizeText(text))) {
      await this.clearOperation(state, phone);
      await this.reply(phone, OWNER_BOT_MESSAGES.cancelledFlow());
      return true;
    }

    // Toda confirmação pendente ganha um operationId consumível uma vez:
    // duas mensagens de confirmação concorrentes não executam duas vezes.
    if (flow.step === "CONFIRM" && !flow.operationId) {
      flow.operationId = randomUUID();
      await this.saveState(phone, state);
    }

    // ─── Fluxo de comando do registry ────────────────────────────────────────
    if (flow.kind === "COMMAND") {
      const command = getOwnerBotCommand(flow.commandId ?? "");
      if (!command) {
        await this.clearOperation(state, phone);
        await this.reply(phone, OWNER_BOT_MESSAGES.unknown());
        return true;
      }

      if (flow.step === "CONFIRM") {
        const requiresStrong = flow.riskClass === "SENSITIVE" || flow.confirmationStrong === true;
        const confirmed = requiresStrong
          ? /^confirmar$/i.test(text.trim())
          : intent.type === "CONFIRM" || (intent.type === "SELECT" && intent.index === 1);
        const denied = !confirmed && intent.type === "SELECT" && intent.index === 2;

        if (confirmed) {
          await this.runCommand(
            command,
            context,
            state,
            (flow.entities ?? { raw: "" }) as OwnerBotEntities,
            phone,
            preferences,
            true
          );
          return true;
        }

        if (denied) {
          await this.clearOperation(state, phone);
          await this.reply(phone, OWNER_BOT_MESSAGES.cancelledFlow());
          return true;
        }

        if (requiresStrong) {
          await this.reply(
            phone,
            "Para executar, digite CONFIRMAR (em maiúsculas). Ou responda 2 para cancelar."
          );
          return true;
        }

        await this.reply(
          phone,
          OWNER_BOT_MESSAGES.askConfirmation(flow.confirmationSummary ?? "Confirma esta ação?")
        );
        return true;
      }

      if (flow.step === "SELECT") {
        const list = state.lastList;
        const selection = list?.selection;
        if (!list || !selection) {
          await this.clearOperation(state, phone);
          await this.reply(phone, "Essa lista expirou. Envie o pedido novamente.");
          return true;
        }

        const parsed = resolveListChoice(text, list.items, (item) => item.label);
        if (parsed.status !== "ok") {
          await this.replyInvalidChoice(phone, text, list.items);
          return true;
        }

        const currentEntities = (flow.entities ?? { raw: "" }) as OwnerBotEntities;
        const selectedEntities: OwnerBotEntities = {
          ...currentEntities,
          [selection.field]: parsed.item.value ?? parsed.item.label,
          ...(selection.idField ? { [selection.idField]: parsed.item.id } : {}),
        };
        flow.entities = selectedEntities as Record<string, unknown>;
        state.lastList = undefined;
        await this.saveState(phone, state);
        await this.runCommand(command, context, state, selectedEntities, phone, preferences);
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
        const fieldEntities: Record<string, unknown> = { ...(flow.entities ?? {}) };
        if (field.input === "AMOUNT") {
          const amount = extractOwnerBotAmount(answer);
          if (!amount || amount <= 0) {
            await this.reply(phone, "Qual o valor? (ex.: 80 ou R$ 1.200,50)");
            return true;
          }
          fieldEntities[field.key] = amount;
          fieldEntities.amount = amount;
        } else if (field.input === "DATE") {
          const date = parseOwnerBotDate(answer, todayInTimezone(this.now(), context.timezone));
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
          const items = state.lastList?.items ?? [];
          const choice = resolveListChoice(answer, items, (item) => item.label);
          if (choice.status !== "ok") {
            await this.replyInvalidChoice(phone, answer, items);
            return true;
          }
          fieldEntities[field.key] = choice.item.id;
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

        if (command) {
          await this.runCommand(
            command,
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

      const pendingField =
        flow.pendingField ??
        (
          {
            AMOUNT: "amount",
            TEXT: "subject",
            DATE: "date",
            TIME: "time",
          } as const
        )[flow.step as "AMOUNT" | "TEXT" | "DATE" | "TIME"];
      if (pendingField) {
        const parsed = parseOwnerBotContinuationValue(pendingField, text, {
          today: todayInTimezone(this.now(), context.timezone),
        });
        if (!parsed.ok) {
          await this.reply(phone, flow.prompt ?? parsed.message);
          return true;
        }

        const currentEntities = (flow.entities ?? { raw: "" }) as OwnerBotEntities;
        const nextEntities: OwnerBotEntities = {
          ...currentEntities,
          [pendingField]: parsed.value,
          collectedFields: Array.from(
            new Set([...(currentEntities.collectedFields ?? []), pendingField])
          ),
        };
        flow.entities = nextEntities as Record<string, unknown>;
        flow.pendingField = undefined;
        flow.prompt = undefined;
        await this.saveState(phone, state);
        await this.runCommand(command, context, state, nextEntities, phone, preferences);
        return true;
      }

      await this.clearOperation(state, phone);
      await this.reply(phone, "Não consegui continuar esta ação. Envie o pedido novamente.");
      return true;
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
      flow.entities = {
        ...(flow.entities ?? {}),
        paymentMethod,
      };
      flow.step = "CONFIRM";
      flow.summary = `Encerrar atendimento${flow.summary ? ` ${flow.summary}` : ""}`;
      await this.saveState(phone, state);
      await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(flow.summary));
      return true;
    }

    // Passo CONFIRM dos fluxos legados (agendar, cancelar, unlink, lembrete...).
    if (flow.step === "CONFIRM") {
      if (intent.type === "CONFIRM" || (intent.type === "SELECT" && intent.index === 1)) {
        await this.executeConfirmedAction(context, state, phone);
        return true;
      }
      if (intent.type === "SELECT" && intent.index === 2) {
        await this.clearOperation(state, phone);
        await this.reply(phone, OWNER_BOT_MESSAGES.cancelledFlow());
        return true;
      }
      await this.reply(
        phone,
        OWNER_BOT_MESSAGES.askConfirmation(flow.summary ?? "Confirma esta ação?")
      );
      return true;
    }

    if (flow.step === "APPOINTMENT") {
      const items = state.lastList?.items ?? [];
      const choice = resolveListChoice(text, items, (entry) => entry.label);
      if (choice.status !== "ok") {
        // Outro pedido ("agenda", "ajuda") segue para o roteamento normal.
        if (choice.status === "none" && this.isOtherRequest(context, intent, text)) return false;
        await this.replyInvalidChoice(phone, text, items);
        return true;
      }
      const item = choice.item;
      flow.appointmentId = item.id;
      if (flow.kind === "RESCHEDULE") {
        flow.step = "DATE";
        await this.saveState(phone, state);
        await this.reply(phone, OWNER_BOT_MESSAGES.askDate());
        return true;
      }
      if (flow.kind === "COMPLETE" && this.appointmentHasCharge(flow, item.id)) {
        // Há cobrança: pergunta só o valor e a forma de pagamento.
        flow.summary = item.label;
        flow.step = "AMOUNT";
        await this.saveState(phone, state);
        await this.reply(phone, "Qual o valor do atendimento? (ex.: 350 ou R$ 1.200,50)");
        return true;
      }
      flow.step = "CONFIRM";
      flow.summary = item.label;
      await this.saveState(phone, state);
      await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(item.label));
      return true;
    }

    if (flow.step === "SERVICE") {
      if (
        normalizeText(text) === "voltar" &&
        (flow.kind === "SCHEDULE" || flow.kind === "WALK_IN")
      ) {
        await this.startServiceStep(context, state, flow.kind, phone);
        return true;
      }
      const items = state.lastList?.items ?? [];
      let choice = resolveListChoice(text, items, (entry) => entry.label);
      const services = await this.actions.listServices(context.barbershopId);
      // Quem já sabe o que quer pode digitar o serviço sem escolher o tipo.
      if (
        choice.status === "none" &&
        items[0]?.id.startsWith(CATEGORY_ID) &&
        !/^\d/.test(text.trim())
      ) {
        const all = services.map((service) => ({ id: service.id, label: service.name }));
        choice = resolveListChoice(text, all, (entry) => entry.label);
      }
      if (choice.status !== "ok") {
        // Outro pedido ("agenda", "ajuda") segue para o roteamento normal.
        if (choice.status === "none" && this.isOtherRequest(context, intent, text)) return false;
        await this.replyInvalidChoice(phone, text, items);
        return true;
      }
      const item = choice.item;
      if (item.id.startsWith(CATEGORY_ID)) {
        const options = servicesOfCategory(services, item.label);
        state.lastList = {
          kind: "SERVICES",
          items: options.map((service) => ({ id: service.id, label: service.name })),
        };
        await this.saveState(phone, state);
        await this.reply(
          phone,
          `${item.label}: responda com o número ou o nome.\n${serviceLines(options)}\n\nEnvie *voltar* para ver os tipos.`
        );
        return true;
      }
      flow.serviceId = item.id;
      flow.serviceName = item.label;
      flow.servicePrice = services.find((service) => service.id === item.id)?.price;
      flow.addons = undefined;
      flow.addonOptions = undefined;
      if (flow.kind === "SCHEDULE" || flow.kind === "WALK_IN") {
        const options = await this.serviceAddons(context.barbershopId, item.id);
        if (options.length) {
          flow.addonOptions = options;
          flow.step = "ADDONS";
          state.lastList = undefined;
          await this.saveState(phone, state);
          await this.reply(phone, this.addonsQuestion(options));
          return true;
        }
      }
      await this.askAfterService(state, flow, phone);
      return true;
    }

    if (flow.step === "ADDONS") {
      const answer = normalizeText(text).trim();
      if (answer === "voltar") {
        await this.startServiceStep(context, state, flow.kind === "WALK_IN" ? "WALK_IN" : "SCHEDULE", phone);
        return true;
      }
      const options = flow.addonOptions ?? [];
      const skip = /^(pular|nao|n|nenhum|sem|sem adicional)$/.test(answer);
      const numbers = /^[\d\s,e+]+$/.test(answer) ? (answer.match(/\d+/g) ?? []).map(Number) : [];
      const valid = numbers.length > 0 && numbers.every((n) => n >= 1 && n <= options.length);
      if (!skip && !valid) {
        if (this.isOtherRequest(context, intent, text)) return false;
        await this.reply(phone, `Não entendi. ${this.addonsQuestion(options)}`);
        return true;
      }
      flow.addons = skip ? [] : options.filter((_, index) => numbers.includes(index + 1));
      await this.askAfterService(state, flow, phone);
      return true;
    }

    // "hoje às 14:30" responde dia e hora de uma vez.
    if ((flow.step === "DATE" || flow.step === "TIME") && isAmbiguousWhen(text)) {
      await this.reply(
        phone,
        "Fiquei na dúvida 🤔\nMande só um dia e um horário (ex.: *sexta às 14:00*), ou envie *parar* para sair."
      );
      return true;
    }

    let timeFromDate: string | undefined;
    if (flow.step === "DATE") {
      const spoken = splitOwnerBotTime(text);
      const date = parseOwnerBotFutureDate(spoken.rest, todayInTimezone(this.now(), context.timezone));
      if (!date) {
        await this.reply(phone, OWNER_BOT_MESSAGES.invalidDate());
        return true;
      }
      flow.date = date;
      flow.step = "TIME";
      await this.saveState(phone, state);
      timeFromDate = spoken.time ?? undefined;
      if (!timeFromDate) {
        await this.offerTimes(context, state, flow, phone);
        return true;
      }
    }

    if (flow.step === "TIME") {
      // Nesta etapa, "17" sozinho também vale como 17:00.
      const answer = timeFromDate ?? text.trim();
      const spoken = splitOwnerBotTime(answer);
      // O dono pode trocar o dia aqui ("sexta às 10", "melhor amanhã").
      const newDate = timeFromDate
        ? null
        : parseOwnerBotFutureDate(
            /\bdia \d|\d de [a-z]|^(hoje|amanha|depois de amanha)\b|\d\/\d|feira|sabado|domingo/.test(spoken.rest) || spoken.time
              ? spoken.rest
              : "",
            todayInTimezone(this.now(), context.timezone)
          );
      if (newDate) {
        flow.date = newDate;
        await this.saveState(phone, state);
        if (!spoken.time) {
          await this.offerTimes(context, state, flow, phone);
          return true;
        }
      }
      const time =
        spoken.time ?? parseOwnerBotTime(/^\d{1,2}$/.test(answer) ? `${answer}h` : answer);
      if (!time) {
        await this.reply(phone, OWNER_BOT_MESSAGES.invalidTime());
        return true;
      }
      if (this.isPast(flow.date, time, context.timezone)) {
        await this.reply(phone, OWNER_BOT_MESSAGES.pastTime(time));
        return true;
      }
      if (flow.kind === "SCHEDULE" || flow.kind === "RESCHEDULE") {
        const problem = await this.slotProblem(context, flow, time);
        if (problem) {
          if (/fechado neste dia/i.test(problem)) {
            flow.step = "DATE";
            await this.saveState(phone, state);
            await this.reply(phone, OWNER_BOT_MESSAGES.closedDay());
          } else {
            await this.reply(phone, OWNER_BOT_MESSAGES.slotRejected(problem));
          }
          return true;
        }
      }
      flow.time = time;
      // Nova tentativa após conflito: os dados do cliente já foram informados.
      const hasClient = flow.kind === "SCHEDULE" && Boolean(flow.clientPhone);
      flow.step = flow.kind === "RESCHEDULE" || hasClient ? "CONFIRM" : "CLIENT_NAME";
      if (hasClient) flow.summary = this.scheduleSummary(context, flow);
      await this.saveState(phone, state);
      if (hasClient) {
        await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(flow.summary ?? ""));
        return true;
      }
      if (flow.kind === "RESCHEDULE") {
        const summary = `${(flow.summary ?? "horário").split(" → ")[0]} → ${formatDateLabel(flow.date ?? "")} às ${flow.time ?? ""}`;
        flow.summary = summary;
        await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(summary));
        return true;
      }
      await this.reply(phone, OWNER_BOT_MESSAGES.askClientName());
      return true;
    }

    if (flow.step === "CLIENT_NAME") {
      const name = text.trim();
      if (!isClientName(name, intent)) {
        await this.reply(phone, OWNER_BOT_MESSAGES.invalidClientName());
        return true;
      }
      flow.clientName = name;
      flow.step = "CLIENT_PHONE";
      await this.saveState(phone, state);
      await this.reply(phone, OWNER_BOT_MESSAGES.askClientPhone());
      return true;
    }

    if (flow.step === "CLIENT_PHONE") {
      const digits = text.replace(/\D/g, "").length;
      const clientPhone = digits <= 13 ? extractOwnerBotPhone(text) : undefined;
      if (!clientPhone) {
        await this.reply(phone, OWNER_BOT_MESSAGES.invalidPhone());
        return true;
      }
      flow.clientPhone = clientPhone;
      flow.step = "CONFIRM";
      flow.summary = this.scheduleSummary(context, flow);
      await this.saveState(phone, state);
      await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(flow.summary));
      return true;
    }

    // ─── Fluxos com lista própria (waitlist / lembrete / mensagem) ──────────

    if (flow.kind === "WAITLIST_REMOVE" && flow.step === "WAITLIST_CONFIRM") {
      const items = state.lastList?.items ?? [];
      const choice =
        intent.type === "CONFIRM"
          ? undefined
          : resolveListChoice(text, items, (entry) => entry.label);
      if (intent.type === "SELECT" || (choice && choice.status !== "none")) {
        if (choice?.status !== "ok") {
          await this.replyInvalidChoice(phone, text, items);
          return true;
        }
        const item = choice.item;
        flow.appointmentId = item.id;
        flow.summary = item.label;
        await this.saveState(phone, state);
        await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(item.label));
        return true;
      }
      if (intent.type === "CONFIRM") {
        await this.executeConfirmedAction(context, state, phone);
        return true;
      }
      await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(flow.summary ?? "Confirma?"));
      return true;
    }

    if (flow.kind === "WAITLIST_OFFER") {
      if (flow.step === "WAITLIST_DATE") {
        const date = parseOwnerBotFutureDate(text, todayInTimezone(this.now(), context.timezone));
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
        flow.summary = `Oferecer vaga ${formatDateLabel(flow.date ?? "")} às ${time}`;
        await this.saveState(phone, state);
        await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(flow.summary));
        return true;
      }
      if (flow.step === "WAITLIST_CONFIRM") {
        if (intent.type === "CONFIRM" || (intent.type === "SELECT" && intent.index === 1)) {
          await this.executeConfirmedAction(context, state, phone);
          return true;
        }
        await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(flow.summary ?? "Confirma?"));
        return true;
      }
    }

    if (flow.kind === "REMINDER" && flow.step === "REMINDER_CONFIRM") {
      const items = state.lastList?.items ?? [];
      const choice =
        intent.type === "CONFIRM"
          ? undefined
          : resolveListChoice(text, items, (entry) => entry.label);
      if (intent.type === "SELECT" || (choice && choice.status !== "none")) {
        if (choice?.status !== "ok") {
          await this.replyInvalidChoice(phone, text, items);
          return true;
        }
        const item = choice.item;
        flow.appointmentId = item.id;
        flow.summary = item.label;
        await this.saveState(phone, state);
        await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(item.label));
        return true;
      }
      if (intent.type === "CONFIRM") {
        await this.executeConfirmedAction(context, state, phone);
        return true;
      }
      await this.reply(phone, OWNER_BOT_MESSAGES.askConfirmation(flow.summary ?? "Confirma?"));
      return true;
    }

    if (flow.kind === "CLIENT_MESSAGE" && flow.step === "CLIENT_MESSAGE_TEXT") {
      flow.summary = text.trim();
      if (!flow.summary) {
        await this.reply(phone, "Qual mensagem devo enviar?");
        return true;
      }
      flow.step = "CONFIRM";
      await this.saveState(phone, state);
      await this.reply(
        phone,
        OWNER_BOT_MESSAGES.askConfirmation(
          `Mensagem para ${flow.clientName ?? "cliente"}: "${flow.summary.slice(0, 120)}"`
        )
      );
      return true;
    }

    return false;
  }

  /** Motivo pelo qual o horário não pode ser marcado, se houver. */
  private async slotProblem(
    context: OwnerBotLinkContext,
    flow: OwnerBotFlow,
    time: string
  ): Promise<string | null> {
    try {
      let serviceId = flow.serviceId;
      let current: { appointmentId: string; staffId?: string | null } | undefined;
      if (flow.kind === "RESCHEDULE") {
        const today = todayInTimezone(this.now(), context.timezone);
        const appointment = (await this.actions.listAppointments(context.barbershopId, today)).find(
          (item) => item.id === flow.appointmentId
        );
        if (!appointment?.serviceId) return null;
        serviceId = appointment.serviceId;
        current = { appointmentId: appointment.id, staffId: appointment.staffId };
      }
      await this.actions.checkSlot(
        context.barbershopId,
        serviceId ?? "",
        flow.date ?? "",
        time,
        current,
        ...(flow.addons?.length ? [flow.addons.map((addon) => addon.addonId)] : [])
      );
      return null;
    } catch (error) {
      if (error instanceof AppError) return error.message;
      // Falha na consulta não trava a conversa: a criação valida de novo.
      logger.warn({ err: ownerBotSafeLogError(error) }, "Não foi possível conferir o horário");
      return null;
    }
  }

  /** Depois do dia: mostra os horários livres, ou pede outro dia se não houver. */
  private async offerTimes(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    flow: OwnerBotFlow,
    phone: string
  ): Promise<void> {
    const date = flow.date ?? "";
    const askAnotherDay = async (message: string) => {
      flow.step = "DATE";
      await this.saveState(phone, state);
      await this.reply(phone, message);
    };
    if (date < todayInTimezone(this.now(), context.timezone)) {
      return askAnotherDay("Esse dia já passou ⏰\nDigite outro dia, ou envie *parar* para sair.");
    }

    let times: string[];
    try {
      let serviceId = flow.serviceId;
      let staffId: string | undefined;
      if (flow.kind === "RESCHEDULE") {
        const appointment = (
          await this.actions.listAppointments(context.barbershopId, todayInTimezone(this.now(), context.timezone))
        ).find((item) => item.id === flow.appointmentId);
        serviceId = appointment?.serviceId ?? undefined;
        staffId = appointment?.staffId ?? undefined;
      }
      if (!serviceId) throw new Error("serviço desconhecido");
      const slots = await this.actions.availableSlots(
        context.barbershopId,
        serviceId,
        date,
        staffId,
        flow.kind === "RESCHEDULE" ? flow.appointmentId : undefined,
        ...(flow.addons?.length ? [flow.addons.map((addon) => addon.addonId)] : [])
      );
      times = slots.map((slot) => slot.time);
    } catch (error) {
      // Sem a lista, a conversa segue: o horário digitado é conferido depois.
      logger.warn({ err: ownerBotSafeLogError(error) }, "Não foi possível listar os horários");
      await this.reply(phone, OWNER_BOT_MESSAGES.askTime());
      return;
    }

    if (!times.length) {
      const problem = await this.slotProblem(context, flow, "12:00");
      return askAnotherDay(
        problem && /fechado neste dia/i.test(problem)
          ? OWNER_BOT_MESSAGES.closedDay()
          : "Não há horário livre nesse dia 🚫\nDigite outro dia, ou envie *parar* para sair."
      );
    }
    await this.reply(
      phone,
      `🕒 Que horas? Horários livres em ${formatDateLabel(date)}:\n\n${times.join("  •  ")}\n\nDigite o horário que você quer.`
    );
  }

  /** Data e hora já passaram no fuso do estabelecimento? */
  private isPast(date: string | undefined, time: string, timezone: string): boolean {
    if (!date) return false;
    const now = new Intl.DateTimeFormat("sv-SE", {
      timeZone: timezone,
      dateStyle: "short",
      timeStyle: "short",
    }).format(this.now());
    return `${date} ${time}` < now;
  }

  /** Quem entra na fila já está aqui: vai direto ao nome, sem dia nem hora. */
  private async askAfterService(
    state: OwnerBotConversationState,
    flow: OwnerBotFlow,
    phone: string
  ): Promise<void> {
    const walkIn = flow.kind === "WALK_IN";
    flow.step = walkIn ? "CLIENT_NAME" : "DATE";
    await this.saveState(phone, state);
    await this.reply(phone, walkIn ? OWNER_BOT_MESSAGES.askClientName() : OWNER_BOT_MESSAGES.askDate());
  }

  /** Falha ao ler os adicionais não impede o agendamento. */
  private async serviceAddons(barbershopId: string, serviceId: string): Promise<OwnerBotAddon[]> {
    try {
      return (await this.actions.listAddons?.(barbershopId, serviceId)) ?? [];
    } catch (error) {
      logger.warn({ err: ownerBotSafeLogError(error) }, "Não foi possível listar os adicionais");
      return [];
    }
  }

  private addonsQuestion(options: OwnerBotAddon[]): string {
    const lines = options.map((addon, index) => {
      const minutes = addon.durationMinutes ? `, +${addon.durationMinutes} min` : "";
      return `${index + 1}. ${addon.name} — + ${formatPrice(addon.unitPrice)}${minutes}`;
    });
    return `Algum adicional?\n${lines.join("\n")}\n\nResponda com os números (ex.: *1 e 2*) ou *pular*.`;
  }

  private scheduleSummary(context: OwnerBotLinkContext, flow: OwnerBotFlow): string {
    const labels = getOwnerBotLabels(context.segment);
    const serviceName = flow.serviceName ?? labels.service;
    return [
      `${flow.clientName ?? "cliente"}`,
      [serviceName, ...(flow.addons ?? []).map((addon) => addon.name)].join(" + "),
      ...(flow.kind === "WALK_IN" ? [] : [`${formatDateLabel(flow.date ?? "")} às ${flow.time ?? ""}`]),
      ...(flow.servicePrice
        ? [formatPrice((flow.addons ?? []).reduce((sum, addon) => sum + addon.unitPrice, flow.servicePrice))]
        : []),
    ].join(" — ");
  }

  // ─── Execução ──────────────────────────────────────────────────────────────

  private async executeConfirmedAction(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    phone: string
  ): Promise<void> {
    const flow = state.flow;
    if (!flow) return;

    const operationId = this.ensureOperation(state, flow.commandId ?? flow.kind);
    flow.operationId = operationId;
    await this.saveState(phone, state);

    const command = flow.commandId ? getOwnerBotCommand(flow.commandId) : undefined;
    if (command) {
      const authorization = await this.authorizeCommand(command, context, true, operationId);
      if (!authorization.allowed) {
        await this.log(
          context,
          phone,
          command.id,
          command.risk,
          { operationId: flow.operationId, code: authorization.code },
          "BLOCKED",
          authorization.message
        );
        await this.reply(phone, authorization.message);
        return;
      }
    } else {
      const access = await this.evaluateOwnerAccess(context, ["SUBSCRIPTION"]);
      if (!access.allowed) {
        await this.reply(phone, access.safeMessage);
        return;
      }

      if (flow.kind === "REMINDER" || flow.kind === "CLIENT_MESSAGE") {
        const instanceName = await this.actions.shopInstanceName(context.barbershopId);
        if (!instanceName) {
          await this.reply(phone, "O WhatsApp deste estabelecimento não está conectado.");
          return;
        }
      }
    }

    // Confirmações concorrentes da mesma operação executam uma só vez. A
    // reserva vem antes do rate limit para não consumir cota duplicada.
    if (!(await this.claimOperation(operationId))) return;

    if (!(await this.store.allowWriteAction(phone))) {
      await this.releaseOperation(operationId);
      if (command && ownerBotCommandAccess(command).campaign) {
        await this.releaseCampaign(context.barbershopId, operationId);
      }
      await this.reply(phone, "Muitas ações em pouco tempo. Aguarde um minuto e tente de novo.");
      return;
    }

    const actor: OwnerBotActor = {
      userId: context.userId,
      role: context.role,
      barbershopId: context.barbershopId,
      permissions: context.permissions ?? [],
    };

    try {
      // O "sim" vale para o agendamento como foi mostrado: se ele foi
      // remarcado, concluído ou cancelado nesse meio tempo, nada é feito.
      const shown = flow.snapshots?.[flow.appointmentId ?? ""];
      if (shown) {
        const current = (
          await this.actions.listAppointments(
            context.barbershopId,
            todayInTimezone(this.now(), context.timezone)
          )
        ).find((item) => item.id === flow.appointmentId);
        if (!current || appointmentSnapshot(current) !== shown) {
          await this.releaseOperation(operationId);
          await this.clearFlow(state, phone);
          await this.reply(
            phone,
            "Esse agendamento mudou desde a pergunta e nada foi feito. Peça de novo para ver a agenda atual."
          );
          return;
        }
      }

      // Preço mudou desde a pergunta: mostra o novo e pede outro "sim".
      if (flow.kind === "SCHEDULE" || (flow.kind === "WALK_IN" && flow.addons?.length)) {
        const price = (await this.actions.listServices(context.barbershopId)).find(
          (service) => service.id === flow.serviceId
        )?.price;
        const current = flow.addons?.length
          ? await this.serviceAddons(context.barbershopId, flow.serviceId ?? "")
          : [];
        const addons = (flow.addons ?? []).map(
          (addon) => current.find((item) => item.addonId === addon.addonId) ?? addon
        );
        const addonsChanged = addons.some((addon, i) => addon.unitPrice !== flow.addons?.[i].unitPrice);
        if (
          addonsChanged ||
          (price !== undefined && flow.servicePrice !== undefined && price !== flow.servicePrice)
        ) {
          await this.releaseOperation(operationId);
          flow.servicePrice = price;
          if (flow.addons) flow.addons = addons;
          flow.summary = this.scheduleSummary(context, flow);
          await this.saveState(phone, state);
          await this.reply(
            phone,
            `O preço mudou desde a pergunta. Nada foi ${flow.kind === "WALK_IN" ? "colocado na fila" : "agendado"} ainda.\n\n${OWNER_BOT_MESSAGES.askConfirmation(flow.summary)}`
          );
          return;
        }
      }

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
              addonIds: flow.addons?.map((addon) => addon.addonId),
            },
            actor
          );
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
            ) +
              ((created.totalPrice ?? flow.servicePrice)
                ? `\nTotal: ${formatPrice(created.totalPrice ?? flow.servicePrice ?? 0)}`
                : "")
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
              ...(flow.addons?.length ? { addonIds: flow.addons.map((addon) => addon.addonId) } : {}),
            },
            actor
          );
          await this.log(context, phone, "WALK_IN", "WRITE", flow, "SUCCESS");
          await this.clearFlow(state, phone);
          await this.reply(phone, OWNER_BOT_MESSAGES.walkInSuccess(flow.summary ?? ""));
          return;
        }

        case "CANCEL": {
          await this.actions.cancelAppointment(flow.appointmentId ?? "", actor);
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
          await this.log(context, phone, "RESCHEDULE", "WRITE", flow, "SUCCESS");
          await this.clearFlow(state, phone);
          await this.reply(phone, OWNER_BOT_MESSAGES.rescheduleSuccess(flow.summary ?? ""));
          return;
        }

        case "CHECK_IN": {
          await this.actions.checkIn(flow.appointmentId ?? "", actor);
          await this.log(context, phone, "CHECK_IN", "WRITE", flow, "SUCCESS");
          await this.clearFlow(state, phone);
          await this.reply(phone, OWNER_BOT_MESSAGES.checkInSuccess(flow.summary ?? ""));
          return;
        }

        case "COMPLETE": {
          const flowEntities = flow.entities as
            { amount?: number; paymentMethod?: string } | undefined;
          const options = {
            ...(flowEntities?.amount !== undefined ? { finalPrice: flowEntities.amount } : {}),
            ...(flowEntities?.paymentMethod ? { paymentMethod: flowEntities.paymentMethod } : {}),
          };
          const chosen = flow.appointmentId ?? "";
          if (chosen.startsWith("queue:")) {
            await this.actions.completeQueueItem(chosen.slice("queue:".length), actor, options);
          } else {
            await this.actions.completeAppointment(chosen, actor, options);
          }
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
          await this.log(context, phone, "NO_SHOW", "WRITE", flow, "SUCCESS");
          await this.clearFlow(state, phone);
          await this.reply(phone, OWNER_BOT_MESSAGES.noShowSuccess(flow.summary ?? ""));
          return;
        }

        case "WAITLIST_REMOVE": {
          await this.actions.removeWaitlistEntry(context.barbershopId, flow.appointmentId ?? "");
          await this.log(context, phone, "WAITLIST_REMOVE", "WRITE", flow, "SUCCESS");
          await this.clearFlow(state, phone);
          await this.reply(phone, "Removido da lista de espera.");
          return;
        }

        case "WAITLIST_OFFER": {
          const staff = await this.actions.listStaff(context.barbershopId);
          const entries = await this.actions.listWaitlist(context.barbershopId, {
            status: "WAITING",
          });
          const entry = entries.find((item) => item.id === flow.appointmentId);
          const preferred = entry?.preferredStaffId
            ? staff.find((item) => item.id === entry.preferredStaffId)
            : undefined;
          const selectedStaff = preferred ?? (staff.length === 1 ? staff[0] : undefined);
          const staffId = selectedStaff?.id;
          if (!staffId) {
            throw new AppError(
              staff.length
                ? "Escolha um profissional antes de oferecer a vaga."
                : "Não há profissionais ativos neste estabelecimento para receber a oferta.",
              409
            );
          }
          await this.actions.offerWaitlistSlot(context.barbershopId, flow.appointmentId ?? "", {
            date: flow.date ?? "",
            time: flow.time ?? "",
            staffId,
          });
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
          if (!appointment?.whatsapp) {
            throw new AppError("O lembrete não pode ser enviado para este horário", 400);
          }
          const sent = await this.actions.sendToShopClient(
            context.barbershopId,
            appointment.whatsapp,
            `Olá ${appointment.customerName}! Lembrete do seu horário às ${appointment.time} (${appointment.serviceName ?? "serviço"}).`,
            {
              clientId: null,
              idempotencyKey: operationId,
              type: "APPOINTMENT_REMINDER",
            }
          );
          if (!sent.ok) {
            // Erro transitório: mantém o fluxo para o dono confirmar de novo.
            throw new Error("Falha transitória no envio do lembrete");
          }
          await this.log(context, phone, "REMINDER", "WRITE", flow, "SUCCESS");
          await this.clearFlow(state, phone);
          await this.reply(
            phone,
            `Lembrete agendado para envio para ${flow.summary ?? "o cliente"}.`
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
              flow.summary ?? "",
              {
                clientId: client.id,
                idempotencyKey: operationId,
                type: "MANUAL",
              }
            );
            if (!sent.ok) {
              // Erro transitório: mantém o fluxo para o dono confirmar de novo.
              throw new Error("WhatsApp indisponível");
            }
          }
          await this.log(context, phone, "CLIENT_MESSAGE", "WRITE", flow, "SUCCESS");
          await this.clearFlow(state, phone);
          await this.reply(
            phone,
            `Mensagem agendada para envio para ${flow.clientName ?? "o cliente"}.`
          );
          return;
        }

        case "UNLINK": {
          await this.repo.revokeLink(context.linkId);
          await this.log(context, phone, "UNLINK", "WRITE", flow, "SUCCESS");
          state.activeShopId = undefined;
          await this.clearFlow(state, phone);
          await this.reply(phone, OWNER_BOT_MESSAGES.unlinked());
          return;
        }
      }
    } catch (error: unknown) {
      const safe = toSafeOwnerBotError(error);
      await this.log(context, phone, flow.kind, "WRITE", { operationId }, "ERROR", safe.message);
      const timeTaken =
        error instanceof AppError && /hor[aá]rio (indispon|fora)/i.test(error.message);
      if (timeTaken && (flow.kind === "SCHEDULE" || flow.kind === "RESCHEDULE")) {
        // Alguém ocupou o horário: mantém a conversa e pede só outro horário.
        await this.releaseOperation(operationId);
        flow.step = "TIME";
        await this.saveState(phone, state);
        await this.reply(phone, OWNER_BOT_MESSAGES.slotRejected(safe.message));
      } else if (error instanceof AppError) {
        // Erro de negócio: a operação não se aplica — encerra o fluxo.
        if (command && ownerBotCommandAccess(command).campaign) {
          await this.releaseCampaign(context.barbershopId, operationId);
        }
        await this.clearFlow(state, phone);
        await this.reply(phone, `Não consegui concluir: ${safe.message}`);
      } else {
        // Falha transitória: mantém o fluxo e libera a reserva para o retry.
        await this.releaseOperation(operationId);
        if (command && ownerBotCommandAccess(command).campaign) {
          await this.releaseCampaign(context.barbershopId, operationId);
        }
        await this.saveState(phone, state);
        await this.reply(
          phone,
          `Não consegui concluir agora: ${safe.message}. Tente confirmar de novo em instantes.`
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

    const ctx = await this.buildCommandContext(
      context,
      state,
      { raw: "desfazer" },
      OWNER_BOT_DEFAULT_PREFS,
      true,
      randomUUID()
    );
    try {
      const message = await undoFn(ctx, fresh.affectedIds);
      if (fresh.logId) await this.repo.markActionUndone(fresh.logId).catch(() => undefined);
      state.undo = undefined;
      await this.saveState(phone, state);
      await this.log(context, phone, `UNDO:${fresh.commandId}`, "WRITE", {}, "SUCCESS");
      await this.reply(phone, `${message} Quer ver o resultado atual?`);
    } catch (error: unknown) {
      const safe = toSafeOwnerBotError(error);
      await this.reply(phone, `Não consegui desfazer: ${safe.message}.`);
    }
  }

  // ─── Contexto de comando ──────────────────────────────────────────────────

  private buildEntities(
    raw: string,
    context: OwnerBotLinkContext,
    _state: OwnerBotConversationState
  ): OwnerBotEntities {
    const timezone = context.timezone;
    const now = this.now();
    const normalized = normalizeText(raw);
    const entities: OwnerBotEntities = {
      raw: sanitizeOwnerBotText(normalized),
    };
    const period = resolveOwnerBotPeriod(normalized, timezone, now);
    if (period) entities.period = period;

    const amount = extractOwnerBotAmount(raw);
    if (amount) entities.amount = amount;
    const phone = extractOwnerBotPhone(raw);
    if (phone) entities.phone = phone;
    const clientName = extractOwnerBotPersonName(raw);
    if (clientName) entities.clientName = clientName;
    const serviceName = extractOwnerBotServiceName(raw);
    if (serviceName) entities.serviceName = serviceName;
    const staffName = extractOwnerBotStaffName(raw);
    if (staffName) entities.staffName = staffName;
    const date = parseOwnerBotDate(raw, todayInTimezone(now, timezone));
    if (date) entities.date = date;
    const time = parseOwnerBotTime(raw);
    if (time) entities.time = time;
    const subject = extractOwnerBotSubject(raw);
    if (subject) entities.subject = subject;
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
      /^(amanha|ontem|hoje|semana passada|mes passado|(no |para o |pro )?dia \d{1,2})\b/.test(entities.raw);
    if (!isFollowUp && !entities.clientName && !entities.period && !entities.amount) {
      return null;
    }
    return { commandId: memory.commandId, entities: merged };
  }

  private async buildCommandContext(
    context: OwnerBotLinkContext,
    state: OwnerBotConversationState,
    entities: OwnerBotEntities,
    preferences: OwnerBotPreferences,
    confirmed: boolean,
    operationId: string
  ): Promise<OwnerBotCommandContext> {
    const timezone = context.timezone;
    const now = this.now();
    const profile = getOwnerBotSegmentProfile(context.segment);
    const labels = getOwnerBotLabels(context.segment);
    const linkedShops = (await this.repo.findActiveLinksByUser(context.userId)).map((link) => ({
      id: link.barbershopId,
      name: link.barbershop.name,
    }));

    return {
      link: context,
      actor: {
        userId: context.userId,
        role: context.role,
        barbershopId: context.barbershopId,
        permissions: context.permissions ?? [],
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
      linkedShops,
      raw: entities.raw,
      commands: ownerBotCommandsForSegment(
        OWNER_BOT_COMMANDS,
        context.segment,
        this.runtimeCapabilities()
      ),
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
      operationId,
      runtimeCapabilities: this.runtimeCapabilities(),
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
    canUndo: boolean,
    operationId?: string
  ): Promise<string | undefined> {
    try {
      return await this.repo.logAction({
        barbershopId: context.barbershopId,
        userId: context.userId,
        phoneMasked: maskPhone(phone),
        action: command.id,
        status: "SUCCESS",
        request: {
          operationId,
          fields: Object.keys(entities).filter((key) => key !== "raw" && key !== "subject"),
        },
        commandId: command.id,
        riskClass: command.risk,
        affectedIds: outcome.affectedIds ?? [],
        canUndo,
      });
    } catch (err) {
      logger.warn({ err: ownerBotSafeLogError(err) }, "Falha ao registrar ação do assistente");
      return undefined;
    }
  }

  private async log(
    context: OwnerBotLinkContext,
    phone: string,
    action: string,
    riskClass: string,
    request: unknown,
    status: "SUCCESS" | "ERROR" | "BLOCKED" = "SUCCESS",
    errorMessage?: string
  ): Promise<void> {
    const safeRequest = this.auditMetadata(request);
    await this.repo
      .logAction({
        barbershopId: context.barbershopId,
        userId: context.userId,
        phoneMasked: maskPhone(phone),
        action,
        status,
        request: safeRequest,
        errorMessage: errorMessage ?? null,
        riskClass,
      })
      .catch((err: unknown) =>
        logger.warn({ err: ownerBotSafeLogError(err) }, "Falha ao registrar ação do assistente")
      );
  }

  /** Metadados de auditoria em allowlist; nunca conteúdo livre do pedido. */
  private auditMetadata(request: unknown): Record<string, unknown> {
    if (!request || typeof request !== "object" || Array.isArray(request)) {
      return { type: typeof request };
    }
    const source = request as Record<string, unknown>;
    const metadata: Record<string, unknown> = {};
    for (const key of ["operationId", "commandId", "code", "kind", "step"]) {
      if (typeof source[key] === "string") metadata[key] = source[key];
    }
    if (Array.isArray(source.fields)) {
      metadata.fields = source.fields.filter((field): field is string => typeof field === "string");
    }
    if (Array.isArray(source.affectedIds)) {
      metadata.affectedIds = source.affectedIds.filter(
        (id): id is string => typeof id === "string"
      );
    }
    return metadata;
  }

  // ─── Utilidades ────────────────────────────────────────────────────────────

  private async reply(phone: string, text: string): Promise<void> {
    // Pausado = silêncio total. Vale para toda resposta, inclusive as recusas
    // que acontecem antes do ponto de envio.
    if (await this.isPaused()) return;
    const safeText = sanitizeOwnerBotText(text);
    const parts = splitMessage(safeText);
    for (const part of parts) {
      try {
        const sent = await this.messenger.send(phone, part, true);
        if (!sent) {
          logger.warn({ phone: maskPhone(phone) }, "Resposta do assistente não enviada");
        }
      } catch (err) {
        logger.warn({ err: ownerBotSafeLogError(err) }, "Erro ao enviar resposta do assistente");
      }
    }
  }

  private async clearFlow(state: OwnerBotConversationState, phone: string): Promise<void> {
    const operationId = state.operationId;
    state.flow = undefined;
    state.lastList = undefined;
    state.operationId = undefined;
    state.operationCommandId = undefined;
    state.operationWriteCounted = undefined;
    state.pendingDisambiguation = undefined;
    await this.saveState(phone, state);
    if (operationId) await this.completeOperation(operationId);
  }

  private async saveState(phone: string, state: OwnerBotConversationState): Promise<void> {
    state.updatedAt = this.now().getTime();
    await this.store.setState(phone, state);
  }
}

const CATEGORY_ID = "cat:";

const NOT_A_NAME = /^(menu|ajuda|agenda|agendar|remarcar|encaixe|voltar|opcoes|inicio)$/;

/** Barra comandos, saudações e números na pergunta do nome do cliente. */
function isClientName(name: string, intent: OwnerBotIntent): boolean {
  if (["HELP", "GREETING", "SELECT", "CONFIRM", "SWITCH_SHOP"].includes(intent.type)) return false;
  const normalized = normalizeText(name).replace(/[.!?…\s]+$/u, "");
  return /[a-z].*[a-z]/.test(normalized) && !NOT_A_NAME.test(normalized);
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
