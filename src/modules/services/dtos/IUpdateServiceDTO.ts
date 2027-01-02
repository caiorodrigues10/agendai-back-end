export interface IUpdateServiceDTO {
  categoryId?: string | null;
  name?: string;
  price?: number;
  avgTimeMinutes?: number;
  icon?: string;
  imageUrl?: string | null;
  active?: boolean;
  commissionPercent?: number;
  publicBookable?: boolean;
  area?: "HAIR" | "NAILS" | "LASH" | null;
}
