import type { OutreachScope } from "../services/outreachNumbers";
import type {
  IListLeadsQuery,
  IOutreachLead,
  IPaginated,
  OutreachLeadStatus,
} from "../dtos/IOutreachDTO";

export interface INewOutreachLead {
  score?: number;
  signals?: string[];
  category?: string;
  phone: string;
  name: string | null;
  source: string | null;
}

export interface IOutreachLeadRepository {
  findById(id: string): Promise<IOutreachLead | null>;

  /** Primeiro lead cujo telefone esteja entre as variantes informadas. */
  findByAnyPhone(phones: string[]): Promise<IOutreachLead | null>;

  /** Status dos leads que já existem para os telefones informados. */
  findStatusesByPhones(phones: string[]): Promise<Array<{ phone: string; status: OutreachLeadStatus; signals?: string[] }>>;
  updateSignals?(phones: string[], signals: string[], score: number): Promise<void>;

  /** Cria os leads novos ignorando telefones duplicados. Retorna quantos foram criados. */
  createMany(leads: INewOutreachLead[]): Promise<number>;

  /** Registra um número que pediu para sair e ainda não estava na base. */
  createOptedOut(phone: string, source: string): Promise<void>;

  list(query: IListLeadsQuery, scope?: OutreachScope): Promise<IPaginated<IOutreachLead>>;

  /** IDs de leads NEW elegíveis para uma campanha (opcionalmente restritos a `leadIds`). */
  findEligibleIds(params: {
    leadIds?: string[];
    limit: number;
    category?: string;
    /** Ignora quem já é destinatário desta campanha. */
    excludeCampaignId?: string;
  }): Promise<string[]>;

  countByStatus(scope?: OutreachScope): Promise<Partial<Record<OutreachLeadStatus, number>>>;

  /**
   * Descadastro atômico: marca o lead como OPTED_OUT e cancela (SKIPPED)
   * todos os envios pendentes dele em qualquer campanha.
   */
  optOut(leadId: string): Promise<void>;

  markReplied(leadId: string): Promise<void>;
}
