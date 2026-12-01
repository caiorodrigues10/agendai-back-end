import { OperationMode, OpeningMode, BusinessSegment, TargetAudience } from './IBarbershopResponseDTO';

export interface IUpdateBarbershopDTO {
  name?: string;
  whatsapp?: string;
  address?: string | null;
  city?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  logoUrl?: string | null;
  /** public_id do Cloudinary da logo (determinístico), para deleção futura. */
  logoPublicId?: string | null;
  googleReviewUrl?: string | null;
  active?: boolean;
  operationMode?: OperationMode;
  openingMode?: OpeningMode;
  businessSegment?: BusinessSegment;
  businessSegmentOther?: string | null;
  /**
   * Chave do dono das imagens de referência.
   * `undefined` não altera; `null` volta a herdar o padrão do segmento;
   * `true`/`false` é a decisão explícita do dono.
   */
  referenceImagesEnabled?: boolean | null;
  targetAudience?: TargetAudience | null;
  /** Redes sociais do dono: mapa rede → URL canônica. undefined não altera; null limpa. */
  socialLinks?: Record<string, string> | null;
  /** Áreas de atuação do escritório (tags). undefined não altera; [] limpa. */
  practiceAreas?: string[];
  /** Registro na OAB (texto livre opcional, ex.: "SP 123456"). */
  oabRegistration?: string | null;
  /** Nome da instância Evolution — gravado pelo pairing, não pelo PATCH genérico. */
  evolutionInstanceName?: string | null;
}
