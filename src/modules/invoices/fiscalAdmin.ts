import { z } from "zod";
import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import { encrypt } from "@/shared/utils/encryption";
import type { TaxInvoiceSettings } from "@prisma/client";
import { fiscalSettingsSchema } from "./invoiceSchema";

async function org(path: string, body?: object) {
  const key = process.env.NOTAAS_ORG_API_KEY?.trim();
  if (!key?.startsWith("ntaas_org_"))
    throw new AppError("Configure a chave de organização Notaas.", 503);
  const res = await fetch("https://platform.notaas.com.br/api/v1/org/projects" + path, {
    method: body ? "POST" : "GET",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: { "x-api-key": key, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => null);
  if (!res?.ok)
    throw new AppError(
      "Falha na Notaas. Verifique o projeto e as permissões da organização antes de repetir.",
      502
    );
  return res.json() as Promise<Record<string, unknown>>;
}
export function mappedProject(shop: string) {
  try {
    return z
      .string()
      .uuid()
      .optional()
      .parse(JSON.parse(process.env.NOTAAS_CERTIFICATE_PROJECTS || "{}")[shop]);
  } catch {
    throw new AppError("Mapa de projetos fiscais inválido.", 503);
  }
}
export async function verifyProject(
  s: Pick<TaxInvoiceSettings, "projectId" | "cnpj" | "environment" | "barbershopId">
) {
  const id = s.projectId || mappedProject(s.barbershopId);
  if (!id) throw new AppError("Vincule o projeto fiscal pelo administrador antes de emitir.", 409);
  const p = await org("/" + id);
  if (
    p.id !== id ||
    p.active !== true ||
    p.cnpj !== s.cnpj ||
    p.ambiente !== (s.environment === "PRODUCTION" ? 1 : 2)
  )
    throw new AppError("Projeto, CNPJ ou ambiente divergente na Notaas. Operação bloqueada.", 409);
  return id;
}
export async function provision(shop: string, input: unknown) {
  const { municipalityCode, existingProjectId } = z
    .object({
      municipalityCode: z.string().regex(/^\d{7}$/),
      existingProjectId: z.string().uuid().optional(),
    })
    .parse(input);
  let s = await prisma.taxInvoiceSettings.findUnique({ where: { barbershopId: shop } });
  if (!s || !s.legalName) throw new AppError("Cadastre a empresa antes de provisionar.", 400);
  fiscalSettingsSchema.shape.cnpj.parse(s.cnpj);
  if (!existingProjectId && s.environment !== "HOMOLOGATION")
    throw new AppError("Provisionamento automático somente em homologação.", 409);
  if (s.projectId && s.notaasApiKeyEnc) throw new AppError("Projeto já vinculado.", 409);
  if (!s.projectId) {
    const existing = existingProjectId;
    if (!existing && mappedProject(shop))
      throw new AppError(
        "Projeto legado configurado. Informe explicitamente existingProjectId para vinculá-lo.",
        409
      );
    if (!existing && (s.environment !== "HOMOLOGATION" || s.notaasApiKeyEnc))
      throw new AppError("Para projeto existente informe o ID validado pelo administrador.", 409);
    const id =
      existing ||
      z
        .string()
        .uuid()
        .parse(
          (
            await org("", {
              name: s.legalName,
              cnpj: s.cnpj,
              razaoSocial: s.legalName,
              codigoMunicipio: municipalityCode,
              inscricaoMunicipal: s.municipalRegistration || undefined,
              ambiente: 2,
              regimeTributario:
                s.taxRegime === "MEI" ? "2" : s.taxRegime === "SIMPLES_NACIONAL" ? "3" : "1",
            })
          ).id
        );
    await verifyProject({ ...s, projectId: id });
    s = await prisma.taxInvoiceSettings.update({
      where: { id: s.id, updatedAt: s.updatedAt },
      data: { projectId: id, notaasApiKeyEnc: null, autoIssue: false },
    });
  }
  const id = await verifyProject(s);
  const key = (await org("/" + id + "/api-keys", { name: "AgendAI" })).key;
  if (typeof key !== "string" || !key.startsWith("ntaas_") || key.startsWith("ntaas_org_"))
    throw new AppError("Chave de projeto inválida.", 502);
  await prisma.taxInvoiceSettings.update({
    where: { id: s.id, updatedAt: s.updatedAt },
    data: { provider: "NOTAAS", notaasApiKeyEnc: encrypt(key) },
  });
  return { projectId: id };
}

export async function health(cursor?: string) {
  const rows = await prisma.taxInvoiceSettings.findMany({
    where: cursor ? { barbershopId: { gt: cursor } } : {},
    orderBy: { barbershopId: "asc" },
    take: 51,
    select: {
      barbershopId: true,
      barbershop: { select: { name: true } },
      provider: true,
      environment: true,
      enabled: true,
      projectId: true,
      certificateExpiresAt: true,
    },
  });
  const page = rows.slice(0, 50);
  const where = {
    barbershopId: { in: page.map((r) => r.barbershopId) },
    createdAt: { gte: new Date(Date.now() - 30 * 86400000) },
  };
  const counts = await prisma.taxInvoice.groupBy({
    by: ["barbershopId", "status"],
    where,
    _count: true,
  });
  const unit = Number(process.env.NOTAAS_UNIT_COST_CENTS);
  const consumption = await prisma.taxInvoice.groupBy({
    by: ["barbershopId"],
    where: {
      ...where,
      status: { in: ["AUTHORIZED", "CANCELED"] },
      AND: [
        { fiscalSnapshot: { path: ["provider"], equals: "NOTAAS" } },
        { fiscalSnapshot: { path: ["environment"], equals: "PRODUCTION" } },
      ],
    },
    _count: true,
  });
  const overdue = await prisma.fiscalTask.groupBy({
    by: ["barbershopId"],
    where: {
      barbershopId: where.barbershopId,
      completedAt: null,
      attempts: { lt: 5 },
      availableAt: { lt: new Date(Date.now() - 300000) },
    },
    _count: true,
  });
  const failures = await prisma.fiscalTask.groupBy({
    by: ["barbershopId", "kind"],
    where: { ...where, completedAt: null, attempts: { gte: 5 } },
    _count: true,
  });
  return {
    shops: page.map(({ barbershop, ...s }) => {
      const count = (...statuses: string[]) =>
        counts
          .filter((r) => r.barbershopId === s.barbershopId && statuses.includes(r.status))
          .reduce((a, b) => a + b._count, 0);
      const failed = failures.filter((r) => r.barbershopId === s.barbershopId);
      const productionCount =
        consumption.find((r) => r.barbershopId === s.barbershopId)?._count ?? 0;
      return {
        ...s,
        overdue: overdue.find((r) => r.barbershopId === s.barbershopId)?._count ?? 0,
        productionCount,
        estimatedCostCents: Number.isSafeInteger(unit) && unit >= 0 ? unit * productionCount : null,
        name: barbershop.name,
        errors:
          count("ERROR", "REJECTED") +
          failed.filter((r) => r.kind === "paid").reduce((a, b) => a + b._count, 0),
        pending: count("PENDING", "PROCESSING"),
        authorized: count("AUTHORIZED"),
        deliveryFailures: failed
          .filter((r) => ["EMAIL", "WHATSAPP", "expiry"].includes(r.kind))
          .reduce((a, b) => a + b._count, 0),
      };
    }),
    nextCursor: rows.length > 50 ? page[49]!.barbershopId : null,
  };
}
