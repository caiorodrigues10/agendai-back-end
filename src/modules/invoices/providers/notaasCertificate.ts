import { z } from "zod";
import { AppError } from "@/shared/errors/AppError";

const projectsSchema = z.record(z.string().uuid(), z.string().uuid());
const MAX_NOTAAS_CERT_BYTES = 50 * 1024;

/** Só o operador define o destino. Dados editáveis do salão não escolhem projetos. */
export async function uploadNotaasCertificate(
  barbershopId: string,
  file: { filename: string; buffer: Buffer },
  password: string,
  fetchImpl: typeof fetch = globalThis.fetch,
  env: NodeJS.ProcessEnv = process.env,
  managedId?: string
): Promise<void> {
  const key = env.NOTAAS_ORG_API_KEY?.trim();
  let projectId: string | undefined;
  try {
    const result = projectsSchema.parse(JSON.parse(env.NOTAAS_CERTIFICATE_PROJECTS ?? "{}"));
    projectId = managedId ?? result[barbershopId];
  } catch {
    throw new AppError("Mapa de projetos fiscais da Notaas inválido.", 503);
  }
  if (!key?.startsWith("ntaas_org_") || !projectId) {
    throw new AppError(
      "Upload automático da Notaas ainda não está configurado para este salão.",
      503
    );
  }
  if (file.buffer.length > MAX_NOTAAS_CERT_BYTES) {
    throw new AppError("A Notaas aceita certificados de até 50 KB.", 400);
  }
  const body = new FormData();
  body.set(
    "file",
    new Blob([Uint8Array.from(file.buffer)], { type: "application/x-pkcs12" }),
    file.filename
  );
  body.set("password", password);

  let response: Response;
  try {
    response = await fetchImpl(
      `https://platform.notaas.com.br/api/v1/org/projects/${projectId}/certificate`,
      {
        method: "POST",
        headers: { "x-api-key": key, accept: "application/json" },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      }
    );
  } catch {
    throw new AppError("Não foi possível confirmar o envio do certificado à Notaas.", 503);
  }
  if (response.status === 400 || response.status === 413) {
    throw new AppError(
      "A Notaas recusou o certificado. Confira o titular, o projeto e o arquivo.",
      400
    );
  }
  if (!response.ok) {
    throw new AppError(
      "A Notaas não aceitou o upload. Confira o projeto e o escopo certificates:write.",
      502
    );
  }
}
