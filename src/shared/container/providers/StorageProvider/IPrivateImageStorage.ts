/**
 * Port estreito de storage PRIVADO (mídia de cliente).
 *
 * Por que um port separado de `IStorageProvider`:
 *  - `IStorageProvider` é o caminho **público** (logo, capa, post): upload com
 *    `type: 'upload'` e URL estável no CDN. Isso **não** serve para imagem de
 *    referência: pode conter rosto/pet e precisa de entrega autenticada.
 *  - `IPrivateImageStorage` descreve só o necessário para a mídia de cliente:
 *    subir um asset `authenticated`, gerar uma URL assinada de curta duração e
 *    apagar o asset.
 *
 * A implementação real continua sendo o **mesmo** `CloudinaryStorageProvider`
 * (registrado no container sob o token `ReferenceImageStorage`) — não existe um
 * segundo cliente de Cloudinary nem um segundo sistema de upload. O port existe
 * para que os testes troquem apenas a implementação (adapter injetado) sem
 * tocar na rede.
 */

export interface IPrivateImageUploadInput {
  /** Pasta lógica do tenant (ex.: `agendaja/{barbershopId}/reference-images`). */
  folder: string;
  /** `public_id` completo (sem extensão) — gerado pelo backend, nunca pelo cliente. */
  publicId: string;
  /** Bytes já validados e normalizados (sem EXIF/GPS). */
  buffer: Buffer;
  /** MIME type real do buffer. */
  mimeType: string;
}

export interface IPrivateImageUploadResult {
  /** `public_id` do asset no storage. */
  publicId: string;
  /** Tamanho gravado (bytes). */
  bytes: number;
}

export interface IPrivateImageStorage {
  /** Sobe o asset como PRIVADO (`type: authenticated`). */
  uploadPrivateBuffer(
    input: IPrivateImageUploadInput
  ): Promise<IPrivateImageUploadResult>;

  /**
   * URL assinada de leitura, com expiração.
   * @param expiresInSeconds validade da URL (padrão curto: 300 s).
   */
  createSignedImageUrl(
    publicId: string,
    expiresInSeconds: number,
    format?: string
  ): Promise<string>;

  /** Apaga o asset privado. Idempotente (404 = já apagado). */
  deletePrivateObject(publicId: string): Promise<void>;
}
