import { describe, it, expect } from "vitest";
import { CertificateError, readCertificate, readCertificateExpiry } from "./certificate";
import { createTestPfx } from "./certificateTestUtils";

const PASSWORD = "senha-do-certificado";

describe("readCertificate (PKCS#12)", () => {
  it("abre o .pfx com cifra legada (3DES) e devolve validade e titular", () => {
    const pfx = createTestPfx({ password: PASSWORD, algorithm: "3des" });
    const info = readCertificate(pfx, PASSWORD);
    expect(info.notAfter.getTime()).toBeGreaterThan(Date.now());
    expect(info.subject).toContain("AGENDAI TESTE LTDA");
  });

  it("abre o .pfx com cifra moderna (AES-256/SHA-256)", () => {
    const pfx = createTestPfx({ password: PASSWORD, algorithm: "aes256" });
    const info = readCertificate(pfx, PASSWORD);
    expect(info.notAfter.getTime()).toBeGreaterThan(Date.now());
    expect(info.subject).toContain("AGENDAI TESTE LTDA");
  });

  it("usa o certificado da chave privada, não o da cadeia", () => {
    const notAfter = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
    const pfx = createTestPfx({
      password: PASSWORD,
      algorithm: "3des",
      withChain: true,
      commonName: "FOLHA AGENDAI LTDA",
      notAfter,
    });
    const info = readCertificate(pfx, PASSWORD);
    // A cadeia (CA) vale 10 anos: se valesse a da cadeia, o subject/não bateria.
    expect(info.subject).toContain("FOLHA AGENDAI LTDA");
    expect(info.subject).not.toContain("CA AGENDAI TESTE");
    // X.509 guarda notAfter com precisão de segundo (o .ms do Date é arredondado).
    expect(Math.floor(info.notAfter.getTime() / 1000)).toBe(Math.floor(notAfter.getTime() / 1000));
  });

  it("senha errada devolve erro claro de senha", () => {
    const pfx = createTestPfx({ password: PASSWORD, algorithm: "3des" });
    try {
      readCertificate(pfx, "outra-senha");
      throw new Error("não deveria abrir");
    } catch (err) {
      expect(err).toBeInstanceOf(CertificateError);
      expect((err as CertificateError).code).toBe("WRONG_PASSWORD");
      expect((err as CertificateError).message).toMatch(/senha/i);
    }
  });

  it("certificado vencido é recusado com a data do vencimento", () => {
    const pfx = createTestPfx({
      password: PASSWORD,
      algorithm: "aes256",
      notBefore: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000),
      notAfter: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
    });
    try {
      readCertificate(pfx, PASSWORD);
      throw new Error("não deveria aceitar certificado vencido");
    } catch (err) {
      expect(err).toBeInstanceOf(CertificateError);
      expect((err as CertificateError).code).toBe("EXPIRED");
      expect((err as CertificateError).message).toMatch(/vencido em \d{2}\/\d{2}\/\d{4}/);
    }
  });

  it("arquivo corrompido ou que não é .pfx devolve erro de arquivo", () => {
    for (const garbage of [
      Buffer.from("isto nao e um certificado"),
      Buffer.from([0x30, 0x82, 0x01, 0x00]),
      Buffer.alloc(0),
    ]) {
      try {
        readCertificate(garbage, PASSWORD);
        throw new Error("não deveria abrir arquivo inválido");
      } catch (err) {
        expect(err).toBeInstanceOf(CertificateError);
        expect((err as CertificateError).code).toBe("INVALID_FILE");
      }
    }
  });

  it("arquivo sem chave privada é recusado", () => {
    // Só o certificado em PEM não é um PFX.
    const pfx = createTestPfx({ password: PASSWORD, algorithm: "3des" });
    const truncatedKey = pfx.subarray(0, Math.floor(pfx.length / 2));
    expect(() => readCertificate(truncatedKey, PASSWORD)).toThrow(CertificateError);
  });

  it("preserva o CNPJ numérico do titular no certificado", () => {
    const pfx = createTestPfx({ password: PASSWORD, algorithm: "3des", cnpj: "12345678000195" });
    expect(readCertificate(pfx, PASSWORD).cnpj).toBe("12345678000195");
  });

  it("preserva as letras do CNPJ alfanumérico do titular (maiúsculas)", () => {
    const pfx = createTestPfx({ password: PASSWORD, algorithm: "3des", cnpj: "AB123456780026" });
    expect(readCertificate(pfx, PASSWORD).cnpj).toBe("AB123456780026");
    const lower = createTestPfx({
      password: PASSWORD,
      algorithm: "aes256",
      cnpj: "ab123456780026",
    });
    expect(readCertificate(lower, PASSWORD).cnpj).toBe("AB123456780026");
  });

  it("sem documento do titular, cnpj é null", () => {
    const pfx = createTestPfx({ password: PASSWORD, algorithm: "3des" });
    expect(readCertificate(pfx, PASSWORD).cnpj).toBeNull();
  });

  it("readCertificateExpiry devolve null sem lançar (leitura tolerante)", () => {
    const valid = createTestPfx({ password: PASSWORD, algorithm: "3des" });
    const expired = createTestPfx({
      password: PASSWORD,
      notBefore: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000),
      notAfter: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
    });
    expect(readCertificateExpiry(valid, PASSWORD)).toBeInstanceOf(Date);
    // Vencido devolve a data (a tela é quem avisa), arquivo inválido devolve null.
    expect(readCertificateExpiry(expired, PASSWORD)).toBeInstanceOf(Date);
    expect(readCertificateExpiry(Buffer.from("lixo"), PASSWORD)).toBeNull();
    expect(readCertificateExpiry(valid, "senha-errada")).toBeNull();
  });
});
