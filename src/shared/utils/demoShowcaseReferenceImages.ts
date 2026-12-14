import type { Prisma } from "@prisma/client";
import fs from "node:fs/promises";
import path from "node:path";
import type { Dirent } from "node:fs";
import type { BusinessSegment } from "@prisma/client";
import {
  REFERENCE_IMAGES_LIMITS,
  REFERENCE_IMAGES_SEGMENT_POLICY,
} from "@/shared/segments/referenceImagesPolicy";
import {
  referenceImageFolder,
  referenceImagePublicId,
} from "@/modules/appointments/referenceImages/constants";
import type { IPrivateImageUploadResult } from "@/shared/container/providers/StorageProvider/IPrivateImageStorage";
import type { DemoShowcaseManifestBusiness } from "./demoShowcaseAssets";
import { demoShowcaseFingerprint } from "./demoShowcaseAssets";
import {
  addDaysToCivilDate,
  demoShowcaseRng,
  demoShowcaseUuid,
  saoPauloCivilDate,
} from "./demoShowcaseHelpers";

/**
 * Imagens de REFERÊNCIA do showcase de demonstração.
 *
 * Regras (decididas):
 *  - **nenhuma imagem é lida/decodificada**: o arquivo de `exemplos/` é lido
 *    como bytes OPACOS (`fs.readFile`) e enviado cru ao storage privado. Nada
 *    de `sharp`/`jimp`/OCR/medição local — largura, altura e bytes vêm (se
 *    vierem) da RESPOSTA do Cloudinary;
 *  - upload pelo MESMO port do produto (`IPrivateImageStorage.
 *    uploadPrivateBuffer`, `type: authenticated`), puleando
 *    `validateReferenceImage` por serem assets de demonstração já conhecidos;
 *  - a linha nasce **`ATTACHED`** — a um atendimento concluído (âncora) ou a
 *    um atendimento **futuro** (`CONFIRMED`/`CHECKED_IN`) do próprio tenant
 *    (o produto só exibe referência por agendamento);
 *  - **um asset por LINHA** (Opção B): o `public_id` deriva do id da LINHA,
 *    então cada agendamento tem o SEU asset privado — apagar a referência de
 *    um agendamento nunca destrói a imagem de outro (risco do asset
 *    compartilhado por plano, inventariado no passo 0 da Fase 3);
 *  - **idempotência pelo banco**: id de linha determinístico (prefixo
 *    `d1a0b030-`) e checagem de linha existente ANTES de ler/upload — numa
 *    reexecução nada é lido nem reenviado; linha com `deletedAt` preenchido
 *    (apagada pelo fluxo do produto) **não é ressuscitada**;
 *  - **migração dos assets compartilhados**: linhas vivas ainda apontadas para
 *    um `public_id` legado (derivado do plano) são migradas para o asset da
 *    própria linha; os legados sem NENHUMA linha viva são apagados do storage
 *    só **depois** de todas as linhas previstas confirmadas `ATTACHED`
 *    (nenhuma linha é deixada apontando para um asset removido);
 *  - só segmentos em que `REFERENCE_IMAGES_SEGMENT_POLICY` está `enabled`
 *    (fonte da verdade — nada de `if (segment …)`);
 *  - a passada roda **também no `--refresh`**: o refresh apaga os agendamentos
 *    futuros (CASCADE apaga as linhas) e a passada recria as linhas no banco.
 *    O storage nunca é sobrescrito (`overwrite: false`) e, quando o asset já
 *    existe, o erro "already exists" é tratado como **sucesso** (reuso sem
 *    reenvio). Se o id da linha se repete, o efeito do refresh no storage é
 *    ZERO; slots futuros com ids novos recebem seus próprios assets.
 *
 * Puro no planejamento (`referenceImagePlansFor`,
 * `selectFutureReferenceAppointments`, `pickReferenceImageAppointment`,
 * `referenceImageFormat`…), com I/O só em `seedDemoReferenceImages`.
 */

// ─── Namespaces de UUID (fixture) ────────────────────────────────────────────

export const DEMO_REFERENCE_IMAGE_NAMESPACES = {
  /** Linha em `appointment_reference_images` (id deriva dele). */
  referenceImage: "d1a0b030",
} as const;

/** Extensões aceitas — mesmas de `REFERENCE_IMAGES_LIMITS.allowedFormats`. */
export const DEMO_REFERENCE_IMAGE_EXTENSIONS = ["jpg", "jpeg", "png", "webp"] as const;

/**
 * Folga de retenção (LGPD): a imagem só entra se a conclusão do atendimento
 * for mais nova que isto. O cron `referenceImagesCleanup` remove `ATTACHED`
 * com conclusão há mais de `REFERENCE_IMAGES_RETENTION_DAYS` (90); a folga
 * evita gravar algo que a próxima hora já apagaria.
 */
export const DEMO_REFERENCE_IMAGE_RETENTION_SAFETY_DAYS = 60;

/** Status dos agendamentos futuros que podem receber referência. */
export const DEMO_REFERENCE_IMAGE_FUTURE_STATUSES = ["CONFIRMED", "CHECKED_IN"] as const;

/**
 * Janela (em dias civis, a partir de hoje) dos agendamentos futuros
 * cobertos: hoje, amanhã e os próximos dias.
 */
export const DEMO_REFERENCE_IMAGE_FUTURE_WINDOW_DAYS = 3;

/**
 * Fração dos agendamentos futuros que recebem referência (~35%, dentro da
 * faixa de 30–40% pedida no plano).
 */
export const DEMO_REFERENCE_IMAGE_FUTURE_COVERAGE = 0.35;

/** Faixa aceita de cobertura (30–40% dos candidatos da janela). */
export const DEMO_REFERENCE_IMAGE_FUTURE_COVERAGE_MIN = 0.3;
export const DEMO_REFERENCE_IMAGE_FUTURE_COVERAGE_MAX = 0.4;

/**
 * Referências por agendamento futuro selecionado (1..3). O teto do produto
 * é 5 (`REFERENCE_IMAGES_LIMITS.maxImages`) — o fixture fica abaixo dele.
 *
 * Na prática o limite também é o número de **arquivos distintos** do negócio:
 * hoje `exemplos/` tem 1 imagem por pasta (tatuagem tem 2), então um
 * agendamento recebe 1 referência distinta (2 na tatuagem) — sem repetir a
 * mesma foto dentro do mesmo agendamento.
 */
export const DEMO_REFERENCE_IMAGE_FUTURE_MAX_PER_APPOINTMENT = 3;

// ─── Catálogo (pasta de `exemplos/` → negócio do manifest) ───────────────────

export interface DemoReferenceImagePlan {
  /** Chave estável dentro do negócio (vira parte do UUID determinístico). */
  key: string;
  /** Pasta dentro de `exemplos/` — o conteúdo é opaco (nome/extensão/tamanho só). */
  folderName: string;
  /** Id do negócio no manifest do showcase. */
  businessId: string;
  /** Legenda da imagem (≤ 140 chars, pt-BR). */
  caption: string;
}

/**
 * Uma entrada por **arquivo real** de `exemplos/` (8 arquivos / 7 negócios):
 * barbearia, cílios, manicure, maquiagem, petshop, fotografia e tatuagem
 * (que tem duas pastas: tatuagem e piercing).
 *
 * A chave define o UUID da **linha**; o `public_id` do asset deriva do id da
 * própria linha (Opção B) — âncora e cobertura futura de um mesmo arquivo
 * têm assets distintos, sem compartilhamento entre agendamentos.
 */
export const DEMO_REFERENCE_IMAGE_CATALOG: readonly DemoReferenceImagePlan[] = [
  {
    key: "barba",
    folderName: "exemplo barba",
    businessId: "barbearia",
    caption: "Corte e barba: acabamento que o cliente quer repetir",
  },
  {
    key: "sobrancelha",
    folderName: "exemplo sombrancelha",
    businessId: "cilios",
    caption: "Design de sobrancelha: formato desejado pela cliente",
  },
  {
    key: "unhas",
    folderName: "unhas exemplo",
    businessId: "manicure",
    caption: "Nail art de gel: referência de acabamento",
  },
  {
    key: "maquiagem",
    folderName: "maquiagem exemplo",
    businessId: "maquiagem",
    caption: "Maquiagem de olho rosado: referência de produção",
  },
  {
    key: "petshop",
    folderName: "petshop exemplo",
    businessId: "petshop",
    caption: "Banho e tosa: referência de acabamento do pelo",
  },
  {
    key: "tatuagem",
    folderName: "tatuagem exemplo",
    businessId: "tatuagem",
    caption: "Tatuagem: traço e preenchimento de referência",
  },
  {
    key: "piercing",
    folderName: "piercing exemplo",
    businessId: "tatuagem",
    caption: "Piercing: modelo escolhido pelo cliente",
  },
  {
    key: "fotografia",
    folderName: "fotografia exemplo",
    businessId: "fotografia",
    caption: "Ensaio: referência de iluminação e enquadramento",
  },
];

// ─── Funções puras ────────────────────────────────────────────────────────────

/** Plano de imagem para o negócio — catálogo + política do segmento. */
export function referenceImagePlansFor(
  business: Pick<DemoShowcaseManifestBusiness, "id" | "segmento">,
): DemoReferenceImagePlan[] {
  const policy =
    REFERENCE_IMAGES_SEGMENT_POLICY[business.segmento as BusinessSegment] ?? undefined;
  if (!policy?.enabled) return [];
  return DEMO_REFERENCE_IMAGE_CATALOG.filter(plan => plan.businessId === business.id);
}

/** UUID determinístico da linha (id) — também base do `public_id` do asset. */
export function referenceImageFixtureId(shopId: string, key: string): string {
  return demoShowcaseUuid(DEMO_REFERENCE_IMAGE_NAMESPACES.referenceImage, `${shopId}:${key}`);
}

/**
 * UUID determinístico da linha de um agendamento **futuro**. A chave carrega o
 * id do agendamento — e o id do agendamento do showcase é determinístico
 * (`demo-showcase:appointment:<negócio>:<data>:<profissional>:<slot>`), então a
 * linha volta com o MESMO id depois de um `--refresh` no mesmo dia.
 */
export function referenceImageFutureFixtureId(
  shopId: string,
  appointmentId: string,
  key: string,
): string {
  return referenceImageFixtureId(shopId, `${appointmentId}:${key}`);
}

/**
 * `public_id` do asset da LINHA (sem extensão) — mesmo formato do produto.
 *
 * Deriva do **id da linha** (Opção B) e não do plano: cada linha tem o SEU
 * asset privado, então o cancelamento/exclusão de UM agendamento apaga só o
 * asset dele. O prefixo `d1a0b030` é preservado porque o id da linha já nasce
 * nesse namespace fixture, e o padrão continua `agendaja/{shopId}/reference-images/`
 * (mesmo `referenceImagePublicId` do produto).
 *
 * Determinístico: mesma linha ⇒ mesmo `public_id` em qualquer reexecução e
 * depois de um `--refresh` (os ids das linhas são recriados iguais).
 */
export function referenceImageFixturePublicId(shopId: string, rowId: string): string {
  return referenceImagePublicId(shopId, rowId);
}

/**
 * Prefixo dos assets EXCLUSIVOS da fixture no storage.
 *
 * Só assets com este prefixo podem ser reconciliados/apagados pela fixture;
 * imagens de referência criadas pelo produto no mesmo tenant usam UUIDs
 * diferentes e ficam fora desse alcance.
 */
export function demoReferenceImageFixturePrefix(shopId: string): string {
  return `${referenceImageFolder(shopId)}/${DEMO_REFERENCE_IMAGE_NAMESPACES.referenceImage}-`;
}

/** Resultado da comparação banco × storage da fixture. */
export interface DemoFixtureAssetComparison {
  /** `true` quando os dois conjuntos são idênticos. */
  ok: boolean;
  /** `public_id`s vivos no banco que NÃO estão no storage. */
  missingInStorage: string[];
  /** `public_id`s listados no storage que NÃO têm nenhuma linha viva. */
  obsoleteInStorage: string[];
}

/**
 * Compara os `public_id`s das linhas VIVAS com os assets da fixture listados no
 * storage: o `--verify` exige igualdade exata — nem asset ausente (linha quebrada)
 * nem asset obsoleto (resíduo de refresh) passam.
 */
export function compareDemoFixtureAssets(
  livePublicIds: Iterable<string>,
  storagePublicIds: Iterable<string>,
): DemoFixtureAssetComparison {
  const live = [...new Set(livePublicIds)];
  const stored = [...new Set(storagePublicIds)];
  const liveSet = new Set(live);
  const storedSet = new Set(stored);
  const missingInStorage = live.filter(publicId => !storedSet.has(publicId));
  const obsoleteInStorage = stored.filter(publicId => !liveSet.has(publicId));
  return {
    ok: missingInStorage.length === 0 && obsoleteInStorage.length === 0,
    missingInStorage,
    obsoleteInStorage,
  };
}

/** Formato normalizado aceito (`jpeg` | `png` | `webp`) ou `null`. */
export function referenceImageFormat(extension: string): "jpeg" | "png" | "webp" | null {
  const normalized = extension.toLowerCase().replace(/^\./u, "");
  if (normalized === "jpg" || normalized === "jpeg") return "jpeg";
  if (normalized === "png") return "png";
  if (normalized === "webp") return "webp";
  return null;
}

/** MIME type correspondente (só derivação de extensão — sem ler o arquivo). */
export function referenceImageMimeType(extension: string): string | null {
  const format = referenceImageFormat(extension);
  return format ? `image/${format}` : null;
}

export interface DemoReferenceAppointmentCandidate {
  id: string;
  /** Data civil do atendimento. */
  date: Date;
  /** Início (`HH:MM`). */
  time: string;
  status: string;
  /** Conclusão real (base do cron de retenção); nulo cai para `date`. */
  completedAt: Date | null;
  /** Profissional (apenas para ordenação estável). */
  staffId?: string | null;
}

/**
 * Escolhe o AGENDAMENTO âncora da imagem: o mais recente **concluído** dentro
 * da folga de retenção. Por quê:
 *  · `CONFIRMED`/`CHECKED_IN` são apagados e recriados pelo seed → CASCADE
 *    mataria a linha e sobraria asset órfão;
 *  · `CANCELLED` tem a imagem removida na hora pelo cron (LGPD);
 *  · conclusão velha (> 90 d) passa pela retenção do cron.
 *
 * Determinístico: ordena por conclusão desc, desempata por `id` asc.
 */
export function pickReferenceImageAppointment(
  rows: readonly DemoReferenceAppointmentCandidate[],
  options: { now?: Date; safetyDays?: number } = {},
): string | null {
  const now = options.now ?? new Date();
  const safetyDays = options.safetyDays ?? DEMO_REFERENCE_IMAGE_RETENTION_SAFETY_DAYS;
  const cutoff = now.getTime() - safetyDays * 24 * 60 * 60 * 1000;

  const candidates = rows.filter(row => {
    if (row.status !== "COMPLETED") return false;
    const finishedAt = row.completedAt ?? row.date;
    return finishedAt.getTime() >= cutoff;
  });
  if (candidates.length === 0) return null;

  const sorted = [...candidates].sort((a, b) => {
    const left = (a.completedAt ?? a.date).getTime();
    const right = (b.completedAt ?? b.date).getTime();
    if (left !== right) return right - left;
    return a.id.localeCompare(b.id);
  });
  return sorted[0].id;
}

/** Plano de cobertura dos agendamentos futuros de um negócio. */
export interface DemoFutureReferencePlan {
  /** Agendamento futuro selecionado. */
  appointmentId: string;
  /** Chaves do catálogo usadas nele (1..3, distintas). */
  keys: string[];
}

/**
 * Quantos agendamentos futuros recebem referência.
 *
 * Meta: `coverage` (35%) do pool, com a contagem **dentro da faixa
 * 30–40%** sempre que existe um inteiro que caiba nela. Pool muito pequeno
 * (ex.: 7 candidatos → 2 = 28,6% ou 3 = 42,9%) fica no inteiro mais próximo
 * da meta — o arredondamento é o do pool, não uma escolha de cobertura.
 */
export function selectCoverageCount(poolSize: number, coverage: number): number {
  if (poolSize <= 0) return 0;
  const target = Math.max(1, Math.round(poolSize * coverage));
  const min = Math.ceil(poolSize * DEMO_REFERENCE_IMAGE_FUTURE_COVERAGE_MIN);
  const max = Math.floor(poolSize * DEMO_REFERENCE_IMAGE_FUTURE_COVERAGE_MAX);
  if (min > max) return target; // pool pequeno: nenhum inteiro cabe na faixa
  return Math.min(max, Math.max(min, target));
}

/**
 * Seleciona **quais** agendamentos futuros recebem referência e **quantas**
 * referências cada um recebe.
 *
 * Regras do plano (2026-12-04):
 *  · candidatos = `CONFIRMED`/`CHECKED_IN` da janela (hoje + N dias);
 *  · cobertura de ~30–40% dos candidatos (35% por padrão), escolhida por
 *    hash — o subconjunto não depende da ordem do banco;
 *  · 1..3 referências por agendamento (teto do produto: 5), com chaves
 *    distintas do catálogo do negócio — no máximo uma por arquivo, para não
 *    repetir a mesma foto dentro do mesmo agendamento.
 *
 * Determinístico: mesma entrada ⇒ mesma saída.
 */
export function selectFutureReferenceAppointments(
  candidates: readonly DemoReferenceAppointmentCandidate[],
  input: {
    shopId: string;
    entries: readonly DemoReferenceImagePlan[];
    coverage?: number;
    maxPerAppointment?: number;
  },
): DemoFutureReferencePlan[] {
  if (input.entries.length === 0) return [];

  const coverage = input.coverage ?? DEMO_REFERENCE_IMAGE_FUTURE_COVERAGE;
  const maxPerAppointment = Math.min(
    input.maxPerAppointment ?? DEMO_REFERENCE_IMAGE_FUTURE_MAX_PER_APPOINTMENT,
    REFERENCE_IMAGES_LIMITS.maxImages,
    input.entries.length,
  );
  if (maxPerAppointment < 1) return [];

  const pool = candidates
    .filter(candidate =>
      (DEMO_REFERENCE_IMAGE_FUTURE_STATUSES as readonly string[]).includes(candidate.status),
    )
    .sort(
      (a, b) =>
        a.date.getTime() - b.date.getTime() ||
        a.time.localeCompare(b.time) ||
        (a.staffId ?? "").localeCompare(b.staffId ?? "") ||
        a.id.localeCompare(b.id),
    );
  if (pool.length === 0) return [];

  // Ordem estável por hash (não depende da ordem de leitura do banco).
  const ranked = [...pool].sort((a, b) => {
    const left = demoShowcaseFingerprint(`demo-showcase:ref-future:${input.shopId}:${a.id}`);
    const right = demoShowcaseFingerprint(`demo-showcase:ref-future:${input.shopId}:${b.id}`);
    return left.localeCompare(right) || a.id.localeCompare(b.id);
  });

  const selectedCount = selectCoverageCount(ranked.length, coverage);
  return ranked.slice(0, selectedCount).map(candidate => {
    const rng = demoShowcaseRng(`demo-showcase:ref-future:${input.shopId}:${candidate.id}`);
    const count = Math.max(1, Math.min(maxPerAppointment, 1 + Math.floor(rng() * maxPerAppointment)));
    const offset = Math.floor(rng() * input.entries.length);
    const keys: string[] = [];
    for (let index = 0; index < count; index += 1) {
      keys.push(input.entries[(offset + index) % input.entries.length].key);
    }
    return { appointmentId: candidate.id, keys };
  });
}

/**
 * Filtra os candidatos futuros pela janela (hoje + `windowDays` dias civis)
 * E pelo status operacional (`CONFIRMED`/`CHECKED_IN`).
 *
 * A data do agendamento é civil (America/Sao_Paulo) — a coluna `date` do banco
 * guarda o dia civil em UTC.
 */
export function filterFutureReferenceCandidates(
  candidates: readonly DemoReferenceAppointmentCandidate[],
  options: { today: string; windowDays?: number },
): DemoReferenceAppointmentCandidate[] {
  const windowDays = options.windowDays ?? DEMO_REFERENCE_IMAGE_FUTURE_WINDOW_DAYS;
  const lastDay = addDaysToCivilDate(options.today, windowDays);
  return candidates.filter(candidate => {
    if (!(DEMO_REFERENCE_IMAGE_FUTURE_STATUSES as readonly string[]).includes(candidate.status)) {
      return false;
    }
    const civilDate = candidate.date.toISOString().slice(0, 10);
    return civilDate >= options.today && civilDate <= lastDay;
  });
}

/**
 * Primeira imagem compatível da pasta — só lista nomes e extensões
 * (`readdir`); nenhum byte é lido aqui.
 */
export async function findDemoReferenceImageFile(folder: string): Promise<string | null> {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(folder, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const files = entries
    .filter(entry => entry.isFile())
    .map(entry => entry.name)
    .filter(name => referenceImageFormat(path.extname(name)) !== null)
    .sort((a, b) => a.localeCompare(b, "en"));
  if (files.length === 0) return null;
  return path.join(folder, files[0]);
}

// ─── I/O ─────────────────────────────────────────────────────────────────────

/** Cliente mínimo (Prisma real ou fake nos specs). */
export type DemoReferenceImagesClient = {
  barbershop: { findUnique(args: Prisma.BarbershopFindUniqueArgs): Promise<{ referenceImagesEnabled: boolean | null } | null> };
  appointment: { findMany(args: Prisma.AppointmentFindManyArgs): Promise<DemoReferenceAppointmentCandidate[]> };
  appointmentReferenceImage: {
    findMany(args: any): Promise<Array<{ id: string; publicId?: string; deletedAt?: Date | null; status?: string }>>;
    upsert(args: any): Promise<unknown>;
    /** Migração Opção B: reescreve o `public_id` de linha VIVA (nunca de linha apagada). */
    update(args: any): Promise<unknown>;
  };
  $transaction<T>(fn: (tx: any) => Promise<T>): Promise<T>;
};

/** Resultado do upload privado com metadados opcionais do showcase. */
export interface DemoReferenceImagesUploadResult extends IPrivateImageUploadResult {
  width?: number;
  height?: number;
}

export type DemoReferenceImagesStorage = {
  uploadPrivateBuffer(input: {
    folder: string;
    publicId: string;
    buffer: Buffer;
    mimeType: string;
  }): Promise<DemoReferenceImagesUploadResult>;
  /**
   * (Opcional) Dimensões/bytes de um asset PRIVADO já existente. Só é usado
   * quando o upload responde "already exists" — assim a linha recriada no
   * `--refresh` continua com as dimensões REAIS do asset, sem decodificar
   * nada localmente.
   */
  getPrivateObjectInfo?(
    publicId: string,
  ): Promise<{ width?: number; height?: number; bytes?: number } | null>;
  /**
   * (Opcional) Lista `public_id`s privados dentro de um prefixo. Permite
   * reconciliar, depois do refresh, os assets da fixture que ficaram sem
   * nenhuma linha viva. A listagem deve paginar internamente.
   */
  listPrivateObjectIds?(prefix: string): Promise<string[]>;
  /**
   * (Opcional) Apaga um asset PRIVADO — usado só na migração Opção B para
   * remover assets COMPARTILHADOS legados que ficaram sem nenhuma linha viva.
   * Idempotente (404 = já apagado).
   */
  deletePrivateObject?(publicId: string): Promise<void>;
};

export interface DemoReferenceImagesOptions {
  client: DemoReferenceImagesClient;
  /** Port privado (`ReferenceImageStorage`). Sem ele, nada é feito. */
  storage: unknown;
  business: Pick<DemoShowcaseManifestBusiness, "id" | "segmento">;
  shopId: string;
  /** Diretório com as pastas de exemplo; `null` desliga a fase. */
  examplesDir: string | null;
  now?: Date;
  /** Janela futura (dias civis). */
  futureWindowDays?: number;
  /** Cobertura (0..1) dos agendamentos futuros. */
  futureCoverage?: number;
  /**
   * Remove assets legados ao final desta chamada.
   *
   * Por padrão é `true` (uso isolado da função). O seed do showcase usa
   * `false` na primeira passada e chama
   * `cleanupDemoReferenceImageLegacyAssets` só depois de confirmar, GLOBALMENTE,
   * que todas as linhas novas de todos os negócios selecionados estão
   * `ATTACHED`. Assim nenhum asset compartilhado antigo é removido enquanto
   * outra tenant ainda está em migração.
   */
  cleanupLegacyAssets?: boolean;
}

export interface DemoReferenceImagesSummary {
  businessId: string;
  /** Referências previstas para o negócio (âncora + cobertura futura). */
  planned: number;
  /** Linhas criadas nesta execução. */
  created: number;
  /** Já existiam no banco — nada lido, nada reenviado. */
  existing: number;
  /**
   * Linhas VIVAS migradas do `public_id` legado (compartilhado por plano)
   * para o `public_id` da própria linha (Opção B).
   */
  migrated: number;
  /**
   * Linhas com `deletedAt` preenchido (apagadas pelo fluxo do produto):
   * puladas de propósito — o seed **não ressuscita**.
   */
  deletedSkipped: number;
  /** Assets legados (public_id compartilhado) detectados antes da migração. */
  legacyCandidates: number;
  /** Assets legados apagados do storage por não terem mais nenhuma linha viva. */
  legacyRemoved: number;
  /** Assets da fixture listados no storage e sem nenhuma linha viva. */
  obsoleteCandidates: number;
  /** Assets da fixture sem linha viva efetivamente apagados do storage. */
  obsoleteRemoved: number;
  /**
   * Linhas cujo asset JÁ estava no storage e foi reutilizado **sem reenviar
   * bytes** (pré-checagem `getPrivateObjectInfo`, ou o provedor respondendo
   * "already exists"). É o que prova "0 uploads novos" num `--refresh` quando
   * os ids de linha se repetem.
   */
  reused: number;
  /** Chamadas reais ao upload do storage (não inclui a pré-checagem). */
  uploadAttempts: number;
  /** Uploads concluídos com sucesso pelo storage. */
  uploads: number;
  /**
   * Linhas previstas que não puderam ser confirmadas como `ATTACHED` (por
   * falha de upload/gravação ou estado inesperado). Enquanto for > 0, a
   * limpeza global dos assets legados fica bloqueada.
   */
  unresolved: number;
  /**
   * `public_id`s legados detectados antes da migração. A limpeza só remove
   * os que ficarem sem NENHUMA linha viva.
   */
  legacyPublicIds: string[];
  /** Assets distintos referenciados pelas linhas do salão ANTES desta execução. */
  assetsBefore: number;
  /** Assets distintos referenciados pelas linhas VIVAS DEPOIS desta execução. */
  assetsAfter: number;
  /** Linhas vivas com status `ATTACHED` depois desta execução. */
  attachedAfter: number;
  /** Puladas (pasta sem imagem compatível, sem âncora, sem storage…). */
  skipped: number;
  /** Falhas de upload/gravação (não abortam o seed). */
  failed: number;
  /** Planejadas em atendimento CONCLUÍDO (âncora). */
  plannedCompleted: number;
  /** Criadas em atendimento CONCLUÍDO. */
  createdCompleted: number;
  /** Já existentes em atendimento CONCLUÍDO. */
  existingCompleted: number;
  /** Planejadas em atendimento FUTURO (CONFIRMED/CHECKED_IN). */
  plannedFuture: number;
  /** Criadas em atendimento FUTURO. */
  createdFuture: number;
  /** Já existentes em atendimento FUTURO. */
  existingFuture: number;
  /** Agendamentos futuros selecionados (cobertura). */
  futureAppointments: number;
  /** Motivos legíveis (pt-BR) — vão para o log do seed. */
  notes: string[];
}

/** Cloudinary devolve "Resource already exists" quando o `public_id` já existe. */
function isAlreadyExistsError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /already exists/iu.test(message);
}

interface PlannedReferenceRow {
  rowId: string;
  publicId: string;
  appointmentId: string;
  plan: DemoReferenceImagePlan;
  scope: "completed" | "future";
}

/**
 * Semeia as imagens de referência de UM negócio: bytes opacos → upload
 * privado → linha `ATTACHED`.
 *
 * Idempotente (checa o banco antes de ler qualquer arquivo) e tolerante a
 * falha (conta `failed` em vez de derrubar o seed — a fase é opcional).
 * Linha com `deletedAt` preenchido **não é ressuscitada**; linha viva com
 * `public_id` legado é migrada para o asset da própria linha e, no fim, os
 * assets legados sem nenhuma linha viva são apagados do storage (Opção B).
 *
 * Cobertura:
 *  · **âncora**: as imagens do negócio em um atendimento CONCLUÍDO recente;
 *  · **futuro**: ~30–40% dos agendamentos `CONFIRMED`/`CHECKED_IN` da janela
 *    (hoje + N dias), com 1..3 referências cada.
 */
export async function seedDemoReferenceImages(
  options: DemoReferenceImagesOptions,
): Promise<DemoReferenceImagesSummary> {
  const { client, storage, business, shopId, examplesDir } = options;
  const summary: DemoReferenceImagesSummary = {
    businessId: business.id,
    planned: 0,
    created: 0,
    existing: 0,
    migrated: 0,
    deletedSkipped: 0,
    legacyCandidates: 0,
    legacyRemoved: 0,
    obsoleteCandidates: 0,
    obsoleteRemoved: 0,
    reused: 0,
    uploadAttempts: 0,
    uploads: 0,
    unresolved: 0,
    legacyPublicIds: [],
    assetsBefore: 0,
    assetsAfter: 0,
    attachedAfter: 0,
    skipped: 0,
    failed: 0,
    plannedCompleted: 0,
    createdCompleted: 0,
    existingCompleted: 0,
    plannedFuture: 0,
    createdFuture: 0,
    existingFuture: 0,
    futureAppointments: 0,
    notes: [],
  };

  const entries = referenceImagePlansFor(business);
  if (entries.length === 0) {
    summary.notes.push("sem imagem de catálogo para o segmento");
    return summary;
  }

  const privateStorage = storage as Partial<DemoReferenceImagesStorage> | null | undefined;
  if (typeof privateStorage?.uploadPrivateBuffer !== "function") {
    summary.skipped += entries.length;
    summary.notes.push("storage sem upload privado (storage local de dev)");
    return summary;
  }
  if (!examplesDir) {
    summary.skipped += entries.length;
    summary.notes.push("diretório de exemplos não informado");
    return summary;
  }
  const directoryExists = await fs
    .stat(examplesDir)
    .then(stat => stat.isDirectory())
    .catch(() => false);
  if (!directoryExists) {
    summary.skipped += entries.length;
    summary.notes.push(`diretório de exemplos inexistente: ${examplesDir}`);
    return summary;
  }

  const shop = await client.barbershop.findUnique({
    where: { id: shopId },
    select: { referenceImagesEnabled: true },
  });
  if (shop && shop.referenceImagesEnabled === false) {
    summary.skipped += entries.length;
    summary.notes.push("dono desligou imagens de referência no salão");
    return summary;
  }

  const now = options.now ?? new Date();
  const today = saoPauloCivilDate(now);

  // ── Ativos legados (migração Opção B) ─────────────────────────────────────
  // O `public_id` passou a derivar da LINHA. Qualquer linha do salão que
  // aponte para um public_id diferente do derivado do próprio id é legado:
  // um asset COMPARTILHADO entre várias linhas (antigo esquema por plano).
  // Guardado ANTES de qualquer mudança — no fim, só os legados sem NENHUMA
  // linha viva são apagados do storage.
  const rowsBefore = await client.appointmentReferenceImage.findMany({
    where: { barbershopId: shopId },
    select: { id: true, publicId: true },
  });
  const legacyPublicIds = [
    ...new Set(
      rowsBefore
        .filter(
          row =>
            !!row.publicId &&
            row.publicId !== referenceImageFixturePublicId(shopId, row.id),
        )
        .map(row => row.publicId as string),
    ),
  ];
  summary.legacyCandidates = legacyPublicIds.length;
  summary.legacyPublicIds = legacyPublicIds;
  summary.assetsBefore = new Set(
    rowsBefore.map(row => row.publicId).filter((id): id is string => !!id),
  ).size;

  // ── Candidatos: concluídos (âncora) e futuros (cobertura) ─────────────────
  const appointmentRows = await client.appointment.findMany({
    where: {
      barbershopId: shopId,
      status: { in: ["COMPLETED", ...DEMO_REFERENCE_IMAGE_FUTURE_STATUSES] },
    },
    select: {
      id: true,
      date: true,
      time: true,
      status: true,
      completedAt: true,
      staffId: true,
    },
  });

  const completedRows = appointmentRows.filter(row => row.status === "COMPLETED");
  const futureRows = filterFutureReferenceCandidates(appointmentRows, {
    today,
    windowDays: options.futureWindowDays,
  });

  const anchorId = pickReferenceImageAppointment(completedRows, { now });
  const futurePlans = selectFutureReferenceAppointments(futureRows, {
    shopId,
    entries,
    coverage: options.futureCoverage,
  });
  summary.futureAppointments = futurePlans.length;

  const plannedRows: PlannedReferenceRow[] = [];

  if (anchorId) {
    // Uma linha por imagem do negócio, todas no mesmo atendimento concluído.
    for (const plan of entries) {
      const rowId = referenceImageFixtureId(shopId, plan.key);
      plannedRows.push({
        rowId,
        // Asset da LINHA (Opção B): `public_id` determinístico por linha.
        publicId: referenceImageFixturePublicId(shopId, rowId),
        appointmentId: anchorId,
        plan,
        scope: "completed",
      });
    }
  } else {
    summary.notes.push("sem atendimento concluído recente para ancorar");
  }

  for (const futurePlan of futurePlans) {
    for (const key of futurePlan.keys) {
      const plan = entries.find(entry => entry.key === key);
      if (!plan) continue;
      const rowId = referenceImageFutureFixtureId(shopId, futurePlan.appointmentId, key);
      plannedRows.push({
        rowId,
        // Asset da LINHA (Opção B): cada agendamento futuro tem o seu asset.
        publicId: referenceImageFixturePublicId(shopId, rowId),
        appointmentId: futurePlan.appointmentId,
        plan,
        scope: "future",
      });
    }
  }

  summary.planned = plannedRows.length;
  summary.plannedCompleted = plannedRows.filter(row => row.scope === "completed").length;
  summary.plannedFuture = plannedRows.filter(row => row.scope === "future").length;
  if (plannedRows.length === 0) {
    summary.skipped += 1;
    return summary;
  }

  // Idempotência pelo banco: linha fixture viva já resolvida, sem ler arquivo.
  // Idempotência pelo banco: a linha fixture é lida SEM o filtro
  // `deletedAt: null` — assim uma linha apagada pelo fluxo do produto é
  // reconhecida e NÃO é ressuscitada (o `upsert` limparia o `deletedAt`).
  // Só linha VIVA cujo `public_id` já é o da própria linha pula leitura e
  // upload (0 uploads numa reexecução).
  const rowIds = plannedRows.map(row => row.rowId);
  const existingRows = await client.appointmentReferenceImage.findMany({
    where: { barbershopId: shopId, id: { in: rowIds } },
    select: { id: true, publicId: true, deletedAt: true },
  });
  const rowsById = new Map(existingRows.map(row => [row.id, row]));
  const isResolved = (planned: PlannedReferenceRow) => {
    const row = rowsById.get(planned.rowId);
    return !!row && !row.deletedAt && row.publicId === planned.publicId;
  };
  summary.existing = plannedRows.filter(isResolved).length;
  summary.existingCompleted = plannedRows.filter(
    row => row.scope === "completed" && isResolved(row),
  ).length;
  summary.existingFuture = plannedRows.filter(
    row => row.scope === "future" && isResolved(row),
  ).length;
  summary.deletedSkipped = plannedRows.filter(
    row => !!rowsById.get(row.rowId)?.deletedAt,
  ).length;
  if (summary.deletedSkipped > 0) {
    summary.notes.push(
      `${summary.deletedSkipped} linha(s) apagada(s) pelo produto — não ressuscitada(s)`,
    );
  }

  // Pendentes: linha ausente (criação) OU linha viva com `public_id` legado
  // (migração para o asset da própria linha). Linha apagada fica de fora.
  const pending = plannedRows.filter(row => {
    const existing = rowsById.get(row.rowId);
    if (!existing) return true;
    return !existing.deletedAt && existing.publicId !== row.publicId;
  });
  /** Linhas puladas de propósito (sem imagem compatível etc.). */
  const skippedRowIds = new Set<string>();

  if (pending.length > 0) {
  // Bytes opacos por arquivo (cache do run): o mesmo arquivo pode alimentar
  // várias linhas — o conteúdo continua NUNCA decodificado.
  const bufferCache = new Map<string, Buffer>();
  const folder = referenceImageFolder(shopId);
  /** Assets já subidos neste run (o `public_id` é por LINHA). */
  const uploadedAssets = new Map<string, DemoReferenceImagesUploadResult>();

  for (const planned of pending) {
    const { plan } = planned;

    let filePath: string | null;
    try {
      filePath = await findDemoReferenceImageFile(path.join(examplesDir, plan.folderName));
    } catch (error) {
      summary.failed += 1;
      summary.notes.push(`${plan.folderName}: falha ao listar (${String(error)})`);
      continue;
    }
    if (!filePath) {
      summary.skipped += 1;
      skippedRowIds.add(planned.rowId);
      summary.notes.push(`${plan.folderName}: nenhuma imagem compatível`);
      continue;
    }

    let buffer = bufferCache.get(filePath);
    if (!buffer) {
      try {
        buffer = await fs.readFile(filePath); // bytes OPACOS — nenhum decode.
      } catch (error) {
        summary.failed += 1;
        summary.notes.push(`${plan.folderName}: falha ao ler (${String(error)})`);
        continue;
      }
      if (buffer.byteLength > REFERENCE_IMAGES_LIMITS.maxBytes) {
        summary.skipped += 1;
        skippedRowIds.add(planned.rowId);
        summary.notes.push(
          `${plan.folderName}: arquivo acima de ${REFERENCE_IMAGES_LIMITS.maxBytes} bytes`,
        );
        continue;
      }
      bufferCache.set(filePath, buffer);
    }

    const extension = path.extname(filePath);
    const format = referenceImageFormat(extension);
    const mimeType = referenceImageMimeType(extension);
    if (!format || !mimeType) {
      summary.skipped += 1;
      skippedRowIds.add(planned.rowId);
      summary.notes.push(`${plan.folderName}: extensão não suportada`);
      continue;
    }

    let uploaded = uploadedAssets.get(planned.publicId);
    if (!uploaded) {
      // Pré-checagem: o asset da própria linha já está no storage? Então
      // REUSA sem enviar byte algum (o `overwrite: false` do provedor nunca
      // substituiria o conteúdo de qualquer forma — verificado no Cloudinary:
      // re-upload devolve o asset existente). O "already exists" do provedor
      // continua tratado como sucesso, caso a pré-checagem não responda.
      const existingAsset =
        typeof privateStorage.getPrivateObjectInfo === "function"
          ? await privateStorage
              .getPrivateObjectInfo(planned.publicId)
              .catch(() => null)
          : null;
      if (existingAsset) {
        summary.reused += 1;
        uploaded = {
          publicId: planned.publicId,
          bytes: existingAsset.bytes ?? buffer.byteLength,
          ...(existingAsset.width === undefined ? {} : { width: existingAsset.width }),
          ...(existingAsset.height === undefined ? {} : { height: existingAsset.height }),
        };
      } else {
        try {
          summary.uploadAttempts += 1;
          uploaded = await privateStorage.uploadPrivateBuffer({
            folder,
            publicId: planned.publicId,
            buffer,
            mimeType,
          });
          summary.uploads += 1;
        } catch (error) {
          if (!isAlreadyExistsError(error)) {
            summary.failed += 1;
            summary.notes.push(`${plan.folderName}: upload falhou (${String(error)})`);
            continue;
          }
          // Asset já estava no storage (reexecução/refresh): REUSO — sem reenvio.
          // As dimensões vêm do provedor quando ele consegue responder.
          summary.reused += 1;
          uploaded = { publicId: planned.publicId, bytes: buffer.byteLength };
          if (typeof privateStorage.getPrivateObjectInfo === "function") {
            const info = await privateStorage
              .getPrivateObjectInfo(planned.publicId)
              .catch(() => null);
            if (info) {
              uploaded = {
                publicId: planned.publicId,
                bytes: info.bytes ?? buffer.byteLength,
                ...(info.width === undefined ? {} : { width: info.width }),
                ...(info.height === undefined ? {} : { height: info.height }),
              };
            }
          }
        }
      }
      uploadedAssets.set(planned.publicId, uploaded);
    }

    const existingRow = rowsById.get(planned.rowId);

    try {
      const writeKind = await client.$transaction(async tx => {
        await tx.$executeRaw`SELECT set_config('app.current_barbershop_id', ${shopId}, TRUE)`;
        if (existingRow) {
          // Migração Opção B: linha VIVA com `public_id` legado (compartilhado
          // por plano) → aponta para o asset da própria linha. `deletedAt` não
          // é tocado (a linha já é viva) e o asset legado só é removido depois,
          // na confirmação final.
          await tx.appointmentReferenceImage.update({
            where: { id: planned.rowId },
            data: {
              publicId: planned.publicId,
              caption: plan.caption,
              width: uploaded.width ?? 0,
              height: uploaded.height ?? 0,
              bytes: uploaded.bytes ?? buffer.byteLength,
              format,
              status: "ATTACHED",
              uploadSessionId: null,
              uploadPhone: null,
              uploadTokenHash: null,
              expiresAt: null,
            },
          });
          return "migrated" as const;
        }
        await tx.appointmentReferenceImage.upsert({
          where: { id: planned.rowId },
          create: {
            id: planned.rowId,
            appointmentId: planned.appointmentId,
            barbershopId: shopId,
            publicId: planned.publicId,
            caption: plan.caption,
            // Da RESPOSTA do provedor; 0 quando ele não devolve dimensões.
            width: uploaded.width ?? 0,
            height: uploaded.height ?? 0,
            bytes: uploaded.bytes ?? buffer.byteLength,
            format,
            status: "ATTACHED",
            uploadedBy: "PUBLIC",
            uploadSessionId: null,
            uploadPhone: null,
            uploadTokenHash: null,
            expiresAt: null,
            deletedAt: null,
          },
          update: {
            appointmentId: planned.appointmentId,
            publicId: planned.publicId,
            caption: plan.caption,
            width: uploaded.width ?? 0,
            height: uploaded.height ?? 0,
            bytes: uploaded.bytes ?? buffer.byteLength,
            format,
            status: "ATTACHED",
            uploadSessionId: null,
            uploadPhone: null,
            uploadTokenHash: null,
            expiresAt: null,
            deletedAt: null,
          },
        });
        return "created" as const;
      });
      if (writeKind === "migrated") {
        summary.migrated += 1;
        summary.notes.push(`${plan.folderName}: linha migrada para asset próprio`);
      } else {
        summary.created += 1;
        if (planned.scope === "completed") summary.createdCompleted += 1;
        else summary.createdFuture += 1;
      }
    } catch (error) {
      summary.failed += 1;
      summary.notes.push(`${plan.folderName}: gravação falhou (${String(error)})`);
    }
  }
  } // if (pending.length > 0)

  // ── Confirmação das linhas novas (Opção B) ────────────────────────────────
  // A remoção dos legados é uma SEGUNDA fase: primeiro todas as linhas
  // previstas precisam estar vivas, `ATTACHED` e apontando para o asset da
  // própria linha. O seed do showcase adia esta limpeza por tenant e a
  // executa globalmente, depois que todos os negócios selecionados terminaram.
  const rowsAfter = await client.appointmentReferenceImage.findMany({
    where: { barbershopId: shopId, id: { in: rowIds } },
    select: { id: true, publicId: true, status: true, deletedAt: true },
  });
  const rowsAfterById = new Map(rowsAfter.map(row => [row.id, row]));
  const unresolved = plannedRows.filter(planned => {
    if (skippedRowIds.has(planned.rowId)) return false; // pulada de propósito
    const row = rowsAfterById.get(planned.rowId);
    if (!row) return true;
    // Apagada pelo fluxo do produto: não ressuscita e não trava a limpeza.
    if (row.deletedAt) return false;
    return row.publicId !== planned.publicId || row.status !== "ATTACHED";
  });
  summary.unresolved = unresolved.length;

  const liveRows = await client.appointmentReferenceImage.findMany({
    where: { barbershopId: shopId, deletedAt: null },
    select: { publicId: true, status: true },
  });
  const livePublicIds = new Set(
    liveRows.map(row => row.publicId).filter((id): id is string => !!id),
  );
  summary.assetsAfter = livePublicIds.size;
  summary.attachedAfter = liveRows.filter(row => row.status === "ATTACHED").length;

  if (legacyPublicIds.length === 0) return summary;
  if (unresolved.length > 0) {
    summary.notes.push(
      `limpeza de assets legados adiada (${unresolved.length} linha(s) pendente(s))`,
    );
    return summary;
  }
  if (options.cleanupLegacyAssets === false) {
    return summary;
  }

  await cleanupDemoReferenceImageLegacyAssets(client, privateStorage, [
    { shopId, summary },
  ]);
  return summary;
}

export interface DemoReferenceImagesLegacyCandidate {
  shopId: string;
  summary: DemoReferenceImagesSummary;
}

export interface DemoReferenceImagesLegacyCleanupResult {
  /** Total de assets removidos (legados + obsoletos sem linha viva). */
  removed: number;
  /** Assets legados efetivamente removidos do storage. */
  legacyRemoved: number;
  /** Assets da fixture sem linha viva efetivamente removidos do storage. */
  obsoleteRemoved: number;
  /** Assets legados mantidos porque ainda têm alguma linha viva. */
  retained: number;
  /** Negócios cujas linhas impedeiam a confirmação global. */
  blockedBy: string[];
  /** Motivos legíveis (pt-BR). */
  notes: string[];
}

/**
 * Segunda fase da migração Opção B: remove assets legados sem NENHUMA linha
 * viva, mas somente depois que TODAS as linhas novas de TODOS os negócios
 * candidatos foram confirmadas como `ATTACHED`.
 *
 * Se qualquer negócio tiver uma linha pendente, a limpeza é adiada por
 * inteiro — não há remoção parcial que possa deixar outra tenant sem asset.
 */
export async function cleanupDemoReferenceImageLegacyAssets(
  client: DemoReferenceImagesClient,
  storage: unknown,
  candidates: readonly DemoReferenceImagesLegacyCandidate[],
): Promise<DemoReferenceImagesLegacyCleanupResult> {
  const result: DemoReferenceImagesLegacyCleanupResult = {
    removed: 0,
    legacyRemoved: 0,
    obsoleteRemoved: 0,
    retained: 0,
    blockedBy: [],
    notes: [],
  };
  if (candidates.length === 0) return result;

  result.blockedBy = candidates
    .filter(candidate => candidate.summary.unresolved > 0)
    .map(candidate => candidate.summary.businessId);
  if (result.blockedBy.length > 0) {
    result.notes.push(
      `limpeza global adiada: ${result.blockedBy.join(", ")} ainda tem(êm) linha(s) pendente(s)`,
    );
    return result;
  }

  const privateStorage = storage as Partial<DemoReferenceImagesStorage> | null | undefined;
  if (typeof privateStorage?.deletePrivateObject !== "function") {
    result.notes.push("storage sem delete privado (assets legados mantidos)");
    for (const candidate of candidates) {
      candidate.summary.notes.push("storage sem delete privado (assets legados mantidos)");
    }
    return result;
  }

  const legacyPublicIds = [
    ...new Set(candidates.flatMap(candidate => candidate.summary.legacyPublicIds)),
  ];
  const legacySet = new Set(legacyPublicIds);

  // Reconcilia o storage com as linhas vivas. O refresh pode trocar o id de
  // uma linha futura: o asset do id anterior fica obsoleto mesmo sem existir
  // uma linha "legada" no banco. Por isso listamos apenas o namespace
  // exclusivo da fixture (`d1a0b030-`) — referências do produto no mesmo
  // tenant nunca entram no alcance da limpeza.
  const listedByShop = new Map<string, string[]>();
  if (typeof privateStorage.listPrivateObjectIds === "function") {
    for (const candidate of candidates) {
      const prefix = demoReferenceImageFixturePrefix(candidate.shopId);
      try {
        const ids = await privateStorage.listPrivateObjectIds(prefix);
        listedByShop.set(
          candidate.shopId,
          ids.filter(id => id.startsWith(prefix)),
        );
      } catch (error) {
        result.notes.push(
          `falha ao listar assets da fixture (${candidate.shopId}): ${String(error)}`,
        );
        candidate.summary.notes.push(
          `falha ao listar assets da fixture: ${String(error)}`,
        );
      }
    }
  } else {
    result.notes.push("storage sem listagem privada (reconciliação de obsoletos indisponível)");
  }

  const listedPublicIds = [...new Set([...listedByShop.values()].flat())];
  const allCandidatePublicIds = [...new Set([...legacyPublicIds, ...listedPublicIds])];
  if (allCandidatePublicIds.length === 0) return result;

  // A checagem de "sem NENHUMA linha viva" é GLOBAL por `public_id`: um
  // asset só sai do storage quando nenhuma linha — nem de outro tenant
  // selecionado ou não — o referencia. A query é somente de leitura; a
  // remoção continua restrita aos IDs da fixture demo.
  const liveRows = await client.appointmentReferenceImage.findMany({
    where: { publicId: { in: allCandidatePublicIds }, deletedAt: null },
    select: { publicId: true },
  });
  const livePublicIds = new Set(
    liveRows.map(row => row.publicId).filter((id): id is string => !!id),
  );

  // 1) Legados do esquema antigo: só saem sem nenhuma linha viva.
  for (const legacy of legacyPublicIds) {
    if (livePublicIds.has(legacy)) {
      // A âncora pode continuar usando o asset antigo: ele já é 1:1 com a
      // própria linha e, portanto, não é mais compartilhado.
      result.retained += 1;
      continue;
    }
    try {
      await privateStorage.deletePrivateObject(legacy);
      result.removed += 1;
      result.legacyRemoved += 1;
      for (const candidate of candidates) {
        if (!candidate.summary.legacyPublicIds.includes(legacy)) continue;
        candidate.summary.legacyRemoved += 1;
      }
    } catch (error) {
      result.notes.push(`falha ao apagar asset legado (${String(error)})`);
      for (const candidate of candidates) {
        if (candidate.summary.legacyPublicIds.includes(legacy)) {
          candidate.summary.notes.push(`falha ao apagar asset legado (${String(error)})`);
        }
      }
    }
  }

  // 2) Assets da fixture cujo id de linha saiu da agenda: são obsoletos
  // quando não há nenhuma linha viva que os referencie.
  for (const [shopId, ids] of listedByShop) {
    const candidate = candidates.find(item => item.shopId === shopId);
    const stale = ids.filter(id => !legacySet.has(id) && !livePublicIds.has(id));
    if (candidate) candidate.summary.obsoleteCandidates += stale.length;
    for (const obsolete of stale) {
      try {
        await privateStorage.deletePrivateObject(obsolete);
        result.removed += 1;
        result.obsoleteRemoved += 1;
        if (candidate) candidate.summary.obsoleteRemoved += 1;
      } catch (error) {
        result.notes.push(`falha ao apagar asset obsoleto (${String(error)})`);
        if (candidate) {
          candidate.summary.notes.push(`falha ao apagar asset obsoleto (${String(error)})`);
        }
      }
    }
  }

  if (result.legacyRemoved > 0) {
    result.notes.push(
      `${result.legacyRemoved} asset(s) legado(s) apagado(s) do storage`,
    );
    for (const candidate of candidates) {
      if (candidate.summary.legacyRemoved > 0) {
        candidate.summary.notes.push(
          `${candidate.summary.legacyRemoved} asset(s) legado(s) apagado(s) do storage`,
        );
      }
    }
  }
  if (result.obsoleteRemoved > 0) {
    result.notes.push(
      `${result.obsoleteRemoved} asset(s) obsoleto(s) apagado(s) do storage`,
    );
    for (const candidate of candidates) {
      if (candidate.summary.obsoleteRemoved > 0) {
        candidate.summary.notes.push(
          `${candidate.summary.obsoleteRemoved} asset(s) obsoleto(s) apagado(s) do storage`,
        );
      }
    }
  }
  return result;
}
