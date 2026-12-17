import { expect, it, vi } from "vitest";
import { uploadNotaasCertificate } from "./notaasCertificate";

const shopId = "8b857ccc-83c8-4782-baaa-7b9794205dfe";
const projectId = "77fc0d29-d4bd-4e68-a6f8-48c7d88ce07d";
const env = {
  NOTAAS_ORG_API_KEY: "ntaas_org_fake",
  NOTAAS_CERTIFICATE_PROJECTS: JSON.stringify({ [shopId]: projectId }),
};
const file = { filename: "teste.pfx", buffer: Buffer.from("certificado") };

it("envia o PFX e a senha em multipart só para o projeto atribuído", async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 201 }));
  await uploadNotaasCertificate(shopId, file, "senha-ficticia", fetcher, env);
  const [url, init] = fetcher.mock.calls[0];
  expect(url).toBe(`https://platform.notaas.com.br/api/v1/org/projects/${projectId}/certificate`);
  expect(init).toMatchObject({
    method: "POST",
    redirect: "error",
    headers: { "x-api-key": env.NOTAAS_ORG_API_KEY },
  });
  const body = init?.body as FormData;
  expect(body.get("password")).toBe("senha-ficticia");
  expect((body.get("file") as File).name).toBe("teste.pfx");
  expect(body.has("allowProxy")).toBe(false);
});

it("recusa um salão sem mapeamento antes de transmitir o arquivo", async () => {
  const fetcher = vi.fn<typeof fetch>();
  await expect(
    uploadNotaasCertificate("outro", file, "senha-ficticia", fetcher, env)
  ).rejects.toMatchObject({ statusCode: 503 });
  expect(fetcher).not.toHaveBeenCalled();
});
