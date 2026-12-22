/** Chave do envio: identifica o agendamento e o pedido de aviso que está pendente. */
export function clientNoticeKey(appointmentId: string, kind: string, requestedAt: Date): string {
  return `appt-notice:${appointmentId}:${kind}:${requestedAt.getTime()}`;
}

/**
 * O que gravar quando o provedor confirma o envio. Só limpa o pedido que foi
 * enviado: um aviso antigo não apaga a remarcação feita depois.
 */
export function clientNoticeMark(appointmentId: string, key?: string | null) {
  const match = key?.match(/^appt-notice:[^:]+:[a-z]+:(\d+)/);
  if (!match) return null;
  return {
    where: { id: appointmentId, clientNoticeRequestedAt: new Date(Number(match[1])) },
    data: { clientNoticeKind: null, clientNoticeRequestedAt: null },
  };
}
