import { afterEach, describe, expect, it, vi } from "vitest";
import { buildVerifyEmail } from "./authEmails";

const build = () => buildVerifyEmail({ ownerName: "Ana Souza", email: "ana@x.com", token: "abc" });

describe("e-mail de verificação", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("usa PUBLIC_API_URL, sem barra nem /api repetido", () => {
    vi.stubEnv("PUBLIC_API_URL", "https://api.exemplo.com/api/");
    expect(build().text).toContain("https://api.exemplo.com/api/auth/verify-email?token=abc");
  });

  it("em produção sem URL de API usa o front, nunca localhost", () => {
    for (const k of ["PUBLIC_API_URL", "API_PUBLIC_URL", "BACKEND_URL", "RENDER_EXTERNAL_URL"]) vi.stubEnv(k, "");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("FRONTEND_URL", "https://agendaja.dev.br");
    expect(build().text).toContain("https://agendaja.dev.br/api/auth/verify-email?token=abc");
    expect(build().html).toContain("https://agendaja.dev.br/brand/agendaja-logo-email.png");
  });
});
