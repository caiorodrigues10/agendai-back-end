import { CloudinaryStorageProvider } from "../src/shared/container/providers/StorageProvider/implementations/CloudinaryStorageProvider";
import type {
  IPrivateImageUploadInput,
  IPrivateImageUploadResult,
} from "../src/shared/container/providers/StorageProvider/IPrivateImageStorage";

type CloudinaryV2 = typeof import("cloudinary").v2;

export interface DemoShowcasePrivateObjectInfo {
  width?: number;
  height?: number;
  bytes?: number;
}

export interface DemoShowcasePrivateImageUploadResult
  extends IPrivateImageUploadResult,
    DemoShowcasePrivateObjectInfo {}

/**
 * Storage do showcase: o provider de produção + a única extensão necessária
 * à fixture de referências.
 *
 * `getPrivateObjectInfo` fica AQUI, fora do produto, para que a-seed possa
 * reutilizar um asset privado já existente sem reenviar bytes e sem alterar
 * o contrato `IPrivateImageStorage` do backend. O upload e a URL assinada
 * continuam delegando ao mesmo `CloudinaryStorageProvider` usado pelo produto.
 */
export class DemoShowcaseCloudinaryStorage extends CloudinaryStorageProvider {
  private adminConfigured = false;

  private async getAdminCloudinary(): Promise<CloudinaryV2> {
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    const apiKey = process.env.CLOUDINARY_API_KEY;
    const apiSecret = process.env.CLOUDINARY_API_SECRET;
    if (!cloudName || !apiKey || !apiSecret) {
      throw new Error("Credenciais Cloudinary incompletas");
    }

    const mod = await import("cloudinary");
    const cloudinary = mod.v2;
    if (!this.adminConfigured) {
      cloudinary.config({
        cloud_name: cloudName,
        api_key: apiKey,
        api_secret: apiSecret,
        secure: true,
      });
      this.adminConfigured = true;
    }
    return cloudinary;
  }

  /**
   * Lista os `public_id`s privados dentro de um prefixo.
   *
   * A listagem é paginada e usa a Admin API. Ela serve para reconciliar os
   * assets da fixture com as linhas vivas depois de um refresh: um id de linha
   * que saiu da agenda pode deixar o asset sem referência, e esse asset
   * obsoleto só pode ser apagado depois da confirmação global.
   */
  async listPrivateObjectIds(prefix: string): Promise<string[]> {
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    const apiKey = process.env.CLOUDINARY_API_KEY;
    const apiSecret = process.env.CLOUDINARY_API_SECRET;
    if (!cloudName || !apiKey || !apiSecret) {
      throw new Error("Credenciais Cloudinary incompletas");
    }

    const authorization = `Basic ${Buffer.from(`${apiKey}:${apiSecret}`).toString("base64")}`;
    const ids: string[] = [];
    let nextCursor: string | undefined;

    do {
      const params = new URLSearchParams({
        prefix,
        max_results: "500",
      });
      if (nextCursor) params.set("next_cursor", nextCursor);
      const response = await fetch(
        `https://api.cloudinary.com/v1_1/${cloudName}/resources/image/authenticated?${params.toString()}`,
        { headers: { authorization } },
      );
      const payload = (await response.json()) as {
        resources?: Array<{ public_id?: string }>;
        next_cursor?: string;
        error?: { message?: string };
      };
      if (!response.ok) {
        throw new Error(
          `Admin API ${response.status}: ${payload.error?.message ?? "falha ao listar assets"}`,
        );
      }
      for (const resource of payload.resources ?? []) {
        if (resource.public_id?.startsWith(prefix)) ids.push(resource.public_id);
      }
      nextCursor = payload.next_cursor || undefined;
    } while (nextCursor);

    return [...new Set(ids)];
  }

  /**
   * Metadados de um asset privado já existente.
   *
   * `null` significa "não encontrado ou indisponível". A fixture só usa isso
   * como pré-checagem: um 404 confirma que o upload pode ser tentado; uma
   * falha de rede também resulta em `null` e o upload segue o fluxo normal.
   */
  async getPrivateObjectInfo(
    publicId: string,
  ): Promise<DemoShowcasePrivateObjectInfo | null> {
    try {
      const cloudinary = await this.getAdminCloudinary();
      const resource = (await cloudinary.api.resource(publicId, {
        resource_type: "image",
        type: "authenticated",
      })) as DemoShowcasePrivateObjectInfo;
      if (!resource) return null;
      return {
        ...(typeof resource.width === "number" ? { width: resource.width } : {}),
        ...(typeof resource.height === "number" ? { height: resource.height } : {}),
        ...(typeof resource.bytes === "number" ? { bytes: resource.bytes } : {}),
      };
    } catch {
      return null;
    }
  }

  /**
   * Upload privado pelo provider de produção + metadados do Cloudinary.
   *
   * A resposta do upload continua sendo a fonte do `publicId`/`bytes`; as
   * dimensões vêm do próprio Cloudinary (nenhum decode local).
   */
  async uploadPrivateBuffer(
    input: IPrivateImageUploadInput,
  ): Promise<DemoShowcasePrivateImageUploadResult> {
    const uploaded = await super.uploadPrivateBuffer(input);
    const info = await this.getPrivateObjectInfo(uploaded.publicId);
    return {
      ...uploaded,
      bytes: info?.bytes ?? uploaded.bytes,
      ...(info?.width === undefined ? {} : { width: info.width }),
      ...(info?.height === undefined ? {} : { height: info.height }),
    };
  }
}
