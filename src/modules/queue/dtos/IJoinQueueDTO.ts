import type { QueueAddon } from "../utils/queueAddons";

export interface IJoinQueueDTO {
  barbershopId: string;
  serviceId: string;
  customerId: string;
  customerName: string;
  whatsapp: string;
  addedByStaff?: boolean;
  responsibleQueueItemId?: string;
  activeIdentityKey?: string;
  /** Pet escolhido (MVP petshop). O nome é resolvido no backend. */
  petId?: string | null;
  petName?: string | null;
  /** Escolhidos pela equipe; preço e tempo são lidos do catálogo no backend. */
  addonIds?: string[];
  addons?: QueueAddon[];
}
