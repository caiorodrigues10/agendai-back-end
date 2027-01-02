export interface IServiceResponseDTO {
  categoryId?: string | null;
  id: string;
  barbershopId: string;
  name: string;
  price: number;
  avgTimeMinutes: number;
  icon: string;
  imageUrl?: string | null;
  createdAt: Date;
  active: boolean;
  commissionPercent: number;
  /** Serviço agendável pelo cliente na agenda pública (audiência/diligência não são). */
  publicBookable: boolean;
  area?: "HAIR" | "NAILS" | "LASH" | null;
}
