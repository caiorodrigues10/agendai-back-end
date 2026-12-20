import { isPostsEnabled } from "@/config/env";
import type { EmployeePermission } from "@/modules/users/dtos/IUserResponseDTO";
import type {
  OwnerBotCommand,
  OwnerBotCommandAccess,
  OwnerBotCommandFeature,
  OwnerBotRuntimeCapabilities,
} from "./types";

export type { OwnerBotRuntimeCapabilities } from "./types";

const COMMAND_PERMISSIONS: Record<string, EmployeePermission[]> = {
  "client.inactive": ["CRM_ANALYTICS_VIEW"],
  "client.top": ["CRM_ANALYTICS_VIEW"],
  "rep.rating": ["CRM_ANALYTICS_VIEW"],
  "rep.reviews": ["CRM_ANALYTICS_VIEW"],
  "rep.request": ["MARKETING_MANAGE"],
  "campaign.inactive": ["CRM_CAMPAIGNS_MANAGE"],
  "fin.cash.close": ["FINANCE_MANAGE"],
  "fin.fiado.charge": ["FINANCE_CREATE"],
  "stock.list": ["PRODUCTS_VIEW"],
  "stock.low": ["PRODUCTS_VIEW"],
  "stock.top": ["PRODUCT_REPORTS_VIEW"],
};

const CATEGORY_READ_PERMISSIONS: Partial<
  Record<OwnerBotCommand["category"], EmployeePermission[]>
> = {
  AGENDA: ["APPOINTMENTS_VIEW_ALL"],
  CLIENTES: ["CLIENTS_MANAGE"],
  FINANCEIRO: ["FINANCE_VIEW"],
  ESTOQUE: ["PRODUCTS_VIEW"],
  MARKETING: ["CRM_ANALYTICS_VIEW"],
};

const CATEGORY_WRITE_PERMISSIONS: Partial<
  Record<OwnerBotCommand["category"], EmployeePermission[]>
> = {
  AGENDA: ["APPOINTMENTS_MANAGE"],
  CLIENTES: ["CLIENTS_MANAGE"],
  FINANCEIRO: ["FINANCE_CREATE"],
  ESTOQUE: ["INVENTORY_MANAGE"],
  MARKETING: ["MARKETING_MANAGE"],
};

/** Regras de acesso efetivas do comando (defaults + exceções por id). */
export function ownerBotCommandAccess(command: OwnerBotCommand): OwnerBotCommandAccess {
  const dashboard =
    command.category === "FINANCEIRO" ||
    command.id === "client.inactive" ||
    command.id === "team.ranking" ||
    command.id === "team.commission";
  const productsInventory = command.category === "ESTOQUE";
  const advertising = new Set(["campaign.inactive", "op.notify.today", "rep.request"]).has(
    command.id
  );
  const campaign = command.id === "campaign.inactive" || command.id === "op.notify.today";
  const send = new Set([
    "campaign.inactive",
    "client.message",
    "client.reminder",
    "fin.fiado.charge",
    "op.notify.today",
    "rep.request",
  ]).has(command.id);

  const isWrite = command.risk === "WRITE" || command.risk === "SENSITIVE";
  const permissions =
    COMMAND_PERMISSIONS[command.id] ??
    (isWrite
      ? CATEGORY_WRITE_PERMISSIONS[command.category]
      : CATEGORY_READ_PERMISSIONS[command.category]);

  return {
    dashboard,
    productsInventory,
    advertising,
    campaign,
    send,
    ...(permissions?.length ? { permissions } : {}),
    ...command.access,
  };
}

/** O ator tem uma das permissões exigidas? OWNER/MASTER_ADMIN passa sempre. */
export function ownerBotActorHasPermission(
  role: string,
  permissions: string[] | undefined,
  required: EmployeePermission[] | undefined
): boolean {
  if (role === "OWNER" || role === "MASTER_ADMIN") return true;
  if (!required?.length) return true;
  return required.some((permission) => permissions?.includes(permission));
}

function featureEnabled(
  feature: OwnerBotCommandFeature,
  capabilities: OwnerBotRuntimeCapabilities
): boolean {
  if (feature === "POSTS") {
    return capabilities.postsEnabled ?? isPostsEnabled();
  }
  return false;
}

/** O comando está disponível com as capabilities de runtime informadas? */
export function ownerBotCommandRuntimeAvailable(
  command: OwnerBotCommand,
  capabilities: OwnerBotRuntimeCapabilities = {}
): boolean {
  return (command.features ?? []).every((feature) => featureEnabled(feature, capabilities));
}

/** Requisitos de plano para a política compartilhada. */
export function ownerBotCommandPlanRequirements(
  command: OwnerBotCommand
): Array<"SUBSCRIPTION" | "DASHBOARD" | "PRODUCTS_INVENTORY"> {
  const access = ownerBotCommandAccess(command);
  const requirements: Array<"SUBSCRIPTION" | "DASHBOARD" | "PRODUCTS_INVENTORY"> = ["SUBSCRIPTION"];
  if (access.dashboard) requirements.push("DASHBOARD");
  if (access.productsInventory) requirements.push("PRODUCTS_INVENTORY");
  return requirements;
}
