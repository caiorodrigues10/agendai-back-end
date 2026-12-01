/**
 * Tipos do motor de preço (puro — sem I/O).
 *
 * O motor recebe SNAPSHOTS do catálogo (serviços, combos, promoções) já
 * carregados pelo servidor e devolve o cálculo completo. O cliente **nunca**
 * envia preço: só ids.
 */

/** Canal de venda: agenda pública ou painel do dono/equipe. */
export type PricingChannel = 'PUBLIC' | 'OWNER';

/** Escopo do alvo da promoção. */
export type PromotionScope = 'SERVICES' | 'CATEGORIES' | 'COMBOS' | 'ALL';

/** Estado da promoção (`null` = linha legada, derivada de `isActive`). */
export type PromotionState = 'DRAFT' | 'ACTIVE' | 'PAUSED';

/** Tipo do desconto. */
export type PromotionType = 'PERCENT' | 'FIXED';

/**
 * Motivo estável de recusa de uma promoção.
 *
 * O texto em pt-BR vive em `pricingEngine.ts` (`PROMOTION_REJECTION_REASONS`);
 * aqui fica só o código, para que a camada de aplicação mapeie o motivo para
 * um erro HTTP **sem parsear texto**.
 */
export type PromotionRejectionCode =
  | 'DRAFT'
  | 'PAUSED'
  | 'DELETED'
  | 'NOT_STARTED'
  | 'EXPIRED'
  | 'CODE_MISMATCH'
  | 'REQUIRES_CODE'
  | 'WEEKDAY'
  | 'TIME_WINDOW'
  | 'CHANNEL'
  | 'PROFESSIONAL'
  | 'FIRST_APPOINTMENT_ONLY'
  | 'EXHAUSTED'
  | 'CLIENT_LIMIT'
  | 'TARGET'
  | 'NOT_APPLICABLE_TO_COMBO'
  | 'NO_DISCOUNT'
  | 'NOT_BEST'
  | 'NO_BALANCE';

/** Serviço do catálogo (snapshot). */
export interface ServiceSnapshot {
  id: string;
  name: string;
  /** Preço de tabela em reais (Float no repo). */
  price: number;
  avgTimeMinutes: number;
  categoryId: string | null;
  active: boolean;
  /** Serviço agendável pelo cliente na agenda pública. */
  publicBookable: boolean;
  commissionPercent: number;
}

/** Componente de um combo (snapshot). */
export interface ComboComponentSnapshot {
  serviceId: string;
  variationId: string | null;
}

/** Combo do catálogo (snapshot). */
export interface ComboSnapshot {
  id: string;
  name: string;
  description: string | null;
  /** Preço fixo do combo (usado quando `discountPercent` é null). */
  comboPrice: number;
  /** Desconto % sobre a soma dos componentes (null = preço fixo). */
  discountPercent: number | null;
  /** Duração em minutos (null = soma das durações dos componentes). */
  durationMinutes: number | null;
  validFrom: Date | null;
  validUntil: Date | null;
  /** Profissionais elegíveis (vazio = todos que fazem todos os serviços). */
  eligibleProfessionalIds: string[];
  active: boolean;
  deleted: boolean;
  items: ComboComponentSnapshot[];
}

/** Promoção/cupom (snapshot). */
export interface PromotionSnapshot {
  id: string;
  name: string | null;
  /** Código do cupom (null = promoção automática). */
  code: string | null;
  type: PromotionType;
  /** Percentual (PERCENT) ou valor em reais (FIXED). */
  value: number;
  scope: PromotionScope;
  /** Ids alvo conforme `scope`. */
  targetIds: string[];
  stackable: boolean;
  /** Estado; null = linha legada (vale `isActive`). */
  state: PromotionState | null;
  isActive: boolean;
  /** Dias da semana (0=domingo … 6=sábado). Vazio = todos. */
  weekdays: number[];
  /** Janela de horário (minutos desde 00:00). Null = o dia inteiro. */
  startMinutes: number | null;
  endMinutes: number | null;
  /** Só vale no primeiro agendamento do cliente. */
  firstAppointmentOnly: boolean;
  /** Profissionais elegíveis (vazio = todos). */
  professionalIds: string[];
  /** Canais em que vale (vazio = todos). */
  channels: PricingChannel[];
  /** Limite total de usos (null = ilimitado). */
  maxUses: number | null;
  /** Usos já consumidos. */
  usedCount: number;
  /** Limite por cliente. */
  perClientLimit: number;
  /** Início da validade. */
  startAt: Date;
  /** Fim da validade. */
  endAt: Date;
  /** Quantas vezes ESTE cliente já usou a promoção. */
  clientUsageCount: number;
  /** Quantos agendamentos o cliente já tem (condição "primeiro agendamento"). */
  clientAppointmentCount: number;
  deleted: boolean;
}

/** Item pedido pelo cliente (apenas ids — preço é sempre do servidor). */
export interface PricingRequestItem {
  kind: 'SERVICE' | 'COMBO';
  /** serviceId (SERVICE) ou comboId (COMBO). */
  refId: string;
  quantity?: number;
}

/** Entrada do motor. */
export interface PricingRequest {
  items: PricingRequestItem[];
  /** Data/hora do atendimento (avaliada no fuso America/Sao_Paulo). */
  at: Date;
  channel: PricingChannel;
  /** Cupom informado pelo cliente (case-insensitive). */
  couponCode?: string | null;
  /** Profissional escolhido (null = "qualquer"). */
  staffId?: string | null;
  clientId?: string | null;
  services: ServiceSnapshot[];
  combos: ComboSnapshot[];
  promotions: PromotionSnapshot[];
}

/** Oferta efetivamente aplicada em uma linha. */
export interface AppliedOffer {
  promotionId: string;
  promotionName: string | null;
  promotionCode: string | null;
  type: PromotionType;
  /** Percentual (PERCENT) ou valor em reais (FIXED). */
  value: number;
  /** Desconto em reais aplicado por esta oferta. */
  discount: number;
  /** Snapshot da regra (imutável). */
  rule: Record<string, unknown>;
}

/** Componente de um combo já expandido (snapshot por serviço). */
export interface PricedComponent {
  serviceId: string;
  name: string;
  /** Preço de tabela do componente. */
  listPrice: number;
  durationMinutes: number;
  commissionPercent: number;
  /** Parcela do desconto rateada para este componente. */
  discountShare: number;
  /** Preço final do componente (listPrice - discountShare). */
  finalPrice: number;
  /** Comissão rateada (percentual e valor). */
  commissionPercentApplied: number | null;
  commissionAmount: number | null;
}

/** Linha precificada. */
export interface PricedLine {
  kind: 'SERVICE' | 'COMBO';
  refId: string;
  name: string;
  quantity: number;
  /** Preço de tabela unitário. */
  unitListPrice: number;
  /** Preço de tabela total da linha. */
  listPrice: number;
  /** Desconto total da linha. */
  discountAmount: number;
  /** Preço final da linha. */
  finalPrice: number;
  durationMinutes: number;
  /** Componentes expandidos (vazio em serviço avulso). */
  components: PricedComponent[];
  appliedOffers: AppliedOffer[];
  /** Motivos de não aplicação (promoções que atingiram a linha mas não entraram). */
  rejectionReasons: string[];
}

/** Promoção rejeitada com o motivo. */
export interface RejectedPromotion {
  promotionId: string;
  promotionName: string | null;
  promotionCode: string | null;
  /** Motivo em pt-BR (pronto para UI). */
  reason: string;
  /** Código estável do motivo (permite mapear para erro HTTP sem parsear texto). */
  reasonCode: PromotionRejectionCode;
}

/** Erro de negócio do motor (item inválido, combo indisponível…). */
export interface PricingError {
  code: string;
  message: string;
  /** Id do item que causou o erro (quando aplicável). */
  refId?: string;
}

/** Resultado do cálculo. */
export interface PricingResult {
  lines: PricedLine[];
  /** Soma dos preços de tabela. */
  listTotal: number;
  /** Soma dos descontos. */
  discountTotal: number;
  /** Total final (listTotal - discountTotal). Nunca negativo. */
  total: number;
  /** Duração total em minutos. */
  durationMinutes: number;
  /** Promoções aplicadas (agregado). */
  appliedPromotions: Array<{
    promotionId: string;
    promotionName: string | null;
    promotionCode: string | null;
    discount: number;
  }>;
  /** Promoções avaliadas e não aplicadas, com o motivo. */
  rejectedPromotions: RejectedPromotion[];
  /** Erros que impedem a reserva (item inexistente, combo inválido…). */
  errors: PricingError[];
  currency: 'BRL';
  calculatedAt: string;
}
