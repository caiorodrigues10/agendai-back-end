import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { BusinessSegment, Prisma, PrismaClient } from "@prisma/client";
import { IHashProvider } from "@/shared/container/providers/HashProvider/IHashProvider";
import type { IStorageProvider } from "@/shared/container/providers/StorageProvider/IStorageProvider";
import type { IPrivateImageStorage } from "@/shared/container/providers/StorageProvider/IPrivateImageStorage";
import { PAGE_THEME_DEFAULTS } from "@/modules/barbershops/utils/pageThemeDefaults";
import {
  COVER_IMAGE_SPEC,
  LOGO_IMAGE_SPEC,
  POST_MEDIA_MAX_BYTES,
  imageSpecFolder,
  imageSpecPublicId,
} from "@/shared/constants/imageSpecs";
import { getSegmentConfig } from "@/shared/segments";
import { BARBERSHOP_SERVICE_IMAGES } from "@/modules/services/serviceDefaultImages";
import { seedBarbershopDefaults } from "@/shared/utils/seedBarbershopDefaults";
import { looksLikeProductionEnvironment } from "@/shared/utils/productionEnvironment";
import {
  addDaysToCivilDate,
  civilDateToUtcDate,
  civilDateWeekday,
  saoPauloCivilDate,
  saoPauloCivilTime,
  startOfCivilMonth,
  timeToMinutes,
} from "@/shared/utils/demoShowcaseHelpers";
import {
  buildDemoProductsForMediaMatching,
  demoAgendaPresentation,
  demoShowcaseDaySchedule,
  demoProductId,
  demoShowcaseProductCategoriesForScope,
  seedDemoShowcaseDensity,
} from "@/shared/utils/demoShowcaseDensity";
import {
  DEMO_MEDIA_GALLERY_MAX_PHOTOS,
  DEMO_MEDIA_NAMESPACE,
  DEMO_MEDIA_PHOTO_PUBLIC_ID_PREFIX,
  DEMO_MEDIA_PRODUCT_PUBLIC_ID_PREFIX,
  DEMO_MEDIA_PRODUCT_UUID_PREFIX,
  demoMediaGalleryPostUuid,
  demoMediaInventoryErrors,
  demoMediaInventoryReport,
  demoMediaPhotoPublicId,
  demoMediaPostMediaUuid,
  demoMediaProductFixturePublicId,
  demoMediaProductPublicId,
  demoMediaProductSegments,
  demoMediaPublicIdFromUrl,
  inventoryDemoMedia,
  isDemoMediaFixtureAsset,
  isDemoMediaGalleryFixtureRow,
  loadDemoMediaFiles,
  planDemoMedia,
  processDemoMediaPostImage,
  processDemoMediaProductImage,
  type DemoMediaFiles,
  type DemoMediaInventory,
  type DemoMediaPlan,
} from "@/shared/utils/demoShowcaseMedia";
import { seedDemoShowcaseFiscal } from "@/shared/utils/demoShowcaseFiscal";
import { seedDemoShowcaseOffers } from "@/shared/utils/demoShowcaseOffers";
import {
  cleanupDemoReferenceImageLegacyAssets,
  compareDemoFixtureAssets,
  demoReferenceImageFixturePrefix,
  referenceImagePlansFor,
  seedDemoReferenceImages,
  type DemoReferenceImagesLegacyCandidate,
  type DemoReferenceImagesStorage,
} from "@/shared/utils/demoShowcaseReferenceImages";
// Reexporta os helpers de data para manter a API pública deste módulo (spec).
export { addDaysToCivilDate, civilDateToUtcDate, saoPauloCivilDate } from "@/shared/utils/demoShowcaseHelpers";
import {
  DemoShowcaseAssetReport,
  DemoShowcaseManifest,
  DemoShowcaseManifestBusiness,
  DEMO_SHOWCASE_BUSINESS_COUNT,
  DEMO_SHOWCASE_COVER_OVERLAY,
  DEMO_SHOWCASE_SEGMENTS_WITHOUT_IMAGES,
  demoShowcaseFingerprint,
} from "@/shared/utils/demoShowcaseAssets";

type AnyClient = PrismaClient;

const UUID_NAMESPACES = {
  shop: "d1a0b001",
  owner: "d1a0b002",
  staff: "d1a0b003",
  client: "d1a0b004",
  category: "d1a0b005",
  service: "d1a0b006",
  appointment: "d1a0b007",
  staffService: "d1a0b008",
  feedPost: "d1a0b009",
  showcaseEntry: "d1a0b00a",
  plan: "d1a0b023",
  subscription: "d1a0b024",
} as const;

/**
 * Nomes comerciais exibidos (sem marcação de demo). A marcação interna do
 * fixture vive no `id` do manifest/UUIDs determinísticos — é o que `--list`
 * e `--purge` usam para identificar os tenants.
 */
const DEMO_DISPLAY_NAMES: Record<string, string> = {
  barbearia: "Barbearia Navalha de Ouro",
  cilios: "Estúdio Cílios Aurora",
  manicure: "Studio Bella Nails",
  maquiagem: "Paetê Makeup Studio",
  spa: "Spa Sereno",
  petshop: "Patinhas Banho e Tosa",
  fisioterapia: "Movimento Fisioterapia",
  nutricao: "Nutrição Vital",
  psicologia: "Psicologia Horizonte",
  lavajato: "Brilho Lava Jato",
  mecanica: "Auto Center Aurora",
  fotografia: "Lume Fotografia",
  tatuagem: "Tinta & Arte Studio",
  diarista: "Casa Organizada",
  domiciliar: "Mãos Que Ajudam",
  advocacia: "Advocacia Horizonte",
};

const BUSINESS_LOCATIONS: Record<
  string,
  { address: string; city: string; latitude: number; longitude: number }
> = {
  barbearia: { address: "Av. Brigadeiro Faria Lima, 1.284 — Bela Vista", city: "São Paulo", latitude: -23.5613, longitude: -46.6565 },
  cilios: { address: "Rua Francisco Glicério, 742 — Cambuí", city: "Campinas", latitude: -22.8932, longitude: -47.0608 },
  manicure: { address: "Av. Industrial, 1.510 — Parque Industrial", city: "Santo André", latitude: -23.6612, longitude: -46.4137 },
  maquiagem: { address: "Rua Haddock Lobo, 156 — Jardins", city: "Rio de Janeiro", latitude: -22.9572, longitude: -43.1654 },
  spa: { address: "Av. Afonso Pena, 1.220 — Savassi", city: "Belo Horizonte", latitude: -19.9218, longitude: -43.9384 },
  petshop: { address: "Alameda Dr. Carlos de Carvalho, 655 — Batel", city: "Curitiba", latitude: -25.4284, longitude: -49.2733 },
  fisioterapia: { address: "Rua Haddock Lobo, 1.312 — Jardins", city: "São Paulo", latitude: -23.5641, longitude: -46.6672 },
  nutricao: { address: "SCS Quadra 2, Bloco C, Sala 814 — Asa Sul", city: "Brasília", latitude: -15.7942, longitude: -47.8822 },
  psicologia: { address: "Av. Mariland, 1.001 — Bom Sucesso", city: "Porto Alegre", latitude: -30.0352, longitude: -51.1167 },
  lavajato: { address: "Av. Kennedy, 428 — Parque Industrial", city: "São Bernardo do Campo", latitude: -23.6921, longitude: -46.5928 },
  mecanica: { address: "Av. Monteiro Lobato, 1.120 — Jardim Modell", city: "Guarulhos", latitude: -23.4567, longitude: -46.4748 },
  fotografia: { address: "Rua Harmonia, 428 — Vila Madalena", city: "São Paulo", latitude: -23.5521, longitude: -46.6902 },
  tatuagem: { address: "Av. Visconde do Rio Branco, 512 — Centro", city: "Niterói", latitude: -22.8832, longitude: -43.1234 },
  diarista: { address: "Av. Casa Verde, 986 — Casa Verde", city: "Diadema", latitude: -23.6908, longitude: -46.5936 },
  domiciliar: { address: "Av. dos Autonomistas, 1.570 — Centro", city: "Osasco", latitude: -23.5325, longitude: -46.7912 },
  advocacia: { address: "Av. Brigadeiro Faria Lima, 3.477 — Itaim Bibi", city: "São Paulo", latitude: -23.5789, longitude: -46.6858 },
};

const BUSINESS_PEOPLE: Record<string, { owner: string; staff: [string, string] }> = {
  barbearia: { owner: "Rafael Monteiro", staff: ["Lucas Prado", "Caio Nogueira"] },
  cilios: { owner: "Mariana Farias", staff: ["Bianca Torres", "Isabela Duarte"] },
  manicure: { owner: "Camila Rezende", staff: ["Larissa Moraes", "Patrícia Campos"] },
  maquiagem: { owner: "Juliana Rocha", staff: ["Letícia Amaral", "Aline Peixoto"] },
  spa: { owner: "Renata Siqueira", staff: ["Carolina Paes", "Tatiane Moreira"] },
  petshop: { owner: "Gustavo Pimentel", staff: ["Fernanda Lopes", "Thiago Maciel"] },
  fisioterapia: { owner: "Helena Vasques", staff: ["Rodrigo Teles", "Bruna Meireles"] },
  nutricao: { owner: "Eduardo Sampaio", staff: ["Aline Moreira", "Fábio Bertoldo"] },
  psicologia: { owner: "Sofia Cavalcanti", staff: ["Marina Bezerra", "Bruno Salgado"] },
  lavajato: { owner: "Anderson Teixeira", staff: ["Vinícius Ramos", "Tiago Moreira"] },
  mecanica: { owner: "Ricardo Bastos", staff: ["Diego Antunes", "Felipe MOURA"] },
  fotografia: { owner: "Natália Furtado", staff: ["Leandro Vilela", "Priscila Gama"] },
  tatuagem: { owner: "Diego Salles", staff: ["Alex Moura", "Renata Leal"] },
  diarista: { owner: "Vanessa Freire", staff: ["Márcia Fontes", "Simone Barros"] },
  domiciliar: { owner: "Patrícia Nunes", staff: ["Sueli Martins", "Joana Pires"] },
  advocacia: { owner: "Henrique Meade", staff: ["Clara Buchanan", "Miguel Sarmento"] },
};

/** Nomes legíveis por negócio; todos fictícios e estáveis. */
function peopleForBusiness(businessId: string): { owner: string; staff: [string, string] } {
  return (
    BUSINESS_PEOPLE[businessId] ?? {
      owner: "Responsável Demonstração",
      staff: ["Profissional Demonstração", "Atendente Demonstração"],
    }
  );
}

const ZERO_PRICE_FALLBACK: Partial<Record<BusinessSegment, number>> = {
  MAKEUP_STUDIO: 180,
  PHYSIOTHERAPY: 140,
  NUTRITION: 160,
  PSYCHOTHERAPY: 170,
  CAR_WASH: 80,
  AUTO_REPAIR: 190,
  PHOTO_STUDIO: 240,
  TATTOO_PIERCING: 220,
  HOME_SERVICES: 160,
  LAW_FIRM: 250,
};

const ADDITIONAL_DEMO_SERVICES: Partial<
  Record<BusinessSegment, Array<{ name: string; price: number; avgTimeMinutes: number; icon: string }>>
> = {
  LASH_BROW_STUDIO: [
    { name: "Reforço de cílios", price: 90, avgTimeMinutes: 60, icon: "eye" },
    { name: "Henna de sobrancelha", price: 65, avgTimeMinutes: 40, icon: "sparkles" },
    { name: "Laminação de cílios", price: 130, avgTimeMinutes: 70, icon: "eye" },
    { name: "Design com linha", price: 55, avgTimeMinutes: 30, icon: "sparkles" },
  ],
  SPA: [
    { name: "Massagem com pedras quentes", price: 190, avgTimeMinutes: 75, icon: "heart" },
    { name: "Banho aromático", price: 95, avgTimeMinutes: 45, icon: "droplets" },
    { name: "Ritual de relaxamento", price: 220, avgTimeMinutes: 90, icon: "sparkles" },
    { name: "Massagem desportiva", price: 175, avgTimeMinutes: 60, icon: "heart" },
    { name: "Reflexologia podal", price: 110, avgTimeMinutes: 45, icon: "heart" },
  ],
  PSYCHOTHERAPY: [
    { name: "Avaliação inicial", price: 180, avgTimeMinutes: 60, icon: "clipboard" },
    { name: "Terapia de casal", price: 240, avgTimeMinutes: 80, icon: "heart" },
    { name: "Acompanhamento mensal", price: 170, avgTimeMinutes: 50, icon: "calendar" },
    { name: "Sessão online", price: 160, avgTimeMinutes: 50, icon: "video" },
    { name: "Orientação breve", price: 150, avgTimeMinutes: 40, icon: "clipboard" },
  ],
  HOME_SERVICES: [
    { name: "Limpeza profunda", price: 220, avgTimeMinutes: 300, icon: "home" },
    { name: "Organização de ambientes", price: 180, avgTimeMinutes: 180, icon: "package" },
    { name: "Manutenção residencial", price: 150, avgTimeMinutes: 90, icon: "wrench" },
    { name: "Atendimento personalizado", price: 120, avgTimeMinutes: 60, icon: "user" },
    { name: "Consultoria de organização", price: 90, avgTimeMinutes: 45, icon: "package" },
  ],
  LAW_FIRM: [
    { name: "Análise documental", price: 180, avgTimeMinutes: 45, icon: "clipboard" },
    { name: "Reunião de estratégia", price: 280, avgTimeMinutes: 60, icon: "calendar" },
    { name: "Retorno jurídico", price: 200, avgTimeMinutes: 40, icon: "user" },
    { name: "Consulta por vídeo", price: 230, avgTimeMinutes: 50, icon: "video" },
  ],
  PHYSIOTHERAPY: [
    { name: "Reeducação postural", price: 120, avgTimeMinutes: 45, icon: "heart" },
    { name: "Terapia manual", price: 150, avgTimeMinutes: 50, icon: "sparkles" },
    { name: "Avaliação postural", price: 100, avgTimeMinutes: 35, icon: "clipboard" },
    { name: "Sessão domiciliar", price: 170, avgTimeMinutes: 60, icon: "home" },
  ],
  NUTRITION: [
    { name: "Avaliação antropométrica", price: 120, avgTimeMinutes: 40, icon: "clipboard" },
    { name: "Plano alimentar", price: 180, avgTimeMinutes: 50, icon: "calendar" },
    { name: "Consulta online", price: 150, avgTimeMinutes: 45, icon: "video" },
    { name: "Reavaliação", price: 130, avgTimeMinutes: 30, icon: "heart" },
  ],
  MAKEUP_STUDIO: [
    { name: "Maquiagem para evento", price: 160, avgTimeMinutes: 75, icon: "palette" },
    { name: "Prova de maquiagem", price: 90, avgTimeMinutes: 45, icon: "sparkles" },
    { name: "Penteado social", price: 130, avgTimeMinutes: 60, icon: "scissors" },
    { name: "Curso de maquiagem", price: 280, avgTimeMinutes: 180, icon: "user" },
  ],
  CAR_WASH: [
    { name: "Lavagem externa", price: 55, avgTimeMinutes: 35, icon: "droplets" },
    { name: "Higienização interna", price: 120, avgTimeMinutes: 60, icon: "sparkles" },
    { name: "Polimento", price: 160, avgTimeMinutes: 90, icon: "palette" },
    { name: "Impermeabilização", price: 140, avgTimeMinutes: 75, icon: "droplets" },
  ],
  AUTO_REPAIR: [
    { name: "Diagnóstico eletrônico", price: 150, avgTimeMinutes: 60, icon: "wrench" },
    { name: "Troca de pastilhas", price: 130, avgTimeMinutes: 50, icon: "clipboard" },
    { name: "Suspensão", price: 260, avgTimeMinutes: 120, icon: "wrench" },
    { name: "Freios", price: 190, avgTimeMinutes: 90, icon: "sparkles" },
  ],
  PHOTO_STUDIO: [
    { name: "Retrato profissional", price: 180, avgTimeMinutes: 60, icon: "camera" },
    { name: "Ensaio externo", price: 320, avgTimeMinutes: 150, icon: "star" },
    { name: "Tratamento de imagem", price: 120, avgTimeMinutes: 60, icon: "palette" },
    { name: "Evento corporativo", price: 450, avgTimeMinutes: 240, icon: "briefcase" },
  ],
  TATTOO_PIERCING: [
    { name: "Prova de desenho", price: 80, avgTimeMinutes: 45, icon: "penTool" },
    { name: "Pequena tatuagem", price: 180, avgTimeMinutes: 90, icon: "penTool" },
    { name: "Rejuvenescimento", price: 150, avgTimeMinutes: 75, icon: "sparkles" },
    { name: "Troca de piercing", price: 50, avgTimeMinutes: 20, icon: "sparkles" },
  ],
  PETSHOP: [
    { name: "Hidratação de patas", price: 30, avgTimeMinutes: 20, icon: "heart" },
    { name: "Corte de pelos", price: 75, avgTimeMinutes: 55, icon: "scissors" },
    { name: "Perfumaria pet", price: 35, avgTimeMinutes: 20, icon: "sparkles" },
    { name: "Banho antipulgas", price: 95, avgTimeMinutes: 60, icon: "droplets" },
  ],
  BARBERSHOP: [
    { name: "Corte degradê", price: 55, avgTimeMinutes: 40, icon: "scissors" },
    { name: "Barba terapia", price: 45, avgTimeMinutes: 30, icon: "user" },
    { name: "Corte infantil", price: 40, avgTimeMinutes: 30, icon: "scissors" },
    { name: "Combo completo", price: 75, avgTimeMinutes: 55, icon: "sparkles" },
  ],
};

export interface DemoShowcaseSeedOptions {
  client: AnyClient;
  hashProvider: IHashProvider;
  storage: IStorageProvider;
  manifest: DemoShowcaseManifest;
  password?: string;
  /**
   * Filtra quais negócios do manifest são processados (id do manifest OU
   * segmento, sem diferenciar maiúsculas). A validação de "exatamente 16"
   * continua valendo sobre o manifest COMPLETO; o filtro é aplicado depois.
   */
  only?: string[];
  /**
   * Reancora somente agenda/dados voláteis na data atual. Não apaga nem
   * reenvia imagens; preserva clientes, serviços e histórico já gravados.
   */
  refresh?: boolean;
  /**
   * Diretório com as imagens de referência (`exemplos/`). `null`/ausente
   * desliga a fase (nada é lido nem enviado).
   *
   * A fase roda **também no `--refresh`**: o refresh apaga os agendamentos
   * futuros (CASCADE apaga as linhas) e a passada recria as linhas no banco.
   * Quando o id da linha se repete, o asset existente é REUTILIZADO
   * (`public_id` determinístico + "already exists" tratado como sucesso) —
   * nenhum reenvio. Slots futuros com ids novos recebem assets próprios.
   */
  examplesDir?: string | null;
  /**
   * Diretório da fase de MÍDIA (`postsbusinesscategories/`). `null`/ausente
   * desliga a fase: nada é lido, processado nem enviado.
   *
   * A fase roda **também no `--refresh`**: o plano é idêntico e só o que
   * falta é enviado (produto sem `imageUrl`, `PostMedia`/`feedPost` inexistente)
   * — a segunda execução não reenvia nada.
   */
  mediaDir?: string | null;
  /** Onde gravar as cópias WebP processadas (`tmp/demo-showcase-images/`). */
  mediaOutputDirectory?: string | null;
}

export interface DemoShowcaseBusinessCounts {
  serviceCount: number;
  professionalCount: number;
  clientCount: number;
  appointmentCount: number;
  appointmentsByStatus: Record<string, number>;
  appointmentsToday: number;
  appointmentsTomorrow: number;
  todayIsOpen: boolean;
  tomorrowIsOpen: boolean;
  reviewCount: number;
  ledgerCount: number;
  commissionCount: number;
  productCount: number;
  expenseCount: number;
  queueCount: number;
  goalCount: number;
  retailSaleCount: number;
  retailSaleLineCount: number;
  stockMovementCount: number;
  fiadoCount: number;
  fiadoPaymentCount: number;
  crmFinancialEventCount: number;
  reviewInvitationCount: number;
  paymentCount: number;
  dailyCloseoutCount: number;
  trafficVisits30d: number;
  revenueCurrentMonth: number;
  revenuePreviousMonth: number;
  overlapCount: number;
  showcaseCount: number;
  comboCount: number;
  promotionCount: number;
  referenceImageCount: number;
  /** Referências em atendimento CONCLUÍDO (âncora). */
  referenceImageCompletedCount: number;
  /** Referências em atendimento FUTURO (CONFIRMED/CHECKED_IN). */
  referenceImageFutureCount: number;
  /** Notas fiscais de serviço (NFS-e) do tenant. */
  taxInvoiceCount: number;
  /** Notas por status fiscal (AUTHORIZED/PENDING/…). */
  taxInvoicesByStatus: Record<string, number>;
}

export interface DemoShowcaseSeedBusinessReport extends DemoShowcaseBusinessCounts {
  id: string;
  name: string;
  segment: BusinessSegment;
  shopId: string;
  logoUrl: string;
  logoPublicId: string;
  coverUrl: string;
  coverPublicId: string;
  confirmar: boolean;
}

export interface DemoShowcaseSeedReport {
  businesses: DemoShowcaseSeedBusinessReport[];
  guessedAssets: Array<{ id: string; name: string }>;
  ignoredExtras: Array<{ id: string; files: string[] }>;
  storageProvider: string;
}

export interface DemoShowcaseUploadResult {
  logoUrl: string;
  logoPublicId: string;
  coverUrl: string;
  coverPublicId: string;
  coverWidth: number;
  coverHeight: number;
  /** Foto de perfil da dona (só o estúdio de unhas). */
  avatarUrl?: string;
}

export type DemoShowcasePrivateScreen =
  | "agenda"
  | "crm"
  | "caixa"
  | "estoque"
  | "vendas"
  | "metas";

export interface DemoShowcasePrivateScreenResult {
  screen: DemoShowcasePrivateScreen;
  status: number | null;
  itemCount: number | null;
  applicable: boolean;
}

export interface DemoShowcaseVerificationReport extends DemoShowcaseBusinessCounts {
  id: string;
  name: string;
  segment: BusinessSegment;
  confirmar: boolean;
  approvalStatus: string;
  logoUrl: string;
  coverUrl: string;
  logoHead: { status: number; contentType: string };
  coverHead: { status: number; contentType: string };
  privateScreens: DemoShowcasePrivateScreenResult[];
  liveDate: string;
  fullDate: string;
}

type Tx = Prisma.TransactionClient;

export function demoShowcaseUuid(namespace: string, key: string): string {
  if (!/^[0-9a-f]{8}$/u.test(namespace)) {
    throw new Error(`Namespace de UUID inválido: ${namespace}`);
  }
  const hash = demoShowcaseFingerprint(key);
  return `${namespace}-5000-4000-8000-${hash.slice(0, 12)}`;
}

function shopIdFor(business: DemoShowcaseManifestBusiness): string {
  return demoShowcaseUuid(UUID_NAMESPACES.shop, `demo-showcase:shop:${business.id}`);
}

function ownerIdFor(business: DemoShowcaseManifestBusiness): string {
  return demoShowcaseUuid(UUID_NAMESPACES.owner, `demo-showcase:owner:${business.id}`);
}

function staffIdFor(business: DemoShowcaseManifestBusiness, index: number): string {
  return demoShowcaseUuid(UUID_NAMESPACES.staff, `demo-showcase:staff:${business.id}:${index}`);
}

function categoryIdFor(business: DemoShowcaseManifestBusiness, name: string): string {
  return demoShowcaseUuid(UUID_NAMESPACES.category, `demo-showcase:category:${business.id}:${name}`);
}

function serviceIdFor(business: DemoShowcaseManifestBusiness, name: string): string {
  return demoShowcaseUuid(UUID_NAMESPACES.service, `demo-showcase:service:${business.id}:${name}`);
}

function staffServiceIdFor(
  business: DemoShowcaseManifestBusiness,
  staffIndex: number,
  serviceName: string,
): string {
  return demoShowcaseUuid(
    UUID_NAMESPACES.staffService,
    `demo-showcase:staff-service:${business.id}:${staffIndex}:${serviceName}`,
  );
}

/** Post de capa do tenant — preservado e separado dos posts da galeria. */
export function demoShowcaseCoverPostId(business: DemoShowcaseManifestBusiness): string {
  return demoShowcaseUuid(UUID_NAMESPACES.feedPost, `demo-showcase:post:${business.id}`);
}

function showcaseEntryIdFor(business: DemoShowcaseManifestBusiness): string {
  return demoShowcaseUuid(
    UUID_NAMESPACES.showcaseEntry,
    `demo-showcase:showcase:${business.id}`,
  );
}

function demoShowcasePlanId(): string {
  return demoShowcaseUuid(UUID_NAMESPACES.plan, "demo-showcase:plan:pro");
}

function subscriptionIdFor(business: DemoShowcaseManifestBusiness): string {
  return demoShowcaseUuid(
    UUID_NAMESPACES.subscription,
    `demo-showcase:subscription:${business.id}`,
  );
}

function displayBusinessName(business: DemoShowcaseManifestBusiness): string {
  const configured = DEMO_DISPLAY_NAMES[business.id];
  if (configured) return configured;
  const segmentLabel = getSegmentConfig(business.segmento).labels.segmentLabel;
  return `${segmentLabel} ${business.id}`;
}

/**
 * Nome aceito ao reencontrar um tenant fixture já existente: o nome atual
 * (sem marcação) OU a variante legada com prefixo `[DEMO] ` de execuções
 * anteriores deste seed — assim o re-seed atualiza sem abortar.
 */
function acceptedDemoNames(name: string): string[] {
  const previous = name === "Studio Bella Nails" ? ["Ateliê Unhas de Cereja"] : [];
  return [name, ...previous].flatMap(value => [value, `[DEMO] ${value}`]);
}

/** Nome exibido do negócio (sem marcação de demo) — usado pelo CLI. */
export function demoShowcaseDisplayName(business: DemoShowcaseManifestBusiness): string {
  return displayBusinessName(business);
}

function numericFromHash(hash: string, length: number): string {
  const numeric = BigInt(`0x${hash.slice(0, 16)}`).toString();
  return numeric.padStart(length, "0").slice(-length);
}

const BUSINESS_AREA_CODES: Record<string, string> = {
  barbearia: "11",
  cilios: "19",
  manicure: "11",
  maquiagem: "21",
  spa: "31",
  petshop: "41",
  fisioterapia: "11",
  nutricao: "61",
  psicologia: "51",
  lavajato: "11",
  mecanica: "11",
  fotografia: "11",
  tatuagem: "21",
  diarista: "11",
  domiciliar: "11",
  advocacia: "11",
};

function phoneForBusiness(business: DemoShowcaseManifestBusiness): string {
  const areaCode = BUSINESS_AREA_CODES[business.id] ?? "11";
  return `55${areaCode}9${numericFromHash(demoShowcaseFingerprint(`demo-showcase:phone:${business.id}`), 8)}`;
}

function localEmailIdPart(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

function ownerEmailFor(business: DemoShowcaseManifestBusiness): string {
  return `demo+owner.${localEmailIdPart(business.id)}@agendai.local`;
}

function staffEmailFor(business: DemoShowcaseManifestBusiness, index: number): string {
  return `demo+staff.${localEmailIdPart(business.id)}.${index}@agendai.local`;
}

function shopOwnerEmail(business: DemoShowcaseManifestBusiness): string {
  return ownerEmailFor(business);
}

function shopStaffEmail(business: DemoShowcaseManifestBusiness, index: number): string {
  return staffEmailFor(business, index);
}

// Mantém nomes curtos e estáveis no e-mail sem depender de caracteres Unicode.
export function demoShowcaseBusinessEmails(business: DemoShowcaseManifestBusiness): string[] {
  return [shopOwnerEmail(business), ...[0, 1].map(index => shopStaffEmail(business, index))];
}

/** Catálogo final do negócio (6–8 serviços): exportado p/ specs do fixture. */
export function buildServices(business: DemoShowcaseManifestBusiness) {
  const config = getSegmentConfig(business.segmento);
  const fallbackPrice = ZERO_PRICE_FALLBACK[business.segmento] ?? 80;
  const base = config.catalog.services.map(service => ({
    name: service.name,
    price: service.price > 0 ? service.price : fallbackPrice,
    avgTimeMinutes: service.avgTimeMinutes,
    icon: service.icon,
    categoryName: service.categoryName,
  }));
  const additional = ADDITIONAL_DEMO_SERVICES[business.segmento] ?? [];

  // 6–8 serviços por negócio: complementa o catálogo do segmento com extras
  // fictícios até 8 (mínimo de 6 quando o catálogo curto comporta).
  for (const service of additional) {
    if (base.length >= 8) break;
    if (base.some(existing => existing.name === service.name)) continue;
    base.push({
      ...service,
      categoryName: config.catalog.serviceCategories[0]?.name ?? "Serviços",
    });
  }

  return base.slice(0, 8);
}

/** Comissão determinística por serviço, entre 10% e 25%. */
function serviceCommissionPercent(
  business: DemoShowcaseManifestBusiness,
  serviceName: string,
): number {
  const hash = demoShowcaseFingerprint(`demo-showcase:commission:${business.id}:${serviceName}`);
  return 10 + (parseInt(hash.slice(0, 2), 16) % 16);
}

function assertDemoShowcaseTargetAllowed(env: NodeJS.ProcessEnv = process.env): void {
  if (env.SEED_DEMO !== "true") {
    throw new Error("Seed de showcase exige SEED_DEMO=true");
  }
  if (env.NODE_ENV === "production" || looksLikeProductionEnvironment(env, env.DATABASE_URL ?? "")) {
    throw new Error("Seed de showcase bloqueado em ambiente de produção");
  }

  const databaseUrl = env.DATABASE_URL;
  const directUrl = env.DIRECT_URL;
  if (!databaseUrl || !directUrl) {
    throw new Error("Seed de showcase exige DATABASE_URL e DIRECT_URL configurados");
  }

  let database: URL;
  let direct: URL;
  try {
    database = new URL(databaseUrl);
    direct = new URL(directUrl);
  } catch {
    throw new Error("DATABASE_URL/DIRECT_URL inválidos — seed de showcase bloqueado");
  }

  const sameTarget =
    database.hostname.toLowerCase() === direct.hostname.toLowerCase() &&
    database.port === direct.port &&
    database.pathname === direct.pathname;
  if (!sameTarget) {
    throw new Error(
      "DATABASE_URL e DIRECT_URL apontam para bancos diferentes — seed de showcase bloqueado",
    );
  }

  const allowedHosts = new Set(["localhost", "127.0.0.1", "::1", "db"]);
  const allowedDatabases = new Set(["agendai", "agendai_db", "postgres"]);
  if (!allowedHosts.has(database.hostname.toLowerCase())) {
    throw new Error(
      `Host de banco não permitido para seed de showcase: ${database.hostname} (esperado banco local)`,
    );
  }
  const databaseName = decodeURIComponent(database.pathname.replace(/^\//, ""));
  if (!allowedDatabases.has(databaseName)) {
    throw new Error(
      `Banco não permitido para seed de showcase: ${databaseName} (esperado agendai ou agendai_db)`,
    );
  }
}

export function assertDemoShowcaseSeedAllowed(
  env: NodeJS.ProcessEnv = process.env,
): void {
  assertDemoShowcaseTargetAllowed(env);
}

function targetAudienceFor(business: DemoShowcaseManifestBusiness) {
  const config = getSegmentConfig(business.segmento);
  return config.targetAudience.applies ? config.targetAudience.suggested : null;
}

/**
 * Filtra os negócios por `--only`: casa com o id do manifest (`barbearia`)
 * OU com o segmento (`BARBERSHOP`), sem diferenciar maiúsculas. Lista vazia
 * mantém os 16.
 */
export function filterDemoShowcaseBusinesses(
  businesses: DemoShowcaseManifestBusiness[],
  only: string[],
): DemoShowcaseManifestBusiness[] {
  const terms = only.map(term => term.trim().toLowerCase()).filter(Boolean);
  if (terms.length === 0) return businesses;
  return businesses.filter(
    business =>
      terms.includes(business.id.toLowerCase()) || terms.includes(business.segmento.toLowerCase()),
  );
}

async function preflightDemoShowcase(client: AnyClient, businesses: DemoShowcaseManifestBusiness[]) {
  const shopIds = businesses.map(shopIdFor);
  const emails = businesses.flatMap(demoShowcaseBusinessEmails);
  const userIds = businesses.flatMap(business => [
    ownerIdFor(business),
    ...[0, 1].map(index => staffIdFor(business, index)),
  ]);
  const postIds = businesses.map(demoShowcaseCoverPostId);
  const showcaseIds = businesses.map(showcaseEntryIdFor);

  const existingShops = await client.barbershop.findMany({
    where: { id: { in: shopIds } },
    select: { id: true, name: true, businessSegment: true },
  });
  for (const shop of existingShops) {
    const expected = businesses.find(business => shopIdFor(business) === shop.id);
    if (!expected) continue;
    const expectedNames = acceptedDemoNames(displayBusinessName(expected));
    if (!expectedNames.includes(shop.name) || shop.businessSegment !== expected.segmento) {
      throw new Error(
        `UUID de showcase já pertence a outro negócio (${shop.id}: ${shop.name}/${shop.businessSegment}) — abortando`,
      );
    }
  }

  const existingUsers = await client.user.findMany({
    where: { OR: [{ id: { in: userIds } }, { email: { in: emails } }] },
    select: { id: true, email: true, barbershopId: true },
  });
  for (const user of existingUsers) {
    const owningBusiness = businesses.find(business => {
      const ids = [
        ownerIdFor(business),
        ...[0, 1].map(index => staffIdFor(business, index)),
      ];
      return ids.includes(user.id) || demoShowcaseBusinessEmails(business).includes(user.email);
    });
    if (!owningBusiness) {
      throw new Error(`E-mail/ID de usuário fixture já usado fora do showcase: ${user.email || user.id}`);
    }
    if (user.barbershopId && user.barbershopId !== shopIdFor(owningBusiness)) {
      throw new Error(`Usuário fixture pertence a outro salão: ${user.email || user.id}`);
    }
  }

  const existingPosts = await client.feedPost.findMany({
    where: { id: { in: postIds } },
    select: { id: true, barbershopId: true },
  });
  for (const post of existingPosts) {
    const owner = businesses.find(business => demoShowcaseCoverPostId(business) === post.id);
    if (!owner || post.barbershopId !== shopIdFor(owner)) {
      throw new Error(`UUID de post fixture já pertence a outro salão: ${post.id}`);
    }
  }

  const existingEntries = await client.showcaseEntry.findMany({
    where: { id: { in: showcaseIds } },
    select: { id: true, barbershopId: true },
  });
  for (const entry of existingEntries) {
    const owner = businesses.find(business => showcaseEntryIdFor(business) === entry.id);
    if (!owner || entry.barbershopId !== shopIdFor(owner)) {
      throw new Error(`UUID de showcase fixture já pertence a outro salão: ${entry.id}`);
    }
  }
}

/**
 * Refresh: os serviços PERSISTIDOS são a fonte de verdade (nome, preço,
 * duração e comissão já gravados) — o template só devolve a categoria. Se
 * algum serviço fixture faltar, o refresh aborta em vez de recriar linha.
 */
export function resolveDemoShowcaseServicesForRefresh(
  businessId: string,
  generated: Array<{ id: string; categoryName: string }>,
  existing: ReadonlyArray<{
    id: string;
    name: string;
    price: number;
    avgTimeMinutes: number;
    commissionPercent: number;
    icon: string;
  }>,
): Array<(typeof existing)[number] & { categoryName: string }> {
  if (existing.length !== generated.length) {
    throw new Error(
      `Refresh abortado: serviços fixture ausentes ou alterados para ${businessId}`,
    );
  }
  return generated.map(template => {
    const persisted = existing.find(row => row.id === template.id);
    if (!persisted) {
      throw new Error(`Refresh abortado: serviço fixture ausente para ${businessId}`);
    }
    return { ...persisted, categoryName: template.categoryName };
  });
}

async function upsertDemoBusiness(
  tx: Tx,
  business: DemoShowcaseManifestBusiness,
  passwordHash: string | undefined,
  refresh: boolean,
  productCategories: Array<{ name: string; icon: string; color: string }>,
) {
  const shopId = shopIdFor(business);
  const config = getSegmentConfig(business.segmento);
  const owner = ownerIdFor(business);
  const location = BUSINESS_LOCATIONS[business.id] ?? {
    address: "Av. das Demonstrações, 100 — Centro",
    city: "São Paulo",
    latitude: -23.55,
    longitude: -46.63,
  };
  const people = peopleForBusiness(business.id);
  const generatedServices = buildServices(business).map(service => ({
    ...service,
    id: serviceIdFor(business, service.name),
    commissionPercent: serviceCommissionPercent(business, service.name),
  }));
  let services = generatedServices;
  if (refresh) {
    const existingServices = await tx.service.findMany({
      where: {
        id: { in: generatedServices.map(service => service.id) },
      },
      select: {
        id: true,
        name: true,
        price: true,
        avgTimeMinutes: true,
        commissionPercent: true,
        icon: true,
      },
    });
    services = resolveDemoShowcaseServicesForRefresh(
      business.id,
      generatedServices,
      existingServices,
    );
  }

  await tx.$executeRaw`SELECT set_config('app.current_barbershop_id', ${shopId}, TRUE)`;
  await tx.barbershop.upsert({
    where: { id: shopId },
    create: {
      id: shopId,
      name: displayBusinessName(business),
      whatsapp: phoneForBusiness(business),
      address: location.address,
      city: location.city,
      latitude: location.latitude,
      longitude: location.longitude,
      operationMode: config.suggestedOperationMode,
      timezone: "America/Sao_Paulo",
      active: true,
      approvalStatus: "APPROVED",
      businessSegment: business.segmento,
      targetAudience: targetAudienceFor(business),
    },
    update: {
      name: displayBusinessName(business),
      whatsapp: phoneForBusiness(business),
      address: location.address,
      city: location.city,
      latitude: location.latitude,
      longitude: location.longitude,
      operationMode: config.suggestedOperationMode,
      active: true,
      approvalStatus: "APPROVED",
      businessSegment: business.segmento,
      targetAudience: targetAudienceFor(business),
    },
  });

  const now = new Date();
  if (!refresh) {
    await tx.plan.upsert({
      where: { id: demoShowcasePlanId() },
      create: {
        id: demoShowcasePlanId(),
        name: "Showcase Pro",
        description: "Plano fictício do showcase de demonstração",
        price: 149.9,
        billingCycle: "MONTHLY",
        maxEmployees: 10,
        hasDashboard: true,
        tierKey: "pro",
        features: ["AGENDA", "CRM", "FINANCEIRO", "ESTOQUE", "RELATORIOS"],
        active: true,
      },
      update: {
        name: "Showcase Pro",
        description: "Plano fictício do showcase de demonstração",
        price: 149.9,
        billingCycle: "MONTHLY",
        maxEmployees: 10,
        hasDashboard: true,
        tierKey: "pro",
        features: ["AGENDA", "CRM", "FINANCEIRO", "ESTOQUE", "RELATORIOS"],
        active: true,
      },
    });

    const subscriptionId = subscriptionIdFor(business);
    const existingSubscription = await tx.subscription.findUnique({
      where: { barbershopId: shopId },
      select: { id: true },
    });
    if (existingSubscription && existingSubscription.id !== subscriptionId) {
      await tx.subscription.update({
        where: { id: existingSubscription.id },
        data: {
          planId: demoShowcasePlanId(),
          status: "ACTIVE",
          startDate: new Date(now.getTime() - 90 * 86_400_000),
          endDate: new Date(now.getTime() + 365 * 86_400_000),
          cancelDate: null,
        },
      });
    } else {
      await tx.subscription.upsert({
        where: { id: subscriptionId },
        create: {
          id: subscriptionId,
          barbershopId: shopId,
          planId: demoShowcasePlanId(),
          status: "ACTIVE",
          startDate: new Date(now.getTime() - 90 * 86_400_000),
          endDate: new Date(now.getTime() + 365 * 86_400_000),
        },
        update: {
          planId: demoShowcasePlanId(),
          status: "ACTIVE",
          startDate: new Date(now.getTime() - 90 * 86_400_000),
          endDate: new Date(now.getTime() + 365 * 86_400_000),
          cancelDate: null,
        },
      });
    }
  }

  if (refresh) {
    const existingOwner = await tx.user.findUnique({
      where: { id: owner },
      select: { id: true, barbershopId: true },
    });
    if (!existingOwner || existingOwner.barbershopId !== shopId) {
      throw new Error(`Refresh abortado: owner fixture ausente para ${business.id}`);
    }
  } else {
    await tx.user.upsert({
      where: { id: owner },
      create: {
        id: owner,
        name: people.owner,
        email: shopOwnerEmail(business),
        password: passwordHash!,
        role: "OWNER",
        barbershopId: shopId,
        emailVerified: true,
        active: true,
        permissions: [],
      },
      update: {
        name: people.owner,
        email: shopOwnerEmail(business),
        password: passwordHash,
        role: "OWNER",
        barbershopId: shopId,
        emailVerified: true,
        active: true,
        permissions: [],
      },
    });
  }

  const staffIds: string[] = [];
  for (const [staffIndex, name] of people.staff.entries()) {
    const staffId = staffIdFor(business, staffIndex);
    staffIds.push(staffId);
    if (refresh) {
      const existingStaff = await tx.user.findUnique({
        where: { id: staffId },
        select: { id: true, barbershopId: true },
      });
      if (!existingStaff || existingStaff.barbershopId !== shopId) {
        throw new Error(`Refresh abortado: funcionário fixture ausente para ${business.id}`);
      }
    } else {
      await tx.user.upsert({
        where: { id: staffId },
        create: {
          id: staffId,
          name,
          email: shopStaffEmail(business, staffIndex),
          password: passwordHash!,
          role: "EMPLOYEE",
          barbershopId: shopId,
          emailVerified: true,
          active: true,
          permissions: [],
        },
        update: {
          name,
          email: shopStaffEmail(business, staffIndex),
          password: passwordHash,
          role: "EMPLOYEE",
          barbershopId: shopId,
          emailVerified: true,
          active: true,
          permissions: [],
        },
      });
    }

    for (let dayOfWeek = 0; dayOfWeek <= 6; dayOfWeek += 1) {
      const presetDay = demoShowcaseDaySchedule({
        business,
        dayOfWeek,
        today: saoPauloCivilDate(now),
        nowMinutes: timeToMinutes(saoPauloCivilTime(now)),
      });
      await tx.staffSchedule.upsert({
        where: {
          barbershopId_staffId_dayOfWeek: {
            barbershopId: shopId,
            staffId,
            dayOfWeek,
          },
        },
        create: {
          barbershopId: shopId,
          staffId,
          dayOfWeek,
          startTime: presetDay.openTime,
          endTime: presetDay.closeTime,
          isActive: presetDay.isOpen,
        },
        update: {
          startTime: presetDay.openTime,
          endTime: presetDay.closeTime,
          isActive: presetDay.isOpen,
        },
      });
    }
  }

  // Horário de funcionamento do negócio (hoje inclui o momento atual).
  for (let dayOfWeek = 0; dayOfWeek <= 6; dayOfWeek += 1) {
    const day = demoShowcaseDaySchedule({
      business,
      dayOfWeek,
      today: saoPauloCivilDate(now),
      nowMinutes: timeToMinutes(saoPauloCivilTime(now)),
    });
    await tx.schedule.upsert({
      where: { barbershopId_dayOfWeek: { barbershopId: shopId, dayOfWeek } },
      create: { barbershopId: shopId, dayOfWeek, ...day },
      update: day,
    });
  }

  const serviceIds = services.map(service => service.id);
  if (!refresh) {
    for (const service of services) {
      const categoryId = categoryIdFor(business, service.categoryName);
      const categoryIcon =
        config.catalog.serviceCategories.find(category => category.name === service.categoryName)
          ?.icon ?? config.catalog.serviceCategories[0]?.icon ?? "sparkles";
      await tx.serviceCategory.upsert({
        where: { id: categoryId },
        create: {
          id: categoryId,
          barbershopId: shopId,
          name: service.categoryName,
          icon: categoryIcon,
        },
        update: {
          name: service.categoryName,
          icon: categoryIcon,
        },
      });

      await tx.service.upsert({
        where: { id: service.id },
        create: {
          id: service.id,
          barbershopId: shopId,
          categoryId,
          name: service.name,
          price: service.price,
          avgTimeMinutes: service.avgTimeMinutes,
          icon: service.icon,
          imageUrl: business.segmento === "BARBERSHOP" ? BARBERSHOP_SERVICE_IMAGES[service.name] ?? null : null,
          active: true,
          publicBookable: true,
          commissionPercent: serviceCommissionPercent(business, service.name),
        },
        update: {
          categoryId,
          name: service.name,
          price: service.price,
          avgTimeMinutes: service.avgTimeMinutes,
          icon: service.icon,
          active: true,
          publicBookable: true,
          commissionPercent: serviceCommissionPercent(business, service.name),
        },
      });
    }

    // Execuções antigas podiam gravar serviços homônimos pelo template do
    // segmento (UUID aleatório) — remove as duplicatas; os UUIDs fixture
    // (d1a0b006-) prevalecem e o template não recria homônimos.
    const fixtureServicePrefix = `${UUID_NAMESPACES.service}-`;
    const homonymRows = await tx.service.findMany({
      where: { barbershopId: shopId, name: { in: services.map(service => service.name) } },
      select: { id: true },
    });
    const strayServiceIds = homonymRows
      .filter((row: { id: string }) => !row.id.startsWith(fixtureServicePrefix))
      .map((row: { id: string }) => row.id);
    if (strayServiceIds.length > 0) {
      await tx.service.deleteMany({ where: { id: { in: strayServiceIds } } });
    }

    await seedBarbershopDefaults(tx, shopId, business.segmento, undefined, {
      productCategories,
    });

    for (const [staffIndex, staffId] of staffIds.entries()) {
      for (const [serviceIndex, serviceId] of serviceIds.entries()) {
        const serviceName = services[serviceIndex].name;
        const staffServiceId = staffServiceIdFor(business, staffIndex, serviceName);
        await tx.staffService.upsert({
          where: {
            barbershopId_staffId_serviceId: {
              barbershopId: shopId,
              staffId,
              serviceId,
            },
          },
          create: {
            id: staffServiceId,
            barbershopId: shopId,
            staffId,
            serviceId,
            isActive: true,
          },
          update: { isActive: true },
        });
      }
    }
  }

  // Clientes + agenda densa (60 dias de histórico + 14 de futuro), financeiro,
  // reviews, fila e tráfego: ver `seedDemoShowcaseDensity`.

  if (!refresh) {
    await tx.barbershopPageTheme.upsert({
    where: { barbershopId: shopId },
    create: {
      barbershopId: shopId,
      presetKey: null,
      accentColor: PAGE_THEME_DEFAULTS.accentColor,
      backgroundColor: PAGE_THEME_DEFAULTS.backgroundColor,
      surfaceColor: PAGE_THEME_DEFAULTS.surfaceColor,
      textColor: PAGE_THEME_DEFAULTS.textColor,
      textMutedColor: PAGE_THEME_DEFAULTS.textMutedColor,
      radiusStyle: PAGE_THEME_DEFAULTS.radiusStyle,
      buttonStyle: PAGE_THEME_DEFAULTS.buttonStyle,
      mode: "AUTO",
      lightColors: Prisma.DbNull,
      darkColors: themeVariant(PAGE_THEME_DEFAULTS.accentColor),
      coverOverlay: DEMO_SHOWCASE_COVER_OVERLAY,
      coverFocalX: 50,
      coverFocalY: 50,
    },
    update: {
      presetKey: null,
      accentColor: PAGE_THEME_DEFAULTS.accentColor,
      backgroundColor: PAGE_THEME_DEFAULTS.backgroundColor,
      surfaceColor: PAGE_THEME_DEFAULTS.surfaceColor,
      textColor: PAGE_THEME_DEFAULTS.textColor,
      textMutedColor: PAGE_THEME_DEFAULTS.textMutedColor,
      radiusStyle: PAGE_THEME_DEFAULTS.radiusStyle,
      buttonStyle: PAGE_THEME_DEFAULTS.buttonStyle,
      mode: "AUTO",
      lightColors: Prisma.DbNull,
      darkColors: themeVariant(PAGE_THEME_DEFAULTS.accentColor),
      coverOverlay: DEMO_SHOWCASE_COVER_OVERLAY,
      coverFocalX: 50,
      coverFocalY: 50,
    },
  });
  }

  return {
    ownerName: people.owner,
    staff: staffIds.map((id, index) => ({ id, name: people.staff[index] })),
    services: services.map(service => ({
      id: service.id,
      name: service.name,
      price: service.price,
      avgTimeMinutes: service.avgTimeMinutes,
      commissionPercent: service.commissionPercent,
    })),
  };
}

function themeVariant(accentColor: string) {
  return {
    accentColor,
    backgroundColor: PAGE_THEME_DEFAULTS.backgroundColor,
    surfaceColor: PAGE_THEME_DEFAULTS.surfaceColor,
    textColor: PAGE_THEME_DEFAULTS.textColor,
    textMutedColor: PAGE_THEME_DEFAULTS.textMutedColor,
  };
}

function businessesIndexOf(business: DemoShowcaseManifestBusiness): number {
  return Math.max(0, ["barbearia", "cilios", "manicure", "maquiagem", "spa", "petshop", "fisioterapia", "nutricao", "psicologia", "lavajato", "mecanica", "fotografia", "tatuagem", "diarista", "domiciliar", "advocacia"].indexOf(business.id));
}

/** Foto de perfil da dona do estúdio de unhas. Não é a logo do negócio. */
const MANICURE_PROFILE_PHOTO = path.resolve(__dirname, "../../../assets/demo/manicure-perfil.webp");

function versionedAssetUrl(url: string, version: string): string {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}v=${encodeURIComponent(version)}`;
}

async function uploadDemoAssets(
  storage: IStorageProvider,
  business: DemoShowcaseManifestBusiness,
  asset: DemoShowcaseAssetReport,
): Promise<DemoShowcaseUploadResult> {
  const shopId = shopIdFor(business);
  const logoFolder = imageSpecFolder(shopId, LOGO_IMAGE_SPEC);
  const logoPublicId = imageSpecPublicId(shopId, LOGO_IMAGE_SPEC);
  const coverFolder = imageSpecFolder(shopId, COVER_IMAGE_SPEC);
  const coverPublicId = imageSpecPublicId(shopId, COVER_IMAGE_SPEC);
  const assetVersion = `${Date.now()}-${randomUUID()}`;

  const uploadedLogo = await storage.uploadBuffer(logoFolder, LOGO_IMAGE_SPEC.cloudinaryPublicId, asset.logo.buffer, "image/webp", {
    publicId: logoPublicId,
    overwrite: true,
    invalidate: true,
  });
  const uploadedCover = await storage.uploadBuffer(coverFolder, COVER_IMAGE_SPEC.cloudinaryPublicId, asset.banner.buffer, "image/webp", {
    publicId: coverPublicId,
    overwrite: true,
    invalidate: true,
  });

  // A foto da dona vai para um arquivo próprio em `avatars/`, separado da logo.
  let avatarUrl: string | undefined;
  if (business.id === "manicure") {
    const fileName = `user-${ownerIdFor(business)}-demo`;
    const uploadedAvatar = await storage.uploadBuffer(
      "avatars",
      `${fileName}.webp`,
      await readFile(MANICURE_PROFILE_PHOTO),
      "image/webp",
      { publicId: `avatars/${fileName}`, overwrite: true, invalidate: true },
    );
    avatarUrl = versionedAssetUrl(uploadedAvatar.publicUrl, assetVersion);
  }

  return {
    avatarUrl,
    // O `publicId` físico continua fixo por tenant. A query de versão na URL
    // invalida cache e garante uma URL nova quando logo/banner são trocados.
    logoUrl: versionedAssetUrl(uploadedLogo.publicUrl, assetVersion),
    logoPublicId: uploadedLogo.objectName,
    coverUrl: versionedAssetUrl(uploadedCover.publicUrl, assetVersion),
    coverPublicId: uploadedCover.objectName,
    coverWidth: asset.banner.width,
    coverHeight: asset.banner.height,
  };
}

async function applyUploadedAssets(
  tx: Tx,
  business: DemoShowcaseManifestBusiness,
  upload: DemoShowcaseUploadResult,
  accentColor: string,
  owner: string,
) {
  const shopId = shopIdFor(business);
  await tx.$executeRaw`SELECT set_config('app.current_barbershop_id', ${shopId}, TRUE)`;
  await tx.barbershop.update({
    where: { id: shopId },
    data: {
      logoUrl: upload.logoUrl,
      logoPublicId: upload.logoPublicId,
    },
  });
  if (upload.avatarUrl) {
    await tx.user.update({ where: { id: owner }, data: { avatarUrl: upload.avatarUrl } });
  }
  await tx.barbershopPageTheme.upsert({
    where: { barbershopId: shopId },
    create: {
      barbershopId: shopId,
      accentColor,
      darkColors: themeVariant(accentColor),
      coverOverlay: DEMO_SHOWCASE_COVER_OVERLAY,
      coverUrl: upload.coverUrl,
      coverPublicId: upload.coverPublicId,
      coverWidth: upload.coverWidth,
      coverHeight: upload.coverHeight,
      coverFocalX: 50,
      coverFocalY: 50,
    },
    update: {
      accentColor,
      darkColors: themeVariant(accentColor),
      coverOverlay: DEMO_SHOWCASE_COVER_OVERLAY,
      coverUrl: upload.coverUrl,
      coverPublicId: upload.coverPublicId,
      coverWidth: upload.coverWidth,
      coverHeight: upload.coverHeight,
      coverFocalX: 50,
      coverFocalY: 50,
    },
  });

  const postId = demoShowcaseCoverPostId(business);
  const entryId = showcaseEntryIdFor(business);
  const publishedAt = new Date();
  await tx.feedPost.upsert({
    where: { id: postId },
    create: {
      id: postId,
      barbershopId: shopId,
      authorId: owner,
      type: "ANNOUNCEMENT",
      title: displayBusinessName(business),
      content: `Conheça ${displayBusinessName(business)} e escolha um horário na agenda.`,
      imageUrl: upload.coverUrl,
      imageAssetName: null,
      publishedAt,
      status: "PUBLISHED",
      postMode: "APPOINTMENTS",
      ctaText: "Agendar agora",
      format: "PORTRAIT",
      paletteKey: "brand",
    },
    update: {
      barbershopId: shopId,
      authorId: owner,
      type: "ANNOUNCEMENT",
      title: displayBusinessName(business),
      content: `Conheça ${displayBusinessName(business)} e escolha um horário na agenda.`,
      imageUrl: upload.coverUrl,
      imageAssetName: null,
      publishedAt,
      status: "PUBLISHED",
      postMode: "APPOINTMENTS",
      ctaText: "Agendar agora",
      format: "PORTRAIT",
      paletteKey: "brand",
    },
  });

  await tx.showcaseEntry.upsert({
    where: { id: entryId },
    create: {
      id: entryId,
      barbershopId: shopId,
      postId,
      title: displayBusinessName(business),
      description: `Agende seus atendimentos com ${displayBusinessName(business)}.`,
      altText: `Imagem de apresentação de ${displayBusinessName(business)}`,
      mode: "DIRECT_SERVICE",
      serviceId: null,
      staffId: null,
      position: 0,
      status: "PUBLISHED",
      imageAuthorization: "TEAM_CONFIRMED",
      authorizedById: owner,
      authorizedAt: publishedAt,
      authorizationNote: "Showcase de demonstração",
      publishedAt,
    },
    update: {
      barbershopId: shopId,
      postId,
      title: displayBusinessName(business),
      description: `Agende seus atendimentos com ${displayBusinessName(business)}.`,
      altText: `Imagem de apresentação de ${displayBusinessName(business)}`,
      mode: "DIRECT_SERVICE",
      serviceId: null,
      staffId: null,
      position: 0,
      status: "PUBLISHED",
      imageAuthorization: "TEAM_CONFIRMED",
      authorizedById: owner,
      authorizedAt: publishedAt,
      authorizationNote: "Showcase de demonstração",
      publishedAt,
    },
  });
}

export interface DemoShowcaseImageSeedOptions {
  client: AnyClient;
  storage: IStorageProvider;
  business: DemoShowcaseManifestBusiness;
  asset: DemoShowcaseAssetReport;
}

/**
 * Reenvia e reaplica somente as imagens de um tenant já existente. Não toca
 * agenda, clientes, serviços ou qualquer outro dado do showcase.
 */
export async function seedDemoShowcaseImages(
  options: DemoShowcaseImageSeedOptions,
): Promise<DemoShowcaseUploadResult> {
  assertDemoShowcaseSeedAllowed();
  const { client, storage, business, asset } = options;
  const shopId = shopIdFor(business);
  const shop = await client.barbershop.findUnique({
    where: { id: shopId },
    select: { id: true, name: true, businessSegment: true },
  });
  if (!shop) {
    throw new Error(
      `Negócio fixture não encontrado para as imagens: ${business.id}. Rode o seed antes de trocar imagens.`,
    );
  }
  if (
    !acceptedDemoNames(displayBusinessName(business)).includes(shop.name) ||
    shop.businessSegment !== business.segmento
  ) {
    throw new Error(`Tenant de imagens divergente para ${business.id}: ${shop.name}`);
  }

  const upload = await uploadDemoAssets(storage, business, asset);
  await client.$transaction(async (tx: Tx) => {
    await applyUploadedAssets(
      tx,
      business,
      upload,
      asset.banner.accentColor,
      ownerIdFor(business),
    );
  });
  return upload;
}

async function countBusinessData(client: AnyClient, business: DemoShowcaseManifestBusiness) {
  const shopId = shopIdFor(business);
  const config = getSegmentConfig(business.segmento);
  const today = saoPauloCivilDate(new Date());
  const tomorrow = addDaysToCivilDate(today, 1);

  const statusRows = await client.appointment.groupBy({
    by: ["status"],
    where: { barbershopId: shopId },
    _count: { _all: true },
  });
  const appointmentsByStatus: Record<string, number> = {};
  let appointmentCount = 0;
  for (const row of statusRows) {
    appointmentsByStatus[row.status] = row._count._all;
    appointmentCount += row._count._all;
  }

  // Receita (serviço + pacote) por mês civil de São Paulo — comparação
  // mês corrente × mês anterior usada na verificação.
  const monthStart = startOfCivilMonth(today);
  const previousMonthStart = startOfCivilMonth(addDaysToCivilDate(monthStart, -1));
  const revenueRows = await client.$queryRaw<Array<{ month: string; total: number }>>`
    SELECT to_char(("occurredAt" AT TIME ZONE 'America/Sao_Paulo')::date, 'YYYY-MM') AS month,
           COALESCE(SUM("amount"), 0)::float8 AS total
    FROM cash_movements
    WHERE "barbershopId" = ${shopId}
      AND type IN ('SERVICE_SALE', 'PACKAGE_SALE')
      AND ("occurredAt" AT TIME ZONE 'America/Sao_Paulo')::date >= ${previousMonthStart}
    GROUP BY 1`;
  const currentMonthKey = monthStart.slice(0, 7);
  const previousMonthKey = previousMonthStart.slice(0, 7);

  // Sobreposições de agenda por profissional (invariante de planejamento).
  const appointmentRows = await client.appointment.findMany({
    where: { barbershopId: shopId, staffId: { not: null } },
    select: {
      staffId: true,
      date: true,
      time: true,
      service: { select: { avgTimeMinutes: true } },
    },
  });
  const blocksByStaffDay = new Map<string, Array<{ start: number; end: number }>>();
  for (const row of appointmentRows) {
    const key = `${row.staffId}|${row.date.toISOString().slice(0, 10)}`;
    const start = timeToMinutes(row.time);
    const block = { start, end: start + (row.service?.avgTimeMinutes ?? 0) };
    const list = blocksByStaffDay.get(key);
    if (list) list.push(block);
    else blocksByStaffDay.set(key, [block]);
  }
  let overlapCount = 0;
  for (const blocks of blocksByStaffDay.values()) {
    blocks.sort((a, b) => a.start - b.start);
    for (let index = 1; index < blocks.length; index += 1) {
      if (blocks[index].start < blocks[index - 1].end) overlapCount += 1;
    }
  }

  // Notas fiscais de serviço por status (fixture fiscal do showcase).
  const taxStatusRows = await client.taxInvoice.groupBy({
    by: ["status"],
    where: { barbershopId: shopId },
    _count: { _all: true },
  });
  const taxInvoicesByStatus: Record<string, number> = {};
  let taxInvoiceCount = 0;
  for (const row of taxStatusRows) {
    taxInvoicesByStatus[row.status] = row._count._all;
    taxInvoiceCount += row._count._all;
  }

  return {
    serviceCount: await client.service.count({
      where: { barbershopId: shopId, active: true, publicBookable: true },
    }),
    professionalCount: await client.user.count({
      where: { barbershopId: shopId, role: { in: ["OWNER", "EMPLOYEE"] }, active: true },
    }),
    clientCount: await client.salonClient.count({ where: { barbershopId: shopId } }),
    appointmentCount,
    appointmentsByStatus,
    appointmentsToday: await client.appointment.count({
      where: { barbershopId: shopId, date: civilDateToUtcDate(today) },
    }),
    appointmentsTomorrow: await client.appointment.count({
      where: { barbershopId: shopId, date: civilDateToUtcDate(tomorrow) },
    }),
    todayIsOpen: true,
    tomorrowIsOpen: config.schedulePreset[civilDateWeekday(tomorrow)]?.isOpen ?? true,
    reviewCount: await client.clientReview.count({ where: { barbershopId: shopId } }),
    ledgerCount: await client.cashMovement.count({ where: { barbershopId: shopId } }),
    commissionCount: await client.commissionEntry.count({ where: { barbershopId: shopId } }),
    productCount: await client.product.count({ where: { barbershopId: shopId } }),
    expenseCount: await client.expense.count({ where: { barbershopId: shopId } }),
    queueCount: await client.queueItem.count({ where: { barbershopId: shopId } }),
    goalCount: await client.professionalGoal.count({ where: { barbershopId: shopId } }),
    retailSaleCount: await client.retailSale.count({ where: { barbershopId: shopId } }),
    retailSaleLineCount: await client.retailSaleLine.count({ where: { barbershopId: shopId } }),
    stockMovementCount: await client.stockMovement.count({ where: { barbershopId: shopId } }),
    fiadoCount: await client.fiado.count({ where: { barbershopId: shopId } }),
    fiadoPaymentCount: await client.fiadoPayment.count({
      where: { fiado: { barbershopId: shopId } },
    }),
    crmFinancialEventCount: await client.crmFinancialEvent.count({ where: { barbershopId: shopId } }),
    reviewInvitationCount: await client.reviewInvitation.count({ where: { barbershopId: shopId } }),
    paymentCount: await client.payment.count({ where: { barbershopId: shopId } }),
    dailyCloseoutCount: await client.dailyCloseout.count({ where: { barbershopId: shopId } }),
    trafficVisits30d:
      (
        await client.salonTrafficDaily.aggregate({
          where: { target: `b:${shopId}`, day: { gte: civilDateToUtcDate(addDaysToCivilDate(today, -29)) } },
          _sum: { visits: true },
        })
      )._sum.visits ?? 0,
    revenueCurrentMonth:
      revenueRows.find(row => row.month === currentMonthKey)?.total ?? 0,
    revenuePreviousMonth:
      revenueRows.find(row => row.month === previousMonthKey)?.total ?? 0,
    overlapCount,
    showcaseCount: await client.showcaseEntry.count({
      where: { barbershopId: shopId, status: "PUBLISHED" },
    }),
    comboCount: await client.serviceCombo.count({
      where: { barbershopId: shopId, deletedAt: null },
    }),
    promotionCount: await client.voucher.count({
      where: { barbershopId: shopId, deletedAt: null },
    }),
    referenceImageCount: await client.appointmentReferenceImage.count({
      where: { barbershopId: shopId, status: "ATTACHED", deletedAt: null },
    }),
    referenceImageCompletedCount: await client.appointmentReferenceImage.count({
      where: {
        barbershopId: shopId,
        status: "ATTACHED",
        deletedAt: null,
        appointment: { is: { status: { notIn: ["CONFIRMED", "CHECKED_IN"] } } },
      },
    }),
    referenceImageFutureCount: await client.appointmentReferenceImage.count({
      where: {
        barbershopId: shopId,
        status: "ATTACHED",
        deletedAt: null,
        appointment: { is: { status: { in: ["CONFIRMED", "CHECKED_IN"] } } },
      },
    }),
    taxInvoiceCount,
    taxInvoicesByStatus,
  };
}

// ─── Fase de mídia: produto com foto + galeria + posts ───────────────────────

/**
 * Copy curta PT-BR dos posts de galeria (2–4 por negócio). O índice parte de
 * um hash do negócio, então cada tenant começa numa frase diferente e as
 * 2–4 publicações do mesmo tenant nunca repetem título.
 */
const DEMO_MEDIA_POST_COPIES = [
  {
    title: "Agende pelo app",
    content: "Escolha o horário que encaixa na sua rotina e confirme na hora, sem fila.",
  },
  {
    title: "Sem espera",
    content: "Quem marca pelo app chega na hora marcada e é atendido direto.",
  },
  {
    title: "Por aqui é assim",
    content: "Atendimento com hora marcada e o cuidado combinado antes de começar.",
  },
  {
    title: "Leve para casa",
    content: "Pergunte à equipe quais produtos combinam com o seu cuidado.",
  },
  {
    title: "Queremos te ver",
    content: "Marque o próximo cuidado antes que a agenda da semana encha.",
  },
] as const;

function demoMediaGalleryPostCopy(
  businessId: string,
  postIndex: number,
): { title: string; content: string } {
  const offset = parseInt(demoShowcaseFingerprint(`demo-showcase:gallery-copy:${businessId}`).slice(0, 2), 16);
  return DEMO_MEDIA_POST_COPIES[(offset + postIndex) % DEMO_MEDIA_POST_COPIES.length];
}

export interface DemoShowcaseMediaSummary {
  /** Negócios do filtro `--only` que receberam a fase. */
  businesses: number;
  /** Produtos planejados que ficaram (ou já estavam) com `imageUrl`. */
  productsWithImage: number;
  /** Uploads NOVOS de foto de produto (0 numa segunda execução). */
  productUploads: number;
  /** Fotos na galeria (`PostMedia inGallery = true`). */
  galleryPhotos: number;
  /** Uploads NOVOS de foto de galeria (0 numa segunda execução). */
  galleryUploads: number;
  /** `feedPost` PUBLISHED criados/atualizados pela fase. */
  galleryPosts: number;
}

export interface DemoShowcasePreparedMedia {
  files: DemoMediaFiles;
  inventory: DemoMediaInventory;
  plan: DemoMediaPlan;
  now: Date;
}

/**
 * Carrega, inventaria e planeia a fase de mídia ANTES de qualquer escrita no
 * banco. Assim uma pasta desconhecida, um metadata inválido ou um pareamento
 * ambíguo aborta o seed sem deixar metade da fixture gravada.
 */
export async function prepareDemoShowcaseMedia(input: {
  mediaDir: string | null;
  manifestBusinesses: DemoShowcaseManifestBusiness[];
  outputDirectory?: string | null;
  now?: Date;
}): Promise<DemoShowcasePreparedMedia | null> {
  if (!input.mediaDir) return null;

  try {
    const info = await stat(input.mediaDir);
    if (!info.isDirectory()) {
      console.log(
        `[demo-showcase] mídia: ${input.mediaDir} não é um diretório — fase ignorada.`,
      );
      return null;
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      console.log(
        `[demo-showcase] mídia: diretório ${input.mediaDir} não encontrado — fase ignorada.`,
      );
      return null;
    }
    throw error;
  }

  const files = await loadDemoMediaFiles(input.mediaDir);
  if (files.products.length === 0 && files.posts.length === 0) {
    console.log(
      `[demo-showcase] mídia: ${input.mediaDir} sem arquivos em products/ ou posts/ — fase ignorada.`,
    );
    return null;
  }

  const inventory = await inventoryDemoMedia(input.mediaDir, files);
  for (const line of demoMediaInventoryReport(inventory)) {
    console.log(`[demo-showcase] ${line}`);
  }
  const inventoryErrors = demoMediaInventoryErrors(inventory);
  if (inventoryErrors.length > 0) {
    throw new Error(
      `Inventário de mídia inválido (${inventoryErrors.length} problema(s)):\n  - ${inventoryErrors.join("\n  - ")}`,
    );
  }

  if (input.outputDirectory) {
    await mkdir(input.outputDirectory, { recursive: true });
    await writeFile(
      path.join(input.outputDirectory, "media-inventory.json"),
      `${JSON.stringify(inventory, null, 2)}\n`,
      "utf8",
    );
  }

  const now = input.now ?? new Date();
  const plan = planDemoMedia({
    files,
    businesses: input.manifestBusinesses,
    productsFor: buildDemoProductsForMediaMatching,
    servicesFor: buildServices,
    now,
  });
  return { files, inventory, plan, now };
}

interface DemoShowcaseMediaSeedOptions {
  client: AnyClient;
  storage: IStorageProvider;
  prepared: DemoShowcasePreparedMedia | null;
  outputDirectory: string | null;
  /** Negócios já filtrados por `--only` (únicos que recebem escrita). */
  businesses: DemoShowcaseManifestBusiness[];
  /** Manifest COMPLETO — o plano valida TODAS as pastas mesmo com `--only`. */
  manifestBusinesses: DemoShowcaseManifestBusiness[];
}

/**
 * Fase de mídia (`--media=<dir>`): fotos de `Product.imageUrl`, fotos de
 * galeria (`PostMedia`) e 2–4 `feedPost` publicados por negócio.
 *
 * Invariante: **upload ANTES de gravar a URL** — se o upload falhar, o banco
 * fica sem URL e a próxima execução (idempotente) refaz só o que faltar.
 * Ids são determinísticos; uma segunda execução não reenvia nenhum byte.
 */
export async function seedDemoShowcaseMedia(
  options: DemoShowcaseMediaSeedOptions,
): Promise<DemoShowcaseMediaSummary | null> {
  const { client, storage, prepared } = options;
  const summary: DemoShowcaseMediaSummary = {
    businesses: 0,
    productsWithImage: 0,
    productUploads: 0,
    galleryPhotos: 0,
    galleryUploads: 0,
    galleryPosts: 0,
  };
  if (!prepared) return null;

  const { files, plan, now } = prepared;
  console.log(
    `[demo-showcase] mídia: ${files.products.length} foto(s) de produto e ${files.posts.length} ` +
      `foto(s) de galeria — ${plan.report.length} destino(s) planejado(s):`,
  );
  for (const line of plan.report) console.log(`  ${line}`);
  for (const warning of plan.warnings) console.warn(`  ⚠️ ${warning}`);

  const selectedIds = new Set(options.businesses.map(business => business.id));
  const manifestById = new Map(options.manifestBusinesses.map(business => [business.id, business]));

  for (const businessPlan of plan.businesses) {
    if (!selectedIds.has(businessPlan.businessId)) continue;
    const business = manifestById.get(businessPlan.businessId);
    if (!business) continue;
    const shopId = shopIdFor(business);
    const ownerId = ownerIdFor(business);
    summary.businesses += 1;

    // ── 1) o que JÁ existe + linhas STALE de outra execução ────────────────
    // Identidade EXATA: só o par UUID + `public_id` determinístico conta como
    // "já enviado". Par divergente = STALE (reenviado abaixo); linha fixture
    // sem destino no plano atual = STALE irrecuperável → aborta e pede
    // `--purge` explícito (nada é apagado automaticamente).
    const productTargets = businessPlan.productImages.map(image => ({
      productId: demoProductId(businessPlan.businessId, image.productIndex),
      image,
    }));
    const expectedProductIds = new Set(productTargets.map(target => target.productId));
    const persistedProducts = await client.product.findMany({
      where: { id: { in: productTargets.map(target => target.productId) } },
      select: { id: true, imageUrl: true },
    });
    const persistedProductUrls = new Map(persistedProducts.map(row => [row.id, row.imageUrl]));
    // Varredura por TENANT só para achar fixture órfã (falha aberta: se a
    // leitura não devolver linhas, não há stale a reportar).
    const shopProducts = await client.product.findMany({
      where: { barbershopId: shopId },
      select: { id: true },
    });
    const staleProductIds = shopProducts
      .filter(row => row.id.startsWith(DEMO_MEDIA_PRODUCT_UUID_PREFIX))
      .filter(row => !expectedProductIds.has(row.id))
      .map(row => row.id);
    if (staleProductIds.length > 0) {
      throw new Error(
        `STALE entre execução anterior e esta: ${staleProductIds.length} produto(s) fixture ` +
          `de ${business.id} sem destino no plano de mídia atual (${staleProductIds.join(", ")}). ` +
          `O conserto é explícito: rode --purge (com --confirm) e depois o seed novamente.`,
      );
    }

    const photoTargets = businessPlan.photos.map(photo => ({
      mediaId: demoMediaPostMediaUuid(businessPlan.businessId, photo.fileKey),
      photo,
    }));
    const expectedMediaIds = new Set(photoTargets.map(target => target.mediaId));
    const persistedMedia = await client.postMedia.findMany({
      where: { id: { in: photoTargets.map(target => target.mediaId) } },
      select: { id: true, url: true, objectName: true, mimeType: true, size: true },
    });
    const persistedMediaById = new Map(persistedMedia.map(row => [row.id, row]));
    const shopMedia = await client.postMedia.findMany({
      where: { barbershopId: shopId },
      select: { id: true, objectName: true },
    });
    const staleMediaIds = shopMedia
      .filter(row => row.id.startsWith(`${DEMO_MEDIA_NAMESPACE}-`))
      .filter(row => !expectedMediaIds.has(row.id))
      .map(row => row.id);
    if (staleMediaIds.length > 0) {
      throw new Error(
        `STALE entre execução anterior e esta: ${staleMediaIds.length} foto(s) fixture ` +
          `de ${business.id} sem destino no plano de mídia atual (${staleMediaIds.join(", ")}). ` +
          `O conserto é explícito: rode --purge (com --confirm) e depois o seed novamente.`,
      );
    }

    // ── 2) processa e envia SÓ o que falta (upload antes da URL) ───────────
    const productUrls = new Map<string, string>();
    for (const target of productTargets) {
      const expectedPublicId = demoMediaProductPublicId(target.productId);
      const persistedUrl = persistedProductUrls.get(target.productId) ?? null;
      const persistedPublicId = persistedUrl
        ? demoMediaPublicIdFromUrl(
            storage,
            persistedUrl,
            DEMO_MEDIA_PRODUCT_PUBLIC_ID_PREFIX,
          )
        : null;
      if (persistedPublicId === expectedPublicId) {
        productUrls.set(target.productId, persistedUrl!);
        continue;
      }
      if (persistedUrl) {
        console.warn(
          `  ⚠️ ${businessPlan.folder}: produto ${target.productId} com public_id STALE ` +
            `(${persistedPublicId ?? "sem asset"} ≠ ${expectedPublicId}) — reenviando.`,
        );
      }
      const processed = await processDemoMediaProductImage(
        target.image.file.absolutePath,
        options.outputDirectory
          ? path.join(
              options.outputDirectory,
              `${businessPlan.businessId}-product-${target.image.productIndex}.webp`,
            )
          : undefined,
      );
      const upload = await storage.uploadBuffer(
        "demo-showcase/products",
        `${target.productId}.webp`,
        processed.buffer,
        processed.mimeType,
        { publicId: demoMediaProductPublicId(target.productId), overwrite: true },
      );
      productUrls.set(target.productId, upload.publicUrl);
      summary.productUploads += 1;
    }

    const mediaUrls = new Map<string, string>();
    const newMedia = new Map<string, { publicUrl: string; objectName: string; mimeType: string; size: number }>();
    for (const target of photoTargets) {
      const expectedObjectName = demoMediaPhotoPublicId(target.mediaId);
      const persisted = persistedMediaById.get(target.mediaId);
      const persistedPublicId = persisted?.url
        ? demoMediaPublicIdFromUrl(
            storage,
            persisted.url,
            DEMO_MEDIA_PHOTO_PUBLIC_ID_PREFIX,
          )
        : null;
      // Par EXATO UUID + public_id: qualquer divergência é stale e reenvia.
      if (
        persisted &&
        persisted.objectName === expectedObjectName &&
        persistedPublicId === expectedObjectName
      ) {
        mediaUrls.set(target.mediaId, persisted.url);
        continue;
      }
      if (persisted) {
        console.warn(
          `  ⚠️ ${businessPlan.folder}: foto ${target.mediaId} com par STALE ` +
            `(${persisted.objectName} / ${persistedPublicId ?? "sem asset"} ≠ ` +
            `${expectedObjectName}) — reenviando.`,
        );
      }
      const processed = await processDemoMediaPostImage(
        target.photo.file.absolutePath,
        options.outputDirectory
          ? path.join(
              options.outputDirectory,
              `${businessPlan.businessId}-gallery-${target.photo.index}.webp`,
            )
          : undefined,
      );
      const upload = await storage.uploadBuffer(
        "demo-showcase/media",
        `${target.mediaId}.webp`,
        processed.buffer,
        processed.mimeType,
        { publicId: demoMediaPhotoPublicId(target.mediaId), overwrite: true },
      );
      mediaUrls.set(target.mediaId, upload.publicUrl);
      newMedia.set(target.mediaId, { ...upload, mimeType: processed.mimeType });
      summary.galleryUploads += 1;
    }

    // ── 3) grava linhas (só depois de os bytes estarem no storage) ─────────
    await client.$transaction(async (tx: Tx) => {
      for (const target of productTargets) {
        const url = productUrls.get(target.productId);
        if (!url) throw new Error(`URL de produto ausente para ${target.productId}`);
        if ((persistedProductUrls.get(target.productId) ?? null) === url) continue;
        await tx.product.update({ where: { id: target.productId }, data: { imageUrl: url } });
      }

      for (const target of photoTargets) {
        const upload = newMedia.get(target.mediaId);
        const persisted = persistedMediaById.get(target.mediaId);
        const url = upload?.publicUrl ?? persisted?.url;
        const objectName = upload?.objectName ?? persisted?.objectName;
        if (!url || !objectName) {
          throw new Error(`Asset de galeria ausente para ${target.mediaId}`);
        }
        const data = {
          barbershopId: shopId,
          uploadedById: ownerId,
          url,
          objectName,
          mimeType: upload?.mimeType ?? persisted!.mimeType,
          size: upload?.size ?? persisted!.size,
          inGallery: true,
          title: target.photo.title,
          priceCents: target.photo.priceCents,
        };
        if (persisted) {
          // `createdAt` NÃO entra no update: a data escalonada é âncora da
          // primeira execução e uma reexecução não pode deslocar a galeria.
          await tx.postMedia.update({ where: { id: target.mediaId }, data });
        } else {
          await tx.postMedia.create({
            data: { id: target.mediaId, ...data, createdAt: target.photo.createdAt },
          });
        }
        summary.galleryPhotos += 1;
      }

      // As datas são escalonadas pela posição (postPhotoIndexes), mas a
      // IDENTIDADE (UUID) vem sempre do fileKey da foto primária.
      for (const postIndex of businessPlan.postPhotoIndexes) {
        const photo = businessPlan.photos[postIndex];
        const mediaId = demoMediaPostMediaUuid(businessPlan.businessId, photo.fileKey);
        const imageUrl = mediaUrls.get(mediaId);
        if (!imageUrl) throw new Error(`Imagem do post ${postIndex} ausente para ${businessPlan.businessId}`);

        const postId = demoMediaGalleryPostUuid(businessPlan.businessId, photo.fileKey);
        const copy = demoMediaGalleryPostCopy(businessPlan.businessId, postIndex);
        const data = {
          barbershopId: shopId,
          authorId: ownerId,
          type: "ANNOUNCEMENT" as const,
          title: copy.title,
          content: copy.content,
          imageUrl,
          // `imageAssetName` fica nulo: o asset pertence ao `PostMedia`
          // (`primaryMediaId`) e não à pasta `posts-art`.
          imageAssetName: null,
          status: "PUBLISHED" as const,
          postMode: "BOTH" as const,
          ctaText: "Agendar agora",
          format: "SQUARE" as const,
          paletteKey: "brand",
          primaryMediaId: mediaId,
        };
        const existing = await tx.feedPost.findUnique({
          where: { id: postId },
          select: { id: true },
        });
        if (existing) {
          await tx.feedPost.update({ where: { id: postId }, data });
        } else {
          await tx.feedPost.create({
            data: {
              id: postId,
              ...data,
              publishedAt: new Date(now.getTime() - (postIndex + 1) * 24 * 60 * 60 * 1000),
            },
          });
        }
        summary.galleryPosts += 1;
      }
    });

    summary.productsWithImage += productTargets.length;
    console.log(
      `[demo-showcase] mídia ${businessPlan.folder}: ${productTargets.length} produto(s) com foto, ` +
        `${businessPlan.photos.length} foto(s) na galeria, ${businessPlan.postPhotoIndexes.length} post(s) publicado(s).`,
    );
  }

  // Negócios SELECIONADOS sem plano de mídia: qualquer linha fixture ali veio
  // de uma execução anterior em que a pasta existia e ficou STALE. Também é
  // erro explícito — o seed nunca apaga linha sozinho.
  const plannedBusinessIds = new Set(plan.businesses.map(item => item.businessId));
  for (const business of options.businesses) {
    if (plannedBusinessIds.has(business.id)) continue;
    const shopId = shopIdFor(business);
    const orphanProducts = (
      await client.product.findMany({
        where: { barbershopId: shopId },
        select: { id: true },
      })
    )
      .filter(row => row.id.startsWith(DEMO_MEDIA_PRODUCT_UUID_PREFIX))
      .map(row => row.id);
    const orphanPhotos = (
      await client.postMedia.findMany({
        where: { barbershopId: shopId },
        select: { id: true },
      })
    )
      .filter(row => row.id.startsWith(`${DEMO_MEDIA_NAMESPACE}-`))
      .map(row => row.id);
    if (orphanProducts.length === 0 && orphanPhotos.length === 0) continue;
    throw new Error(
      `STALE entre execução anterior e esta: ${business.id} não tem pasta no plano de mídia ` +
        `atual, mas ainda tem ${orphanProducts.length} produto(s) e ${orphanPhotos.length} ` +
        `foto(s) fixture (${[...orphanProducts, ...orphanPhotos].join(", ")}). ` +
        `O conserto é explícito: rode --purge (com --confirm) e depois o seed novamente.`,
    );
  }

  return summary;
}

export async function seedDemoShowcase(
  options: DemoShowcaseSeedOptions & { assets: DemoShowcaseAssetReport[] },
): Promise<DemoShowcaseSeedReport> {
  const { client, hashProvider, storage, manifest, assets } = options;
  assertDemoShowcaseSeedAllowed();

  const manifestBusinesses = manifest.negocios;
  if (manifestBusinesses.length !== DEMO_SHOWCASE_BUSINESS_COUNT) {
    throw new Error(
      `Esperado ${DEMO_SHOWCASE_BUSINESS_COUNT} negócios no manifest, recebido ${manifestBusinesses.length}`,
    );
  }
  const excluded = manifestBusinesses.filter(business =>
    DEMO_SHOWCASE_SEGMENTS_WITHOUT_IMAGES.includes(business.segmento),
  );
  if (excluded.length > 0) {
    throw new Error(
      `Manifest contém segmentos sem material de imagem (excluídos do showcase): ${excluded
        .map(item => item.id)
        .join(", ")}`,
    );
  }
  for (const business of manifestBusinesses) {
    if (options.refresh) break;
    const asset = assets.find(item => item.businessId === business.id);
    if (!asset) throw new Error(`Asset processado ausente para ${business.id}`);
  }

  const businesses = filterDemoShowcaseBusinesses(manifestBusinesses, options.only ?? []);
  if (businesses.length === 0) {
    throw new Error(
      `Filtro --only sem correspondência no manifest (recebido: ${(options.only ?? []).join(", ")})`,
    );
  }

  const refresh = options.refresh ?? false;

  // Data civil de São Paulo e instante de referência do seed: a janela fiscal
  // (60 dias), a competência e as emissões derivam destes valores (nunca de
  // `Date.now()` dentro do helper).
  const fiscalToday = saoPauloCivilDate(new Date());
  const fiscalNow = new Date();

  // Planeja/inventaria a mídia ANTES do banco: erro de pasta, metadado ou
  // matching não pode deixar metade da fixture gravada. O escopo do catálogo
  // preserva os segmentos que já tinham produtos/categorias em `HEAD` e só
  // ativa os que eram vazios quando recebem fotos de produto.
  const preparedMedia = await prepareDemoShowcaseMedia({
    mediaDir: options.mediaDir ?? null,
    manifestBusinesses,
    outputDirectory: options.mediaOutputDirectory ?? null,
  });
  const productSegments = preparedMedia
    ? demoMediaProductSegments(preparedMedia.plan)
    : undefined;

  await preflightDemoShowcase(client, businesses);
  const passwordHash = refresh
    ? undefined
    : await hashProvider.hash(
        options.password ??
          (() => {
            throw new Error("Senha obrigatória para o seed normal do showcase");
          })(),
      );
  for (const business of businesses) {
    // Uma transação por negócio: a densidade grava ~10k linhas no total e a
    // transação interativa precisa caber no timeout do Prisma.
    await client.$transaction(
      async (tx: Tx) => {
        const refs = await upsertDemoBusiness(
          tx,
          business,
          passwordHash,
          refresh,
          demoShowcaseProductCategoriesForScope(business.segmento, productSegments),
        );
        await seedDemoShowcaseDensity(tx, {
          business,
          shopId: shopIdFor(business),
          ownerId: ownerIdFor(business),
          ownerName: refs.ownerName,
          staff: refs.staff,
          services: refs.services,
          refresh,
          mediaProductSegments: productSegments,
        });
        // NFS-e do showcase: depois da densidade (precisa dos atendimentos
        // CONCLUÍDOS) e na MESMA transação por negócio.
        await seedDemoShowcaseFiscal(tx, {
          business,
          shopId: shopIdFor(business),
          services: refs.services,
          today: fiscalToday,
          now: fiscalNow,
        });
        // Combos + promoções (ofertas): depois da densidade (precisa dos
        // clientes para os usos do voucher) e na MESMA transação por negócio.
        await seedDemoShowcaseOffers(tx, {
          business,
          shopId: shopIdFor(business),
          ownerId: ownerIdFor(business),
          services: refs.services,
        });
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
  }

  // Upload ANTES de gravar as URLs: se falhar, o banco fica sem logoUrl e a
  // próxima execução (idempotente) refez o upload sem deixar URL quebrada.
  // O refresh reancora os dados sem tocar nas imagens já publicadas.
  const uploads = new Map<string, DemoShowcaseUploadResult>();
  if (!refresh) {
    for (const business of businesses) {
      const asset = assets.find(item => item.businessId === business.id)!;
      uploads.set(business.id, await uploadDemoAssets(storage, business, asset));
    }

    await client.$transaction(
      async (tx: Tx) => {
        for (const business of businesses) {
          const asset = assets.find(item => item.businessId === business.id)!;
          await applyUploadedAssets(
            tx,
            business,
            uploads.get(business.id)!,
            asset.banner.accentColor,
            ownerIdFor(business),
          );
        }
      },
      // 16 tenants × (update + 2 upserts) passam de 5 s no banco local sob
      // carga — o timeout padrão derrubava o seed com P2028.
      { timeout: 120_000, maxWait: 10_000 },
    );
  }

  // Imagens de REFERÊNCIA (fase opcional): bytes opacos de `exemplos/` →
  // upload privado → linha ATTACHED.
  //
  // A passada roda **também no `--refresh`**: o refresh apaga os agendamentos
  // futuros (CASCADE apaga as linhas) e a passada recria as linhas no banco.
  // No storage nada é sobrescrito (`overwrite: false`) e, quando o asset já
  // existe (public_id determinístico), o erro "already exists" é tratado como
  // sucesso — reuso sem reenvio. Ids de linha novos recebem assets próprios.
  const referenceImageCandidates: DemoReferenceImagesLegacyCandidate[] = [];
  for (const business of businesses) {
    const shopId = shopIdFor(business);
    const summary = await seedDemoReferenceImages({
      client,
      storage,
      business,
      shopId,
      examplesDir: options.examplesDir ?? null,
      // A limpeza é global: espera TODOS os negócios selecionados criarem
      // e confirmarem as linhas novas antes de remover qualquer legado.
      cleanupLegacyAssets: false,
    });
    referenceImageCandidates.push({ shopId, summary });
  }

  const legacyCleanup = await cleanupDemoReferenceImageLegacyAssets(
    client,
    storage,
    referenceImageCandidates,
  );
  if (
    legacyCleanup.removed > 0 ||
    legacyCleanup.retained > 0 ||
    legacyCleanup.blockedBy.length > 0 ||
    legacyCleanup.notes.length > 0
  ) {
    console.log(
      `[demo-showcase] referências: confirmação global — ` +
        `${legacyCleanup.legacyRemoved} asset(s) legado(s) removido(s), ` +
        `${legacyCleanup.obsoleteRemoved} asset(s) obsoleto(s) removido(s), ` +
        `${legacyCleanup.retained} legado(s) mantido(s) por linha viva` +
        (legacyCleanup.blockedBy.length > 0
          ? `; bloqueado por: ${legacyCleanup.blockedBy.join(", ")}`
          : "") +
        (legacyCleanup.notes.length > 0 ? ` (${legacyCleanup.notes.join(" | ")})` : ""),
    );
  }

  for (const candidate of referenceImageCandidates) {
    const { summary } = candidate;
    if (
      summary.planned > 0 ||
      summary.created > 0 ||
      summary.migrated > 0 ||
      summary.failed > 0 ||
      summary.notes.length > 0
    ) {
      const assetsInfo =
        summary.planned > 0
          ? ` — assets referenciados: ${summary.assetsBefore} → ${summary.assetsAfter} ` +
            `(linhas ATTACHED: ${summary.attachedAfter}; legados: ` +
            `${summary.legacyCandidates} detectado(s), ${summary.legacyRemoved} apagado(s); ` +
            `obsoletos: ${summary.obsoleteCandidates} detectado(s), ` +
            `${summary.obsoleteRemoved} apagado(s))`
          : "";
      console.log(
        `[demo-showcase] ${summary.businessId}: imagens de referência — ` +
          `${summary.created} linha(s) criada(s) (${summary.createdCompleted} concluídas + ` +
          `${summary.createdFuture} futuras), ${summary.existing} já existente(s), ` +
          `${summary.uploads} upload(s) novo(s) em ${summary.uploadAttempts} chamada(s), ` +
          `${summary.reused} reuso(s) de asset já no storage, ` +
          `${summary.migrated} migrada(s) para asset próprio, ` +
          `${summary.deletedSkipped} apagada(s) não ressuscitada(s), ` +
          `${summary.skipped} pulada(s), ${summary.failed} falha(s)` +
          assetsInfo +
          (summary.notes.length > 0 ? ` (${summary.notes.join(" | ")})` : ""),
      );
    }
  }

  // Fase de MÍDIA (`--media=<dir>`): fotos de produto, galeria e posts.
  // Depois dos produtos existirem (densidade) e com upload ANTES da URL.
  const mediaSummary = await seedDemoShowcaseMedia({
    client,
    storage,
    prepared: preparedMedia,
    outputDirectory: options.mediaOutputDirectory ?? null,
    businesses,
    manifestBusinesses,
  });
  if (mediaSummary) {
    console.log(
      `[demo-showcase] mídia: ${mediaSummary.productsWithImage} produto(s) com foto ` +
        `(${mediaSummary.productUploads} upload(s) novo(s)), ` +
        `${mediaSummary.galleryPhotos} foto(s) de galeria (${mediaSummary.galleryUploads} novo(s)), ` +
        `${mediaSummary.galleryPosts} post(s) publicado(s).`,
    );
  }

  const report: DemoShowcaseSeedReport = {
    businesses: [],
    guessedAssets: businesses
      .filter(item => item.confirmar)
      .map(item => ({ id: item.id, name: displayBusinessName(item) })),
    ignoredExtras: businesses
      .filter(item => item.extras.length > 0)
      .map(item => ({ id: item.id, files: item.extras })),
    storageProvider: storageProviderLabel(storage),
  };

  for (const business of businesses) {
    const counts = await countBusinessData(client, business);
    const upload = uploads.get(business.id);
    const persistedAssets = upload
      ? null
      : await client.barbershop.findUnique({
          where: { id: shopIdFor(business) },
          select: {
            logoUrl: true,
            logoPublicId: true,
            pageTheme: { select: { coverUrl: true, coverPublicId: true } },
          },
        });
    const logoUrl = upload?.logoUrl ?? persistedAssets?.logoUrl ?? "";
    const logoPublicId = upload?.logoPublicId ?? persistedAssets?.logoPublicId ?? "";
    const coverUrl = upload?.coverUrl ?? persistedAssets?.pageTheme?.coverUrl ?? "";
    const coverPublicId = upload?.coverPublicId ?? persistedAssets?.pageTheme?.coverPublicId ?? "";
    report.businesses.push({
      id: business.id,
      name: displayBusinessName(business),
      segment: business.segmento,
      shopId: shopIdFor(business),
      logoUrl,
      logoPublicId,
      coverUrl,
      coverPublicId,
      confirmar: business.confirmar,
      ...counts,
    });
  }

  return report;
}

function storageProviderLabel(storage: IStorageProvider): string {
  const name = storage.constructor?.name ?? "IStorageProvider";
  if (name.includes("Cloudinary")) return "Cloudinary (ImageStorageProvider)";
  if (name.includes("Local")) return "Armazenamento local de dev";
  return name;
}

/**
 * Remove dependentes com FK RESTRICT antes de excluir o tenant. As demais
 * relações são CASCADE/SET NULL pelo próprio schema. A lista é explícita e
 * cada DELETE é limitado ao UUID do tenant demo selecionado.
 */
async function deleteDemoShowcaseTenantRows(tx: Tx, shopId: string): Promise<void> {
  const tables = [
    "appointment_product_reservations",
    "inventory_receipts",
    "stock_movements",
    "retail_sale_lines",
    "retail_sales",
    "fiado_adjustments",
    "fiados",
    "client_packages",
    "service_packages",
    "commission_entries",
    "queue",
    "appointments",
    "products",
    "services",
    "users",
  ] as const;

  for (const table of tables) {
    await tx.$executeRaw`
      DELETE FROM ${Prisma.raw(`"${table}"`)}
      WHERE "barbershopId" = ${shopId}::uuid
    `;
  }
}

/** Plano do que um `--purge --confirm` removeria — devolvido pelo DRY-RUN. */
export interface DemoShowcasePurgePlan {
  /** Combos (`service_combos`) dos tenants-alvo (inclusive soft-deleted). */
  combos: number;
  /** Promoções/cupons (`vouchers`) dos tenants-alvo. */
  promotions: number;
  /** Linhas de imagem de referência (`appointment_reference_images`). */
  referenceLines: number;
  /** Assets privados distintos (`public_id`) dessas linhas, no storage. */
  privateAssets: number;
  /** Fotos de galeria (`post_media`, fase de mídia). */
  galleryPhotos: number;
  /** Assets públicos distintos (`public_id`) dessas fotos, no storage. */
  galleryAssets: number;
  /** Produtos com `imageUrl` (fase de mídia) — apagados junto com o tenant. */
  productImages: number;
  /** `combo_items` removidos em cascata pelos combos/serviços do tenant. */
  comboItems: number;
  /**
   * `combo_items` ÓRFÃOS (combo ou serviço inexistente) alcançáveis pelo
   * tenant — removidos junto, porque ainda há um FK vivo apontando para ele.
   */
  orphanComboItems: number;
  /** Uma linha por tenant fixture selecionado (nenhum fora do showcase). */
  tenants: Array<{
    id: string;
    name: string;
    combos: number;
    promotions: number;
    referenceLines: number;
    privateAssets: number;
    galleryPhotos: number;
    galleryAssets: number;
    productImages: number;
    comboItems: number;
  }>;
}

export interface DemoShowcasePurgeResult {
  purged: number;
  skipped: number;
  leftovers: Record<string, number>;
  /** Presente apenas no DRY-RUN (`--purge` sem `--confirm`). */
  plan?: DemoShowcasePurgePlan;
}

/**
 * Contagens REAIS do que o purge removeria, sempre restritas aos UUIDs
 * fixture: nenhum tenant fora do showcase entra no plano. Cada DELETE é
 * replicado aqui como contagem, para o dry-run mostrar o mesmo recorte do
 * que o `--confirm` executaria.
 */
async function buildDemoShowcasePurgePlan(
  client: AnyClient,
  storage: IStorageProvider,
  shops: Array<{ id: string; name: string }>,
): Promise<DemoShowcasePurgePlan> {
  const tenants: DemoShowcasePurgePlan["tenants"] = [];
  let privateAssets = 0;
  let orphanComboItems = 0;
  let galleryPhotos = 0;
  let galleryAssets = 0;
  let productImages = 0;

  for (const shop of shops) {
    const referenceRows = await client.appointmentReferenceImage.findMany({
      where: { barbershopId: shop.id },
      select: { publicId: true },
    });
    const galleryCandidates = await client.postMedia.findMany({
      where: { barbershopId: shop.id },
      select: { id: true, objectName: true },
    });
    const galleryRows = galleryCandidates.filter(isDemoMediaGalleryFixtureRow);
    const galleryAssetCount = new Set(
      galleryRows.map(row => row.objectName).filter(Boolean),
    ).size;
    const productCandidates = await client.product.findMany({
      where: {
        barbershopId: shop.id,
        imageUrl: { not: null },
      },
      select: { id: true, imageUrl: true },
    });
    const productImageCount = productCandidates.filter(
      row => demoMediaProductFixturePublicId(storage, row) !== null,
    ).length;
    galleryPhotos += galleryRows.length;
    galleryAssets += galleryAssetCount;
    productImages += productImageCount;
    // `combo_items` não tem barbershopId: escopo via combo OU serviço do
    // tenant (as duas cascatas que o purge dispara).
    const comboItemRows = await client.$queryRaw<Array<{ count: number }>>`
      SELECT count(*)::int AS count
      FROM combo_items ci
      LEFT JOIN service_combos sc ON sc.id = ci."comboId"
      LEFT JOIN services s ON s.id = ci."serviceId"
      WHERE sc."barbershopId" = ${shop.id} OR s."barbershopId" = ${shop.id}`;
    const orphanRows = await client.$queryRaw<Array<{ count: number }>>`
      SELECT count(*)::int AS count
      FROM combo_items ci
      LEFT JOIN service_combos sc ON sc.id = ci."comboId"
      LEFT JOIN services s ON s.id = ci."serviceId"
      WHERE (sc.id IS NULL OR s.id IS NULL)
        AND (sc."barbershopId" = ${shop.id} OR s."barbershopId" = ${shop.id})`;

    const assetCount = new Set(
      referenceRows.map(row => row.publicId).filter(Boolean),
    ).size;
    privateAssets += assetCount;
    orphanComboItems += orphanRows[0]?.count ?? 0;
    tenants.push({
      id: shop.id,
      name: shop.name,
      combos: await client.serviceCombo.count({ where: { barbershopId: shop.id } }),
      promotions: await client.voucher.count({ where: { barbershopId: shop.id } }),
      referenceLines: referenceRows.length,
      privateAssets: assetCount,
      galleryPhotos: galleryRows.length,
      galleryAssets: galleryAssetCount,
      productImages: productImageCount,
      comboItems: comboItemRows[0]?.count ?? 0,
    });
  }

  return {
    combos: tenants.reduce((sum, row) => sum + row.combos, 0),
    promotions: tenants.reduce((sum, row) => sum + row.promotions, 0),
    referenceLines: tenants.reduce((sum, row) => sum + row.referenceLines, 0),
    privateAssets,
    galleryPhotos,
    galleryAssets,
    productImages,
    comboItems: tenants.reduce((sum, row) => sum + row.comboItems, 0),
    orphanComboItems,
    tenants,
  };
}

export async function purgeDemoShowcase(
  client: AnyClient,
  storage: IStorageProvider,
  businesses: DemoShowcaseManifestBusiness[],
  confirm: boolean,
): Promise<DemoShowcasePurgeResult> {
  assertDemoShowcaseSeedAllowed();

  const targetIds = businesses.map(shopIdFor);
  const existingShops = await client.barbershop.findMany({
    where: { id: { in: targetIds } },
    select: { id: true, name: true, businessSegment: true, logoPublicId: true, pageTheme: { select: { coverPublicId: true } } },
  });

  const mismatches = existingShops.filter(shop => {
    const business = businesses.find(item => shopIdFor(item) === shop.id);
    if (!business) return true;
    return (
      !acceptedDemoNames(displayBusinessName(business)).includes(shop.name) ||
      shop.businessSegment !== business.segmento
    );
  });
  if (mismatches.length > 0) {
    throw new Error(
      `Purge abortado; UUID fixture divergente: ${mismatches.map(item => `${item.id} (${item.name})`).join(", ")}`,
    );
  }

  if (!confirm) {
    return {
      purged: 0,
      skipped: existingShops.length,
      leftovers: {},
      plan: await buildDemoShowcasePurgePlan(client, storage, existingShops),
    };
  }

  // Assets PRIVADOS das imagens de referência: coletados ANTES do cascade
  // (apagar o tenant apaga a linha e deixaria o asset órfão no Cloudinary).
  const referenceImagePublicIds = await client.appointmentReferenceImage.findMany({
    where: { barbershopId: { in: targetIds } },
    select: { publicId: true },
  });

  // Assets PÚBLICOS da fase de mídia: `PostMedia.objectName` (galeria) e o
  // `public_id` derivado da URL do produto. Também ANTES do cascade — as
  // linhas morrem com o tenant e deixariam os assets órfãos no storage.
  const galleryCandidates = await client.postMedia.findMany({
    where: { barbershopId: { in: targetIds } },
    select: { id: true, objectName: true },
  });
  const galleryPublicIds = [
    ...new Set(
      galleryCandidates
        .filter(isDemoMediaGalleryFixtureRow)
        .map(row => row.objectName)
        .filter(Boolean),
    ),
  ];
  const productCandidates = await client.product.findMany({
    where: {
      barbershopId: { in: targetIds },
      imageUrl: { not: null },
    },
    select: { id: true, imageUrl: true },
  });
  const productPublicIds = productCandidates
    .map(row => demoMediaProductFixturePublicId(storage, row))
    .filter((value): value is string => Boolean(value));

  for (const shop of existingShops) {
    const business = businesses.find(item => shopIdFor(item) === shop.id)!;
    const expectedLogoId = imageSpecPublicId(shop.id, LOGO_IMAGE_SPEC);
    const expectedCoverId = imageSpecPublicId(shop.id, COVER_IMAGE_SPEC);
    if (shop.logoPublicId && shop.logoPublicId !== expectedLogoId) {
      throw new Error(`LogoPublicId não pertence ao fixture ${business.id}: ${shop.logoPublicId}`);
    }
    if (shop.pageTheme?.coverPublicId && shop.pageTheme.coverPublicId !== expectedCoverId) {
      throw new Error(`CoverPublicId não pertence ao fixture ${business.id}: ${shop.pageTheme.coverPublicId}`);
    }
  }

  for (const shop of existingShops) {
    await client.$transaction(async (tx: Tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_barbershop_id', ${shop.id}, TRUE)`;
      // Tráfego da página pública não tem FK (chave textual `b:<shopId>`) —
      // apaga explicitamente para não deixar órfãos.
      const trafficTarget = `b:${shop.id}`;
      await tx.salonTrafficOriginDaily.deleteMany({ where: { target: trafficTarget } });
      await tx.salonTrafficSectionDaily.deleteMany({ where: { target: trafficTarget } });
      await tx.salonTrafficHourly.deleteMany({ where: { target: trafficTarget } });
      await tx.salonTrafficDaily.deleteMany({ where: { target: trafficTarget } });
      await deleteDemoShowcaseTenantRows(tx, shop.id);
      await tx.barbershop.delete({ where: { id: shop.id } });
    });
  }

  for (const shop of existingShops) {
    await storage.deleteObject(imageSpecPublicId(shop.id, LOGO_IMAGE_SPEC)).catch(() => undefined);
    await storage.deleteObject(imageSpecPublicId(shop.id, COVER_IMAGE_SPEC)).catch(() => undefined);
  }

  // Mídia: fotos de galeria e de produto (mesmos `public_id`s da fase).
  // BLOCO D: dupla trava — par UUID + public_id exatos (filtro acima) e
  // raiz `demo-showcase/` (nenhum asset fora da fase entra no delete).
  const mediaAssets = [...galleryPublicIds, ...productPublicIds].filter(
    isDemoMediaFixtureAsset,
  );
  for (const publicId of mediaAssets) {
    await storage.deleteObject(publicId).catch(() => undefined);
  }

  // Mesma lógica para os assets privados (o port `IPrivateImageStorage` é a
  // mesma implementação; só usa o método quando ele existe — 404 = OK).
  const privateStorage = storage as Partial<IPrivateImageStorage>;
  if (typeof privateStorage.deletePrivateObject === "function") {
    for (const row of referenceImagePublicIds) {
      await privateStorage.deletePrivateObject(row.publicId).catch(() => undefined);
    }
  }

  // Auditoria: denuncia qualquer linha órfã por tenant (nada deve sobrar).
  const leftovers = await scanDemoShowcaseLeftovers(client, targetIds);

  return { purged: existingShops.length, skipped: 0, leftovers };
}

/** Conta resíduos por tabela para os UUIDs fixture (vazio = purge completo). */
async function scanDemoShowcaseLeftovers(
  client: AnyClient,
  targetIds: string[],
): Promise<Record<string, number>> {
  const leftovers: Record<string, number> = {};
  if (targetIds.length === 0) return leftovers;

  const scopedTables = await client.$queryRaw<Array<{ table_name: string }>>`
    SELECT table_name::text AS table_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND column_name = 'barbershopId'
    ORDER BY table_name
  `;
  for (const { table_name: table } of scopedTables) {
    if (!/^[a-z0-9_]+$/u.test(table)) {
      throw new Error(`Nome de tabela inesperado na auditoria de purge: ${table}`);
    }
    const rows = await client.$queryRaw<Array<{ count: number }>>`
      SELECT count(*)::int AS count
      FROM ${Prisma.raw(`"${table}"`)}
      WHERE "barbershopId" = ANY(${targetIds})`;
    const count = rows[0]?.count ?? 0;
    if (count > 0) leftovers[table] = count;
  }

  // voucher_usages não tem barbershopId — escopo via vouchers do tenant.
  const usageRows = await client.$queryRaw<Array<{ count: number }>>`
    SELECT count(*)::int AS count
    FROM voucher_usages vu
    INNER JOIN vouchers v ON v.id = vu."voucherId"
    WHERE v."barbershopId" = ANY(${targetIds})`;
  const usageCount = usageRows[0]?.count ?? 0;
  if (usageCount > 0) leftovers.voucher_usages = usageCount;

  const trafficTargets = targetIds.map(id => `b:${id}`);
  const trafficTables = [
    "salon_traffic_daily",
    "salon_traffic_hourly",
    "salon_traffic_section_daily",
    "salon_traffic_origin_daily",
  ] as const;
  for (const table of trafficTables) {
    const rows = await client.$queryRaw<Array<{ count: number }>>`
      SELECT count(*)::int AS count
      FROM ${Prisma.raw(table)}
      WHERE target = ANY(${trafficTargets})`;
    const count = rows[0]?.count ?? 0;
    if (count > 0) leftovers[table] = count;
  }

  return leftovers;
}

async function headImage(url: string): Promise<{ status: number; contentType: string }> {
  const response = await fetch(url, { method: "HEAD", redirect: "follow" });
  return {
    status: response.status,
    contentType: response.headers.get("content-type") ?? "",
  };
}

/**
 * BLOCO C: limite da galeria contando TODAS as linhas `inGallery = true` do
 * salão — inclusive as de terceiros (upload pela própria API). Retorna a
 * falha do verify ou `null` quando cabe no espelho do `GALLERY_MAX_PHOTOS`.
 */
export function demoMediaGalleryLimitFailure(
  businessId: string,
  inGalleryTotal: number,
): string | null {
  if (inGalleryTotal <= DEMO_MEDIA_GALLERY_MAX_PHOTOS) return null;
  return (
    `${businessId}: galeria com ${inGalleryTotal} linha(s) inGallery=true ` +
    `(incluindo terceiros) acima do limite ${DEMO_MEDIA_GALLERY_MAX_PHOTOS}`
  );
}

async function getJson(url: string): Promise<any> {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) {
    throw new Error(`GET ${url} falhou: HTTP ${response.status}`);
  }
  const payload = (await response.json()) as { data?: unknown } | unknown;
  if (payload && typeof payload === "object" && "data" in payload) {
    return (payload as { data?: unknown }).data ?? payload;
  }
  return payload;
}

interface DemoHttpJsonResult {
  status: number;
  body: any;
}

async function requestDemoJson(
  url: string,
  init?: RequestInit,
): Promise<DemoHttpJsonResult> {
  const response = await fetch(url, { redirect: "follow", ...init });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

async function loginDemoShowcaseOwner(
  baseUrl: string,
  email: string,
  password: string,
): Promise<string> {
  const loginUrl = `${baseUrl}/auth/login`;
  const request = () =>
    requestDemoJson(loginUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password, rememberMe: false }),
    });

  let response = await request();
  if (response.status === 429) {
    // O limite padrão de login é 10/min por IP. Em dev, a rota oficial de
    // reset limpa somente o contador do e-mail demonstrativo.
    await requestDemoJson(`${baseUrl}/dev/reset-rate-limit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email }),
    }).catch(() => undefined);
    response = await request();
  }
  if (response.status !== 200) {
    throw new Error(`Login do owner falhou para ${email}: HTTP ${response.status}`);
  }
  const accessToken = response.body?.accessToken;
  if (typeof accessToken !== "string" || accessToken.length === 0) {
    throw new Error(`Login do owner não retornou accessToken para ${email}`);
  }
  return accessToken;
}

function countPrivateResponseItems(body: unknown): number {
  if (Array.isArray(body)) return body.length;
  if (!body || typeof body !== "object") return 0;

  const envelope = body as { data?: unknown; meta?: { total?: unknown } };
  if (typeof envelope.meta?.total === "number" && Number.isFinite(envelope.meta.total)) {
    return envelope.meta.total;
  }
  const data = "data" in envelope ? envelope.data : body;
  if (Array.isArray(data)) return data.length;
  if (data && typeof data === "object") {
    for (const key of ["items", "appointments", "clients", "products", "sales", "goals"]) {
      const value = (data as Record<string, unknown>)[key];
      if (Array.isArray(value)) return value.length;
    }
    return 1;
  }
  return 0;
}

async function requestDemoPrivateScreen(
  baseUrl: string,
  screen: DemoShowcasePrivateScreen,
  path: string,
  accessToken: string,
): Promise<DemoShowcasePrivateScreenResult> {
  const response = await requestDemoJson(`${baseUrl}${path}`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  return {
    screen,
    status: response.status,
    itemCount: countPrivateResponseItems(response.body),
    applicable: true,
  };
}

/**
 * Erro de verificação que carrega os relatórios PARCIAIS: todas as checagens
 * rodaram para todos os negócios antes de falhar (as falhas pré-existentes —
 * sobreposições e receita mês a mês — não abortam mais no primeiro tenant).
 */
export class DemoShowcaseVerificationError extends Error {
  readonly reports: DemoShowcaseVerificationReport[];
  constructor(message: string, reports: DemoShowcaseVerificationReport[]) {
    super(message);
    this.name = "DemoShowcaseVerificationError";
    this.reports = reports;
  }
}

export async function verifyDemoShowcase(
  client: AnyClient,
  manifest: DemoShowcaseManifest,
  apiBaseUrl: string,
  only: string[] = [],
  password?: string,
  storage?: unknown,
  mediaDir?: string | null,
): Promise<DemoShowcaseVerificationReport[]> {
  const baseUrl = apiBaseUrl.replace(/\/+$/u, "");
  const reports: DemoShowcaseVerificationReport[] = [];
  const businesses = filterDemoShowcaseBusinesses(manifest.negocios, only);
  if (businesses.length === 0) {
    throw new Error(`Filtro --only sem correspondência no manifest (recebido: ${only.join(", ")})`);
  }
  if (!password) {
    throw new Error(
      "A verificação privada exige SEED_DEMO_SHOWCASE_PASSWORD para autenticar o owner de cada negócio.",
    );
  }

  const now = new Date();
  const today = saoPauloCivilDate(now);
  const overlapFailures: string[] = [];
  const momFailures: string[] = [];
  const privateFailures: string[] = [];
  const mediaFailures: string[] = [];

  // ── Fase de mídia: o inventário e o plano inteiro são refeitos aqui (falha
  // se algum arquivo ficar SEM destino) e viram a expectativa por negócio. ────
  const preparedMedia = await prepareDemoShowcaseMedia({
    mediaDir: mediaDir ?? null,
    manifestBusinesses: manifest.negocios,
    now,
  });
  const mediaPlan: DemoMediaPlan | null = preparedMedia?.plan ?? null;
  if (mediaPlan) {
    console.log(
      `[demo-showcase] verify mídia: ${mediaPlan.report.length} arquivo(s) planejado(s)`,
    );
    // BLOCO C: aviso do plano = arquivo SEM destino (pareamento perdido,
    // foto além do limite). No verify isso é falha, não é informativo.
    for (const warning of mediaPlan.warnings) {
      mediaFailures.push(`arquivo sem destino: ${warning}`);
    }
  }

  // GET /offers tem rate limit próprio da rota (10/min por IP, fixo em todos
  // os ambientes). O verify varre os 16 negócios em sequência: sem espaçar,
  // o 11º chamaria 429. 7s entre chamadas ⇒ no máximo 9 por janela de 1 min.
  const OFFERS_MIN_INTERVAL_MS = 7_000;
  let lastOffersAt = 0;

  for (const business of businesses) {
    const shopId = shopIdFor(business);
    const shop = await client.barbershop.findUnique({
      where: { id: shopId },
      select: {
        id: true,
        name: true,
        businessSegment: true,
        approvalStatus: true,
        logoUrl: true,
        pageTheme: { select: { coverUrl: true, coverPublicId: true, coverOverlay: true, accentColor: true } },
      },
    });
    if (!shop) throw new Error(`Negócio fixture não encontrado: ${business.id}`);
    if (shop.approvalStatus !== "APPROVED") {
      throw new Error(`Negócio não aprovado para ${business.id}: ${shop.approvalStatus}`);
    }
    if (shop.businessSegment !== business.segmento) {
      throw new Error(
        `Segmento divergente para ${business.id}: ${shop.businessSegment} ≠ ${business.segmento}`,
      );
    }
    if (!shop.logoUrl) throw new Error(`logoUrl ausente para ${business.id}`);
    if (!shop.pageTheme?.coverUrl) throw new Error(`coverUrl ausente para ${business.id}`);
    if (shop.pageTheme.coverOverlay !== DEMO_SHOWCASE_COVER_OVERLAY) {
      throw new Error(`coverOverlay diferente de 40 para ${business.id}`);
    }

    const counts = await countBusinessData(client, business);
    if (counts.serviceCount < 6 || counts.serviceCount > 10) {
      throw new Error(
        `Serviços fora da faixa 6–10 para ${business.id}: ${counts.serviceCount}`,
      );
    }
    if (counts.professionalCount <= 0) throw new Error(`Sem profissionais para ${business.id}`);
    if (counts.clientCount < 25 || counts.clientCount > 40) {
      throw new Error(`Clientes fora da faixa 25–40 para ${business.id}: ${counts.clientCount}`);
    }
    if (counts.appointmentCount < 250) {
      throw new Error(`Agenda densa insuficiente para ${business.id}: ${counts.appointmentCount}`);
    }
    if (counts.todayIsOpen && counts.appointmentsToday <= 0) {
      throw new Error(`Sem agendamentos hoje para ${business.id}`);
    }
    if (counts.tomorrowIsOpen && counts.appointmentsTomorrow <= 0) {
      throw new Error(`Sem agendamentos amanhã para ${business.id}`);
    }
    if (counts.showcaseCount <= 0) throw new Error(`Sem showcase publicado para ${business.id}`);

    // ── Ofertas: combos, promoções e uso real (Fase 3, passo 2) ─────────────
    // Segmentos com publicidade restrita (ex.: advocacia) não têm ofertas.
    const offersExpected = !getSegmentConfig(business.segmento).advertisingRestricted;
    if (offersExpected) {
      if (counts.comboCount <= 0) throw new Error(`Sem combo para ${business.id}`);
      if (counts.promotionCount <= 0) throw new Error(`Sem promoção para ${business.id}`);
      const usedVoucherCount = await client.voucher.count({
        where: { barbershopId: shopId, deletedAt: null, usedCount: { gt: 0 } },
      });
      if (usedVoucherCount <= 0) {
        throw new Error(`Nenhuma promoção com usedCount > 0 para ${business.id}`);
      }
    } else if (counts.comboCount > 0 || counts.promotionCount > 0) {
      throw new Error(`Segmento sem ofertas tem combo/promoção para ${business.id}`);
    }

    // ── Imagens de referência: quantidade e 1 asset POR LINHA (Opção B) ─────
    const referencePlans = referenceImagePlansFor(business);
    let referenceRows: Array<{ id: string; publicId: string; format: string }> = [];
    /** `public_id`s vivos da fixture deste negócio (comparados com o storage). */
    const liveFixturePublicIds = new Set<string>();
    if (referencePlans.length > 0) {
      if (counts.referenceImageCount <= 0) {
        throw new Error(`Sem imagem de referência para ${business.id}`);
      }
      if (
        counts.referenceImageCount !==
        counts.referenceImageCompletedCount + counts.referenceImageFutureCount
      ) {
        throw new Error(
          `Referências fora de conta para ${business.id}: ` +
            `${counts.referenceImageCount} ≠ ${counts.referenceImageCompletedCount} + ` +
            `${counts.referenceImageFutureCount}`,
        );
      }
      referenceRows = await client.appointmentReferenceImage.findMany({
        where: { barbershopId: shopId, status: "ATTACHED", deletedAt: null },
        select: { id: true, publicId: true, format: true },
      });
      if (referenceRows.length !== counts.referenceImageCount) {
        throw new Error(
          `Contagem de referências divergente para ${business.id}: ` +
            `${referenceRows.length} ≠ ${counts.referenceImageCount}`,
        );
      }
      const distinctAssets = new Set(referenceRows.map(row => row.publicId));
      if (distinctAssets.size !== referenceRows.length) {
        throw new Error(
          `Asset compartilhado entre linhas para ${business.id}: ` +
            `${referenceRows.length} linhas → ${distinctAssets.size} assets (esperado 1:1)`,
        );
      }
      for (const publicId of distinctAssets) liveFixturePublicIds.add(publicId);
    } else if (counts.referenceImageCount > 0) {
      throw new Error(`Sem catálogo de referência mas há linhas para ${business.id}`);
    }

    // Reconciliação real com o Cloudinary: no namespace exclusivo da fixture,
    // deve existir EXATAMENTE um asset por linha viva — para QUALQUER negócio
    // selecionado (os 16), inclusive os sem catálogo, onde o esperado é zero.
    // Assim o verify falha tanto para asset ausente no storage quanto para
    // asset obsoleto deixado por um refresh cujo id de linha mudou.
    const privateFixtureStorage = storage as
      | Partial<DemoReferenceImagesStorage>
      | null
      | undefined;
    const canListFixtureAssets =
      typeof privateFixtureStorage?.listPrivateObjectIds === "function";
    if (canListFixtureAssets) {
      const fixtureAssetsInCloudinary = await privateFixtureStorage.listPrivateObjectIds!(
        demoReferenceImageFixturePrefix(shopId),
      );
      const assetComparison = compareDemoFixtureAssets(
        liveFixturePublicIds,
        fixtureAssetsInCloudinary,
      );
      if (!assetComparison.ok) {
        throw new Error(
          `Cloudinary e banco divergem para ${business.id}: ` +
            `${referenceRows.length} linha(s)/${liveFixturePublicIds.size} asset(s) no banco, ` +
            `${new Set(fixtureAssetsInCloudinary).size} asset(s) no Cloudinary ` +
            `(ausentes: ${assetComparison.missingInStorage.length}; ` +
            `obsoletos: ${assetComparison.obsoleteInStorage.length})`,
        );
      }
    } else if (referencePlans.length > 0) {
      // Com referências no banco o compare exige o storage real: sem listagem
      // privada (storage local de dev) a checagem não poderia ser feita.
      throw new Error(
        `storage sem listagem privada (verificação de referências exige Cloudinary) para ${business.id}`,
      );
    }

    // Distribuição de status da agenda (histórico realista).
    const completed = counts.appointmentsByStatus.COMPLETED ?? 0;
    const cancelled = counts.appointmentsByStatus.CANCELLED ?? 0;
    const noShow = counts.appointmentsByStatus.NO_SHOW ?? 0;
    if (completed < 100) throw new Error(`Poucos concluídos (${completed}) para ${business.id}`);
    if (cancelled < 20) throw new Error(`Poucos cancelados (${cancelled}) para ${business.id}`);
    if (noShow < 5) throw new Error(`Poucas faltas (${noShow}) para ${business.id}`);

    // Financeiro: caixa, comissões, despesas, metas de tráfego e avaliações.
    if (counts.ledgerCount < 50) throw new Error(`Ledger de caixa baixo (${counts.ledgerCount}) para ${business.id}`);
    if (counts.commissionCount < 50) throw new Error(`Comissões baixas (${counts.commissionCount}) para ${business.id}`);
    // Segmentos com publicidade restrita (ex.: advocacia) não gravam a
    // despesa de marketing — o piso cai de 20 para 18.
    const minExpenses = getSegmentConfig(business.segmento).advertisingRestricted ? 18 : 20;
    if (counts.expenseCount < minExpenses) {
      throw new Error(`Despesas baixas (${counts.expenseCount}) para ${business.id}`);
    }
    if (
      !getSegmentConfig(business.segmento).advertisingRestricted &&
      counts.reviewCount < 10
    ) {
      throw new Error(`Avaliações baixas (${counts.reviewCount}) para ${business.id}`);
    }
    if (counts.trafficVisits30d < 300) {
      throw new Error(`Tráfego 30d baixo (${counts.trafficVisits30d}) para ${business.id}`);
    }
    if (
      ["QUEUE_ONLY", "HYBRID"].includes(getSegmentConfig(business.segmento).suggestedOperationMode) &&
      counts.queueCount < 2
    ) {
      throw new Error(`Fila vazia (${counts.queueCount}) para ${business.id}`);
    }

    // Invariante: zero sobreposições de agenda por profissional.
    // Falha PRÉ-EXISTENTE (registrada em frontend/BACKLOG-TECNICO.md): coleta
    // em vez de abortar no primeiro tenant, para as demais checagens rodarem.
    if (counts.overlapCount > 0) {
      overlapFailures.push(`${counts.overlapCount} sobreposição(s) de agenda em ${business.id}`);
    }

    // Agenda viva: cada profissional com um atendimento em andamento; o
    // próximo dia aberto recebe seis horários confirmados por profissional.
    const presentation = demoAgendaPresentation({ business, today, now });
    const liveRows = await client.appointment.findMany({
      where: { barbershopId: shopId, date: civilDateToUtcDate(presentation.liveDate) },
      select: { status: true, staffId: true },
    });
    const inProgress = liveRows.filter(row => row.status === "CHECKED_IN");
    if (inProgress.length !== 2 || new Set(inProgress.map(row => row.staffId)).size !== 2) {
      throw new Error(
        `Agenda viva inválida para ${business.id} em ${presentation.liveDate}: ${inProgress.length} em atendimento`,
      );
    }

    const fullRows = await client.appointment.findMany({
      where: { barbershopId: shopId, date: civilDateToUtcDate(presentation.fullDate) },
      select: { status: true, staffId: true },
    });
    if (
      fullRows.length !== 12 ||
      fullRows.some(row => row.status !== "CONFIRMED")
    ) {
      throw new Error(
        `Agenda cheia inválida para ${business.id} em ${presentation.fullDate}: ${fullRows.length} linha(s)`,
      );
    }

    // Tendência obrigatória: mês corrente fatura mais que o anterior em TODOS
    // os negócios do showcase.
    if (!(counts.revenueCurrentMonth > counts.revenuePreviousMonth)) {
      momFailures.push(
        `${business.id} (atual ${counts.revenueCurrentMonth.toFixed(2)} ≤ anterior ${counts.revenuePreviousMonth.toFixed(2)})`,
      );
    }

    // Verificação privada autenticada com o owner real do tenant.
    const ownerEmail = demoShowcaseBusinessEmails(business)[0];
    const accessToken = await loginDemoShowcaseOwner(baseUrl, ownerEmail, password);
    const privateScreens: DemoShowcasePrivateScreenResult[] = [];
    const privateDefinitions: Array<{
      screen: DemoShowcasePrivateScreen;
      path: string;
      applicable: boolean;
    }> = [
      {
        screen: "agenda",
        path: `/appointments?barbershopId=${shopId}&limit=100&date=${presentation.liveDate}`,
        applicable: true,
      },
      {
        screen: "crm",
        path: `/crm/overview?barbershopId=${shopId}&compare=true`,
        applicable: true,
      },
      {
        screen: "caixa",
        path: `/barbershops/${shopId}/cash/summary?date=${today}`,
        applicable: true,
      },
      {
        screen: "estoque",
        path: `/products?barbershopId=${shopId}&limit=100`,
        applicable: business.segmento !== "LAW_FIRM",
      },
      {
        screen: "vendas",
        path: `/retail-sales?barbershopId=${shopId}&limit=100`,
        applicable: business.segmento !== "LAW_FIRM",
      },
      {
        screen: "metas",
        path: `/barbershops/${shopId}/goals`,
        applicable: true,
      },
    ];
    for (const definition of privateDefinitions) {
      if (!definition.applicable) {
        privateScreens.push({
          screen: definition.screen,
          status: null,
          itemCount: null,
          applicable: false,
        });
        continue;
      }
      const result = await requestDemoPrivateScreen(
        baseUrl,
        definition.screen,
        definition.path,
        accessToken,
      );
      privateScreens.push(result);
      if (result.status !== 200) {
        privateFailures.push(
          `${business.id}/${definition.screen}: HTTP ${result.status ?? "sem status"}`,
        );
      }
    }

    const logoHead = await headImage(shop.logoUrl);
    const coverHead = await headImage(shop.pageTheme.coverUrl);
    if (logoHead.status !== 200 || !logoHead.contentType.startsWith("image/")) {
      throw new Error(`Logo indisponível para ${business.id}: ${logoHead.status} ${logoHead.contentType}`);
    }
    if (coverHead.status !== 200 || !coverHead.contentType.startsWith("image/")) {
      throw new Error(`Capa indisponível para ${business.id}: ${coverHead.status} ${coverHead.contentType}`);
    }

    // HEAD (sem corpo) das URLs ASSINADAS das imagens de referência: o seed
    // nunca baixa bytes — só confirma que o asset privado responde 200.
    if (referenceRows.length > 0) {
      const privateStorage = storage as Partial<IPrivateImageStorage> | null | undefined;
      if (typeof privateStorage?.createSignedImageUrl !== "function") {
        throw new Error(
          `storage sem createSignedImageUrl (verificação de referências exige Cloudinary) para ${business.id}`,
        );
      }
      for (const row of referenceRows) {
        const signedUrl = await privateStorage.createSignedImageUrl(
          row.publicId,
          120,
          row.format === "jpeg" ? "jpg" : row.format,
        );
        const referenceHead = await headImage(signedUrl);
        if (referenceHead.status !== 200 || !referenceHead.contentType.startsWith("image/")) {
          throw new Error(
            `Referência indisponível para ${business.id} (${row.id}): ` +
              `HTTP ${referenceHead.status} ${referenceHead.contentType}`,
          );
        }
      }
    }

    // ── Mídia: foto de produto, galeria (DB + rota pública) e posts ────────
    if (mediaPlan) {
      const businessMediaPlan = mediaPlan.businesses.find(item => item.businessId === business.id);
      if (!businessMediaPlan) {
        // Negócio sem pasta `posts/` nem `products/`: o seed não pode ter
        // gravado mídia fixture. Linhas de terceiros (upload pela própria API)
        // não são do seed e ficam fora do escopo da verificação.
        const strayCandidates = await client.postMedia.findMany({
          where: { barbershopId: shopId },
          select: { id: true, objectName: true },
        });
        const strayFixturePhotos = strayCandidates.filter(
          isDemoMediaGalleryFixtureRow,
        ).length;
        if (strayFixturePhotos > 0) {
          mediaFailures.push(
            `${business.id}: ${strayFixturePhotos} foto(s) fixture de galeria sem plano de mídia`,
          );
        }
      } else {
        for (const image of businessMediaPlan.productImages) {
          const productId = demoProductId(business.id, image.productIndex);
          const product = await client.product.findUnique({
            where: { id: productId },
            select: { name: true, imageUrl: true },
          });
          if (!product) {
            mediaFailures.push(`${business.id}: produto fixture ausente (${productId})`);
            continue;
          }
          if (!product.imageUrl) {
            mediaFailures.push(
              `${business.id}: produto "${product.name}" sem imageUrl ` +
                `(foto planejada ${image.file.folder}/${image.file.fileName})`,
            );
            continue;
          }
          const productHead = await headImage(product.imageUrl);
          if (productHead.status !== 200 || !productHead.contentType.startsWith("image/")) {
            mediaFailures.push(
              `${business.id}: foto de produto "${product.name}" HTTP ${productHead.status} ${productHead.contentType}`,
            );
          }
        }

        const plannedPhotos = businessMediaPlan.photos;
        // Limite da galeria: TODAS as linhas `inGallery = true` do salão,
        // inclusive as de terceiros (upload pela própria API) — o espelho do
        // `GALLERY_MAX_PHOTOS` vale para a galeria real, não só pares fixture.
        const inGalleryTotal = await client.postMedia.count({
          where: { barbershopId: shopId, inGallery: true },
        });
        const limitFailure = demoMediaGalleryLimitFailure(business.id, inGalleryTotal);
        if (limitFailure) {
          mediaFailures.push(limitFailure);
        }
        // Só pares fixture UUID + public_id exatos: uploads feitos pela
        // própria API (`posts-media/…`) não pertencem ao plano do showcase.
        const galleryCandidates = await client.postMedia.findMany({
          where: { barbershopId: shopId },
          select: { id: true, objectName: true },
        });
        const galleryCount = galleryCandidates.filter(
          isDemoMediaGalleryFixtureRow,
        ).length;
        if (plannedPhotos.length === 0) {
          if (galleryCount > 0) {
            mediaFailures.push(
              `${business.id}: ${galleryCount} foto(s) de galeria sem pasta posts/ no plano de mídia`,
            );
          }
        } else {
          if (galleryCount < 1 || galleryCount > DEMO_MEDIA_GALLERY_MAX_PHOTOS) {
            mediaFailures.push(
              `${business.id}: galeria com ${galleryCount} foto(s) fora da faixa ` +
                `1–${DEMO_MEDIA_GALLERY_MAX_PHOTOS}`,
            );
          }
          if (galleryCount !== plannedPhotos.length) {
            mediaFailures.push(
              `${business.id}: galeria com ${galleryCount} foto(s), o plano de mídia espera ` +
                `${plannedPhotos.length}`,
            );
          }

          const photoIds = plannedPhotos.map(photo =>
            demoMediaPostMediaUuid(business.id, photo.fileKey),
          );
          const galleryRows = await client.postMedia.findMany({
            where: { id: { in: photoIds } },
            select: {
              id: true,
              url: true,
              title: true,
              priceCents: true,
              inGallery: true,
              barbershopId: true,
              mimeType: true,
              size: true,
              createdAt: true,
            },
          });
          if (galleryRows.length !== plannedPhotos.length) {
            mediaFailures.push(
              `${business.id}: ${galleryRows.length}/${plannedPhotos.length} linha(s) de PostMedia no banco`,
            );
          }
          const plannedById = new Map(
            plannedPhotos.map(photo => [demoMediaPostMediaUuid(business.id, photo.fileKey), photo]),
          );
          // Identidade por NOME: cada linha fixture no banco precisa corresponder
          // a um fileKey do plano (e vice-versa). Linha órfã (foto renomeada /
          // removida) ou foto nova sem linha é falha do verify.
          const fixtureRows = await client.postMedia.findMany({
            where: { barbershopId: shopId },
            select: { id: true },
          });
          const persistedFixtureIds = new Set(
            fixtureRows
              .filter(row => row.id.startsWith(`${DEMO_MEDIA_NAMESPACE}-`))
              .map(row => row.id),
          );
          const plannedIdSet = new Set(photoIds);
          for (const rowId of persistedFixtureIds) {
            if (!plannedIdSet.has(rowId)) {
              mediaFailures.push(
                `${business.id}: linha fixture ${rowId} sem fileKey correspondente no plano ` +
                  `(foto renomeada/removida — exige purge)`,
              );
            }
          }
          for (const plannedId of plannedIdSet) {
            if (!persistedFixtureIds.has(plannedId)) {
              mediaFailures.push(
                `${business.id}: foto planejada ${plannedId} sem linha fixture no banco`,
              );
            }
          }
          for (const row of galleryRows) {
            if (!row.inGallery) {
              mediaFailures.push(`${business.id}: PostMedia ${row.id} fora da galeria`);
              continue;
            }
            // BLOCO C: owner, MIME, size e datas da linha fixture.
            if (row.barbershopId !== shopId) {
              mediaFailures.push(
                `${business.id}: PostMedia ${row.id} pertence a outro salão (${row.barbershopId})`,
              );
            }
            if (!row.mimeType.startsWith("image/")) {
              mediaFailures.push(
                `${business.id}: PostMedia ${row.id} com mimeType inválido (${row.mimeType})`,
              );
            }
            if (row.size <= 0 || row.size > POST_MEDIA_MAX_BYTES) {
              mediaFailures.push(
                `${business.id}: PostMedia ${row.id} com size fora do limite ` +
                  `(${row.size} B > ${POST_MEDIA_MAX_BYTES} B)`,
              );
            }
            if (row.createdAt.getTime() > Date.now()) {
              mediaFailures.push(`${business.id}: PostMedia ${row.id} com createdAt no futuro`);
            }
            const galleryHead = await headImage(row.url);
            if (galleryHead.status !== 200 || !galleryHead.contentType.startsWith("image/")) {
              mediaFailures.push(
                `${business.id}: foto de galeria ${row.id} HTTP ${galleryHead.status} ${galleryHead.contentType}`,
              );
            }
            const planned = plannedById.get(row.id);
            if (
              planned &&
              ((row.title ?? null) !== planned.title ||
                (row.priceCents ?? null) !== planned.priceCents)
            ) {
              mediaFailures.push(
                `${business.id}: title/priceCents divergentes do plano em ${row.id} ` +
                  `(${row.title ?? "null"}/${row.priceCents ?? "null"} ≠ ` +
                  `${planned.title ?? "null"}/${planned.priceCents ?? "null"})`,
              );
            }
          }

          const postIds = businessMediaPlan.postPhotoIndexes.map(index =>
            demoMediaGalleryPostUuid(business.id, businessMediaPlan.photos[index].fileKey),
          );
          const postRows = await client.feedPost.findMany({
            where: { id: { in: postIds } },
            select: {
              id: true,
              status: true,
              imageUrl: true,
              imageAssetName: true,
              primaryMediaId: true,
              publishedAt: true,
            },
          });
          if (postRows.length !== businessMediaPlan.postPhotoIndexes.length) {
            mediaFailures.push(
              `${business.id}: ${postRows.length}/${businessMediaPlan.postPhotoIndexes.length} post(s) da galeria no banco`,
            );
          }
          const urlByMediaId = new Map(galleryRows.map(row => [row.id, row.url]));
          const publishedDates: Array<{ id: string; publishedAt: Date | null }> = [];
          for (const postIndex of businessMediaPlan.postPhotoIndexes) {
            const plannedPhoto = businessMediaPlan.photos[postIndex];
            const post = postRows.find(
              row => row.id === demoMediaGalleryPostUuid(business.id, plannedPhoto.fileKey),
            );
            if (!post) continue;
            if (post.status !== "PUBLISHED") {
              mediaFailures.push(`${business.id}: post ${post.id} com status ${post.status}`);
            }
            // `primaryMediaId` aponta para a PostMedia planejada do próprio post.
            const expectedMediaId = demoMediaPostMediaUuid(business.id, plannedPhoto.fileKey);
            if (post.primaryMediaId !== expectedMediaId) {
              mediaFailures.push(
                `${business.id}: post ${post.id} com primaryMediaId ` +
                  `${post.primaryMediaId ?? "null"} ≠ ${expectedMediaId}`,
              );
            }
            // Capa do post = a MESMA URL pública da linha de galeria.
            const expectedUrl = urlByMediaId.get(expectedMediaId);
            if (expectedUrl && post.imageUrl !== expectedUrl) {
              mediaFailures.push(
                `${business.id}: post ${post.id} com capa divergente da galeria ` +
                  `(${post.imageUrl ?? "null"} ≠ ${expectedUrl})`,
              );
            }
            // O asset pertence ao `PostMedia`: o post não guarda copia própria.
            if (post.imageAssetName !== null) {
              mediaFailures.push(
                `${business.id}: post ${post.id} com imageAssetName próprio (${post.imageAssetName})`,
              );
            }
            if (!post.publishedAt) {
              mediaFailures.push(`${business.id}: post ${post.id} sem publishedAt`);
            } else if (post.publishedAt.getTime() > Date.now()) {
              mediaFailures.push(`${business.id}: post ${post.id} com publishedAt no futuro`);
            }
            publishedDates.push({ id: post.id, publishedAt: post.publishedAt });
          }
          // `publishedAt` decrescente pelo índice do post (0 = mais recente).
          for (let cursor = 1; cursor < publishedDates.length; cursor += 1) {
            const previous = publishedDates[cursor - 1].publishedAt;
            const current = publishedDates[cursor].publishedAt;
            if (previous && current && current.getTime() >= previous.getTime()) {
              mediaFailures.push(
                `${business.id}: publishedAt fora de ordem entre posts ` +
                  `${publishedDates[cursor - 1].id} e ${publishedDates[cursor].id}`,
              );
            }
          }

          // Rota pública: as MESMAS fotos, com title/priceCents coerentes.
          const galleryPayload = await getJson(`${baseUrl}/salons/${shopId}/gallery`);
          const galleryItems: any[] = Array.isArray(galleryPayload)
            ? galleryPayload
            : Array.isArray(galleryPayload?.items)
              ? galleryPayload.items
              : [];
          if (galleryItems.length === 0 && galleryRows.length > 0) {
            mediaFailures.push(
              `${business.id}: GET /salons/${shopId}/gallery retornou lista VAZIA com ` +
                `${galleryRows.length} foto(s) no banco — POSTS_ENABLED=false esconde a galeria: ` +
                `lide POSTS_ENABLED=true no backend e VITE_POSTS_ENABLED=true no front`,
            );
          } else {
            // Paridade por INCLUSÃO: toda foto planejada precisa estar na rota
            // pública com title/priceCents coerentes. Fotos de terceiros (upload
            // pela API, `posts-media/…`) podem coexistir sem quebrar o verify —
            // linhas fixture excedentes são pegas pela contagem acima.
            const itemsById = new Map(galleryItems.map((item) => [item?.id, item]));
            for (const row of galleryRows) {
              const item = itemsById.get(row.id);
              if (!item) {
                mediaFailures.push(
                  `${business.id}: galeria pública não devolveu a foto planejada ${row.id}`,
                );
                continue;
              }
              if (
                (item?.title ?? null) !== (row.title ?? null) ||
                (item?.priceCents ?? null) !== (row.priceCents ?? null)
              ) {
                mediaFailures.push(
                  `${business.id}: galeria pública sem title/priceCents coerentes (${row.id})`,
                );
              }
            }
          }
        }
      }
    }

    const publicShop = await getJson(`${baseUrl}/barbershops/${shopId}`);
    if (publicShop.logoUrl !== shop.logoUrl) {
      throw new Error(`Rota pública sem logoUrl para ${business.id}`);
    }
    const publicTheme = await getJson(`${baseUrl}/barbershops/${shopId}/page-theme`);
    if (publicTheme.coverUrl !== shop.pageTheme.coverUrl) {
      throw new Error(`Rota pública sem coverUrl para ${business.id}`);
    }
    const publicServices = await getJson(`${baseUrl}/services?barbershopId=${shopId}`);
    const publicServiceRows = Array.isArray(publicServices) ? publicServices : publicServices.items ?? [];
    if (publicServiceRows.length <= 0) throw new Error(`Rota pública sem serviços para ${business.id}`);
    const publicStaff = await getJson(`${baseUrl}/barbershops/${shopId}/staff`);
    if (!Array.isArray(publicStaff) || publicStaff.length <= 0) {
      throw new Error(`Rota pública sem equipe para ${business.id}`);
    }
    const publicShowcase = await getJson(`${baseUrl}/barbershops/${shopId}/showcase`);
    if (!Array.isArray(publicShowcase) || publicShowcase.length <= 0) {
      throw new Error(`Rota pública sem showcase para ${business.id}`);
    }

    // Ofertas públicas (GET /offers) + preview autenticado do combo: o motor
    // de preço calcula no servidor e devolve as linhas do carrinho. A chamada
    // é feita para TODOS os negócios (a política de segmento também vale ser
    // verificada), mas o espaçamento é comum porque o403 também conta no balde.
    const offersWait = lastOffersAt + OFFERS_MIN_INTERVAL_MS - Date.now();
    if (offersWait > 0) {
      await new Promise(resolve => setTimeout(resolve, offersWait));
    }
    lastOffersAt = Date.now();
    if (!offersExpected) {
      // Segmento `advertisingRestricted` (ex.: LAW_FIRM): a política de ofertas
      // recusa a rota — o verify confirma a recusa (403) em vez de esperar 200.
      const restrictedOffers = await requestDemoJson(
        `${baseUrl}/barbershops/${shopId}/offers`,
      );
      if (restrictedOffers.status !== 403) {
        throw new Error(
          `GET /offers de segmento restrito deveria responder 403 para ${business.id} ` +
            `(recebeu ${restrictedOffers.status})`,
        );
      }
    } else {
      const publicOffers = await getJson(`${baseUrl}/barbershops/${shopId}/offers`);
      const publicCombos = Array.isArray(publicOffers?.combos) ? publicOffers.combos : [];
      const publicPromotions = Array.isArray(publicOffers?.promotions)
        ? publicOffers.promotions
        : [];
      if (publicCombos.length <= 0) {
        throw new Error(`GET /offers sem combos para ${business.id}`);
      }
      if (publicPromotions.length <= 0) {
        throw new Error(`GET /offers sem promoções para ${business.id}`);
      }
      const preview = await requestDemoJson(
        `${baseUrl}/barbershops/${shopId}/pricing/preview`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            items: [{ kind: "COMBO", refId: publicCombos[0].id }],
            date: addDaysToCivilDate(today, 2),
            time: "10:00",
          }),
        },
      );
      if (preview.status !== 200) {
        throw new Error(`pricing/preview falhou para ${business.id}: HTTP ${preview.status}`);
      }
      const previewLines = preview.body?.data?.lines;
      if (!Array.isArray(previewLines) || previewLines.length <= 0) {
        throw new Error(`pricing/preview sem linhas para ${business.id}`);
      }
    }

    reports.push({
      id: business.id,
      name: shop.name,
      segment: shop.businessSegment,
      confirmar: business.confirmar,
      approvalStatus: shop.approvalStatus,
      ...counts,
      logoUrl: shop.logoUrl,
      coverUrl: shop.pageTheme.coverUrl,
      logoHead,
      coverHead,
      privateScreens,
      liveDate: presentation.liveDate,
      fullDate: presentation.fullDate,
    });
  }

  // Falhas agregadas no FINAL: as pré-existentes (sobreposições e receita
  // mês a mês) continuam falhando — não foram corrigidas — mas todas as
  // demais checagens já rodaram e os relatórios vão junto no erro.
  const failures: string[] = [];
  if (overlapFailures.length > 0) {
    failures.push(
      `Sobreposição de agenda em ${overlapFailures.length}/${businesses.length} negócios: ` +
        overlapFailures.join(", "),
    );
  }
  if (momFailures.length > 0) {
    failures.push(
      `Receita do mês corrente não superou a anterior em ${momFailures.length}/${businesses.length} negócios: ${momFailures.join(", ")}`,
    );
  }
  if (privateFailures.length > 0) {
    failures.push(`Telas privadas sem HTTP 200: ${privateFailures.join(", ")}`);
  }
  if (mediaFailures.length > 0) {
    failures.push(`Fase de mídia (produto/galeria/posts): ${mediaFailures.join(", ")}`);
  }
  if (failures.length > 0) {
    throw new DemoShowcaseVerificationError(failures.join(" || "), reports);
  }

  return reports;
}
