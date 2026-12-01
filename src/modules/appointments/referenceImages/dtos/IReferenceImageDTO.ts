/**
 * DTOs do módulo de IMAGENS DE REFERÊNCIA.
 *
 * A tabela (`appointment_reference_images`) guarda SOMENTE o `publicId` do
 * asset privado — nenhuma URL permanente. A URL assinada de leitura é gerada
 * na hora, sob demanda, e vale por poucos minutos.
 */

import type { ReferenceImagesConfig } from "@/shared/segments/referenceImagesPolicy";

/** Ciclo de vida da imagem (espelha o enum `ReferenceImageStatus` do Prisma). */
export type ReferenceImageStatus = "PENDING" | "ATTACHED" | "DELETED";

/** Quem enviou a imagem. */
export type ReferenceImageUploader = "PUBLIC" | "STAFF";

/** Linha da tabela de imagens de referência. */
export interface IReferenceImageRecord {
  id: string;
  appointmentId: string | null;
  barbershopId: string;
  /** `public_id` do Cloudinary (sem extensão, sem URL). */
  publicId: string;
  caption: string | null;
  width: number;
  height: number;
  bytes: number;
  format: string;
  status: ReferenceImageStatus;
  uploadedBy: ReferenceImageUploader;
  uploadSessionId: string | null;
  uploadPhone: string | null;
  uploadTokenHash: string | null;
  expiresAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
}

/** Imagem exposta ao cliente da API (com URL assinada de curta duração). */
export interface IReferenceImageResponseDTO {
  id: string;
  appointmentId: string | null;
  caption: string | null;
  width: number;
  height: number;
  bytes: number;
  format: string;
  status: ReferenceImageStatus;
  createdAt: Date;
  /** URL assinada — expira em minutos; nunca é pública nem indexável. */
  url: string;
  /** Instante de expiração da URL assinada. */
  urlExpiresAt: Date;
}

/** Configuração pública do recurso (fonte única: o backend decide). */
export type IReferenceImagesConfigDTO = ReferenceImagesConfig;
