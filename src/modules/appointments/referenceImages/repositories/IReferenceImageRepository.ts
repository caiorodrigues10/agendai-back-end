import type {
  IReferenceImageRecord,
  ReferenceImageStatus,
  ReferenceImageUploader,
} from "../dtos/IReferenceImageDTO";

export interface ICreateReferenceImageInput {
  barbershopId: string;
  publicId: string;
  caption: string | null;
  width: number;
  height: number;
  bytes: number;
  format: string;
  uploadedBy: ReferenceImageUploader;
  uploadSessionId: string | null;
  uploadPhone: string | null;
  uploadTokenHash: string | null;
  /** Expiração da órfã (PENDING). Nulo quando já está anexada. */
  expiresAt: Date | null;
}

export interface IAttachReferenceImagesInput {
  barbershopId: string;
  appointmentId: string;
  imageIds: string[];
}

/**
 * Port do repositório de imagens de referência.
 *
 * Toda leitura/escrita é filtrada por `barbershopId` — um salão nunca lê,
 * assina ou apaga a imagem de outro. No Postgres a tabela tem RLS
 * (`tenant_isolation`) como segunda barreira; o filtro da aplicação é a
 * primeira.
 */
export interface IReferenceImageRepository {
  create(data: ICreateReferenceImageInput): Promise<IReferenceImageRecord>;

  findById(id: string): Promise<IReferenceImageRecord | null>;

  /** Busca várias imagens do MESMO salão (usado na validação do vínculo). */
  findManyByIds(
    barbershopId: string,
    ids: string[]
  ): Promise<IReferenceImageRecord[]>;

  /** Imagens anexadas a um agendamento (status ATTACHED, não deletadas). */
  listByAppointment(
    barbershopId: string,
    appointmentId: string
  ): Promise<IReferenceImageRecord[]>;

  /**
   * Anexa imagens PENDING a um agendamento.
   * @returns quantidade de linhas efetivamente atualizadas.
   */
  attach(input: IAttachReferenceImagesInput): Promise<number>;

  /** Marca a imagem como DELETED (soft delete — a linha fica como rastro). */
  markDeleted(barbershopId: string, id: string): Promise<void>;

  /**
   * Atualiza a legenda de uma imagem PENDING do salão.
   *
   * Só `PENDING` muda de legenda: depois de anexada, a legenda é histórica
   * (o que o cliente pediu no momento da reserva).
   */
  updateCaption(
    barbershopId: string,
    id: string,
    caption: string | null
  ): Promise<void>;

  /** Procura uma sessão de upload do salão (para validar o token). */
  findSession(
    barbershopId: string,
    uploadSessionId: string
  ): Promise<IReferenceImageRecord | null>;

  /** Órfãs PENDING cujo TTL venceu. */
  findExpiredOrphans(
    now: Date,
    limit: number
  ): Promise<IReferenceImageRecord[]>;

  /** Anexadas cujo prazo de retenção (N dias após a conclusão) venceu. */
  findRetentionDue(
    now: Date,
    retentionDays: number,
    limit: number
  ): Promise<IReferenceImageRecord[]>;

  /** Anexadas de agendamentos cancelados (limpeza imediata). */
  findAttachedToCancelled(
    limit: number
  ): Promise<IReferenceImageRecord[]>;

  /** Quantas PENDING o salão já tem (rate limit por salão). */
  countPendingByBarbershop(barbershopId: string): Promise<number>;

  /** Quantas PENDING o salão já tem para um telefone (rate limit por telefone). */
  countPendingByPhone(barbershopId: string, phone: string): Promise<number>;

  /** Busca imagens por status (usado no cleanup). */
  findByStatus(
    status: ReferenceImageStatus,
    limit: number
  ): Promise<IReferenceImageRecord[]>;
}
