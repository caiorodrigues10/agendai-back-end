import { isPostsEnabled } from "@/config/env";
import type { OwnerBotCommand } from "./types";

/**
 * Capacidade em tempo de execução do assistente.
 *
 * O módulo de Posts é controlado por `POSTS_ENABLED`. Quando desligado, os
 * comandos `post.*` somem do catálogo, do menu, da ajuda, do matcher e da
 * reexecução de confirmações pendentes.
 */
export function ownerBotRuntimeEnabled(command: OwnerBotCommand): boolean {
  if (command.id.startsWith("post.") && !isPostsEnabled()) return false;
  return true;
}
