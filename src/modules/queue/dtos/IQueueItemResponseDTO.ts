export type QueueStatus = "waiting" | "in_chair" | "completed" | "cancelled";

export interface IQueueItemResponseDTO {
  id: string;
  barbershopId: string;
  serviceId: string;
  customerId: string;
  clientId?: string | null;
  customerName: string;
  whatsapp: string;
  joinedAt: number;
  calledAt?: number | null;
  status: QueueStatus;
  estimatedStartAt?: number | null;
  /** Última posição notificada ao cliente (evita reenvio se a posição não mudou). */
  lastNotifiedPosition?: number | null;
  addedByStaff?: boolean;
  responsibleQueueItemId?: string | null;
  responsibleName?: string | null;
  /** Usado apenas para reconhecer dependentes na sessão pública; nunca deve ser exposto. */
  responsibleCustomerId?: string | null;
  completedAt?: number | null;
  completedBy?: string | null;
  finalPrice?: number | null;
  paymentMethod?: string | null;
  petId?: string | null;
  petName?: string | null;
  serviceName?: string | null;
  /** Adicionais do atendimento: nomes, soma dos preços e dos minutos. */
  addonNames?: string[];
  addonsTotal?: number;
  addonsMinutes?: number;
  /** Modalidade do serviço; cada uma tem sua fila. */
  serviceArea?: string | null;
  /** Duração média do serviço em minutos (paralista True do service.avgTimeMinutes). */
  serviceAvgTimeMinutes?: number | null;
}
