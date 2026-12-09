import { prisma } from "@/libs/prismaClient";
import { getModuleLogger } from "@/shared/utils/logger";
import { normalizeWhatsAppPhone } from "@/shared/services/evolutionApiService";
import { enqueuePostBroadcast } from "@/shared/infra/queue/postBroadcastQueue";

const logger = getModuleLogger("posts:broadcast");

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
        content: true,
        ctaText: true,
        title: true,
      },
    });

    if (!post) return 0;

    const imageMatch = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(post.imageUrl ?? "");
    const resolvedTitle = title || post.title || null;
    const resolvedCta = ctaText || post.ctaText || null;
    const caption = [resolvedTitle, post.content, resolvedCta].filter(Boolean).join("\n\n") || "Novo post";

    let queued = 0;

    for (const client of clients) {
      const finalPhone = normalizeWhatsAppPhone(client.whatsapp);
      if (!finalPhone) continue;

      await enqueuePostBroadcast({
        postId,
        barbershopId,
        ...(imageMatch && { imageBase64: imageMatch[2], mimeType: imageMatch[1] }),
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
