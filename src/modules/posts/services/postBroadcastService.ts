import { prisma } from "@/libs/prismaClient";
import { getModuleLogger } from "@/shared/utils/logger";
import { normalizeWhatsAppPhone } from "@/shared/services/evolutionApiService";
import { enqueuePostBroadcast } from "@/shared/infra/queue/postBroadcastQueue";
import { loadSecureExternalImage } from "@/shared/services/secureImageLoader";

const logger = getModuleLogger("posts:broadcast");

/**
 * Resolve a imagem do post para base64 cru (sem prefixo data:), como a fila
 * de broadcast exige. Aceita data-URL (legado) e URL https oficial (arte em
 * `posts-art`). URLs http(s) arbitrários passam pelo carregador seguro —
 * allowlist, IP privado, redirects, 5 MB e magic bytes — para o download não
 * virar um vetor de SSRF. Retorna null quando não dá para obter a imagem e o
 * broadcast deve ser abortado.
 */
async function resolveBroadcastImage(postId: string, imageUrl: string): Promise<string | null> {
  if (imageUrl.startsWith("data:image")) {
    return imageUrl.replace(/^data:image\/[\w.+-]+;base64,/, "");
  }
  if (!/^https:\/\//.test(imageUrl)) return null;
  try {
    const { buffer } = await loadSecureExternalImage(imageUrl, { timeoutMs: 10_000 });
    if (buffer.length === 0) return null;
    return buffer.toString("base64");
  } catch (err) {
    logger.warn({ postId, err: err instanceof Error ? err.message : String(err) }, "Falha ao baixar imagem do post p/ broadcast");
    return null;
  }
}

/**
 * Enfileira jobs de broadcast de post via WhatsApp para todos os clientes
 * da barbearia. Chamado APENAS pela ação explícita "Enviar pelo WhatsApp"
 * (POST /posts/:id/whatsapp) — publicar/agendar não dispara mensagens.
 *
 * - Retorna quantos envios foram enfileirados.
 * - Erros internos são logados e não propagam — o controller decide o que responder.
 * - Deduplicação via postId + clientId.
 * - Ignora clientes sem WhatsApp.
 * - Usa a imagem já armazenada no post (imageUrl).
 */
export async function broadcastPostToClients(
  barbershopId: string,
  postId: string,
  title: string,
  ctaText: string | null
): Promise<number> {
  try {
    const barbershop = await prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { evolutionInstanceName: true },
    });

    if (!barbershop) return 0;

    if (!barbershop.evolutionInstanceName?.trim()) {
      logger.warn({ postId, barbershopId }, "Broadcast skipped — salão sem WhatsApp conectado");
      return 0;
    }

    const clients = await prisma.salonClient.findMany({
      where: {
        barbershopId,
        whatsapp: { not: "" },
      },
      select: { id: true, whatsapp: true },
    });

    if (clients.length === 0) {
      logger.info({ postId, barbershopId }, "No clients with WhatsApp — broadcast skipped");
      return 0;
    }

    const post = await prisma.feedPost.findUnique({
      where: { id: postId },
      select: {
        imageUrl: true,
        ctaText: true,
        title: true,
        content: true,
      },
    });

    if (!post) {
      logger.warn({ postId }, "Post not found — broadcast aborted");
      return 0;
    }

    // Post COM foto: a imagem precisa ser resolvida (base64) — se falhar, o
    // broadcast aborta (não envia mídia pela metade).
    let imageBase64: string | undefined;
    if (post.imageUrl) {
      const resolved = await resolveBroadcastImage(postId, post.imageUrl);
      if (!resolved) {
        logger.warn({ postId }, "Post image could not be resolved — broadcast aborted");
        return 0;
      }
      imageBase64 = resolved;
    }

    // Post SEM foto: o broadcast sai só como texto (a fila decide: `send-text`
    // quando não há `imageBase64`).
    const resolvedTitle = title || post.title || "Novo post";
    const resolvedCta = ctaText || post.ctaText || null;
    const caption = [resolvedTitle, post.content, resolvedCta].filter(Boolean).join("\n\n");

    let queued = 0;

    for (const client of clients) {
      const finalPhone = normalizeWhatsAppPhone(client.whatsapp);
      if (!finalPhone) continue;

      await enqueuePostBroadcast({
        postId,
        barbershopId,
        // `imageBase64` só entra no payload quando há foto (a chave ausente é
        // o que distingue o envio de texto do envio de mídia).
        ...(imageBase64 ? { imageBase64 } : {}),
        caption,
        clientPhone: finalPhone,
        instanceName: barbershop.evolutionInstanceName,
        deduplicationKey: `post-broadcast:${postId}:${client.id}`,
      });
      queued++;
    }

    logger.info({ postId, barbershopId, queued }, "Post broadcast enqueued");
    return queued;
  } catch (err) {
    logger.error({ err, postId, barbershopId }, "Failed to broadcast post");
    return 0;
  }
}
