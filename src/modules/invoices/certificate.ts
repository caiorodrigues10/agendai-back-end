import forge from "node-forge";

/**
 * Leitura de certificado digital A1 (PKCS#12 / .pfx / .p12).
 *
 * Helper PURO: recebe os bytes e a senha, não faz I/O nem grava nada.
 * Usa o certificado que possui a chave privada (folha), nunca o da cadeia (CA).
 *
 * Cifras cobertas (verificado com node-forge 1.4.5):
 * - legada: `pbeWithSHA1And3-KeyTripleDES-CBC` (padrão OpenSSL 1.x / Windows);
 * - moderna: PBES2 + PBKDF2 + AES-256-CBC com PRF HMAC-SHA256 (padrão OpenSSL 3.x).
 */
export type CertificateErrorCode =
  "INVALID_FILE" | "WRONG_PASSWORD" | "UNSUPPORTED" | "NO_PRIVATE_KEY" | "EXPIRED";

export class CertificateError extends Error {
  readonly code: CertificateErrorCode;

  constructor(code: CertificateErrorCode, message: string) {
    super(message);
    this.name = "CertificateError";
    this.code = code;
  }
}

export interface CertificateInfo {
  cnpj: string | null;
  /** Validade do certificado da chave privada (UTC). */
  notAfter: Date;
  /** Titular, ex.: "FOLHA TESTE AGENDAI" (nunca vai para log ou resposta de API). */
  subject: string;
}

/**
 * Normaliza o documento do titular PRESERVANDO letras (maiúsculas):
 * aceita o CNPJ alfanumérico ICP-Brasil (14 caracteres 0-9/A-Z), sem máscara.
 * Não confere os dígitos verificadores aqui — o valor vem assinado no certificado.
 */
export function normalizeHolderCnpj(value: string): string | null {
  const doc = value.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
  return /^[0-9A-Z]{14}$/.test(doc) ? doc : null;
}

/** ICP-Brasil: subjectAltName.otherName com OID 2.16.76.1.3.3. */
function holderCnpj(cert: forge.pki.Certificate): string | null {
  const san = cert.getExtension("subjectAltName") as { value?: unknown } | null;
  if (typeof san?.value !== "string") return null;
  try {
    const names = forge.asn1.fromDer(san.value).value;
    if (!Array.isArray(names)) return null;
    const documents = new Set<string>();
    for (const name of names) {
      if (
        name.tagClass !== forge.asn1.Class.CONTEXT_SPECIFIC ||
        name.type !== 0 ||
        !Array.isArray(name.value)
      )
        continue;
      const [oid, wrapped] = name.value;
      if (
        oid?.type !== forge.asn1.Type.OID ||
        typeof oid.value !== "string" ||
        forge.asn1.derToOid(oid.value) !== "2.16.76.1.3.3" ||
        !wrapped ||
        !Array.isArray(wrapped.value) ||
        wrapped.value.length !== 1
      )
        continue;
      const value = wrapped.value[0].value;
      const doc = typeof value === "string" ? normalizeHolderCnpj(value) : null;
      if (doc) documents.add(doc);
    }
    return documents.size === 1 ? [...documents][0] : null;
  } catch {
    return null;
  }
}

const MESSAGE: Record<CertificateErrorCode, string> = {
  INVALID_FILE: "O arquivo enviado não é um certificado .pfx/.p12 válido.",
  WRONG_PASSWORD: "Senha do certificado incorreta. Confira e envie novamente.",
  UNSUPPORTED:
    "Não foi possível abrir o certificado: tipo de cifra não suportado. Gere o arquivo .pfx novamente.",
  NO_PRIVATE_KEY:
    "O arquivo não contém a chave privada do certificado. Envie o arquivo .pfx completo emitido para a empresa.",
  EXPIRED: "Certificado vencido. Envie um certificado digital A1 novo.",
};

/** Erro de ASN.1/DER ou estrutura que não é um PFX. */
function isMalformed(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /Too few bytes|Invalid ASN\.1|Not ASN\.1|invalid structure|Cannot read PKCS#12/i.test(msg);
}

function isWrongPassword(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /Invalid password|wrong password|MAC could not be verified/i.test(msg);
}

function isUnsupported(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /Unsupported/i.test(msg);
}

function classify(err: unknown): CertificateError {
  if (isWrongPassword(err)) return new CertificateError("WRONG_PASSWORD", MESSAGE.WRONG_PASSWORD);
  if (isUnsupported(err)) return new CertificateError("UNSUPPORTED", MESSAGE.UNSUPPORTED);
  if (isMalformed(err)) return new CertificateError("INVALID_FILE", MESSAGE.INVALID_FILE);
  // Falha de decrypt com senha errada em cert bags não criptografados: mensagem do forge.
  const msg = err instanceof Error ? err.message : String(err);
  if (/decrypt|password/i.test(msg)) {
    return new CertificateError("WRONG_PASSWORD", MESSAGE.WRONG_PASSWORD);
  }
  return new CertificateError("INVALID_FILE", MESSAGE.INVALID_FILE);
}

function subjectOf(cert: forge.pki.Certificate): string {
  return cert.subject.attributes
    .map((attr) => `${attr.shortName ?? attr.name ?? ""}=${attr.value ?? ""}`)
    .filter((part) => !part.startsWith("="))
    .join(", ");
}

/** RSA é o padrão ICP-Brasil (A1). Compara a chave pública do certificado com a privada do PFX. */
function matchesPrivateKey(cert: forge.pki.Certificate, key: forge.pki.rsa.PrivateKey): boolean {
  const pub = cert.publicKey as unknown as Partial<forge.pki.rsa.PublicKey>;
  try {
    return !!pub.n && !!pub.e && pub.n.compareTo(key.n) === 0 && String(pub.e) === String(key.e);
  } catch {
    return false;
  }
}

/** Abre o PFX e devolve validade/titular, sem checar se está vencido. */
function parseCertificate(buffer: Buffer, password: string): CertificateInfo {
  if (!buffer || buffer.length === 0) {
    throw new CertificateError("INVALID_FILE", MESSAGE.INVALID_FILE);
  }

  let asn1: forge.asn1.Asn1;
  try {
    asn1 = forge.asn1.fromDer(forge.util.createBuffer(buffer.toString("binary")));
  } catch (err) {
    throw classify(err);
  }

  let p12: forge.pkcs12.Pkcs12Pfx;
  try {
    p12 = forge.pkcs12.pkcs12FromAsn1(asn1, password);
  } catch (err) {
    throw classify(err);
  }

  const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? [];
  const keyBags = (
    p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[
      forge.pki.oids.pkcs8ShroudedKeyBag
    ] ?? []
  ).concat(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ?? []);

  const certs = certBags
    .map((bag: forge.pkcs12.Bag) => bag.cert)
    .filter((cert): cert is forge.pki.Certificate => !!cert);
  const keys = keyBags
    .map((bag: forge.pkcs12.Bag) => bag.key)
    .filter((key): key is forge.pki.rsa.PrivateKey => !!key);

  if (certs.length === 0) {
    throw new CertificateError("INVALID_FILE", MESSAGE.INVALID_FILE);
  }
  if (keys.length === 0) {
    throw new CertificateError("NO_PRIVATE_KEY", MESSAGE.NO_PRIVATE_KEY);
  }

  // O certificado da folha é o cuja chave pública bate com a chave privada do arquivo.
  const holder = certs.find((cert) => keys.some((key) => matchesPrivateKey(cert, key)));

  if (!holder) {
    throw new CertificateError("NO_PRIVATE_KEY", MESSAGE.NO_PRIVATE_KEY);
  }

  const notAfter = holder.validity.notAfter;
  if (!(notAfter instanceof Date) || Number.isNaN(notAfter.getTime())) {
    throw new CertificateError("INVALID_FILE", MESSAGE.INVALID_FILE);
  }

  return { notAfter, subject: subjectOf(holder), cnpj: holderCnpj(holder) };
}

/**
 * Abre o PKCS#12 e devolve validade e titular do certificado que tem a chave privada.
 * Recusa certificado vencido. Lança {@link CertificateError} com mensagem pronta
 * para o usuário (o chamador converte em HTTP 400).
 */
export function readCertificate(
  buffer: Buffer,
  password: string,
  now: Date = new Date()
): CertificateInfo {
  const info = parseCertificate(buffer, password);
  if (info.notAfter.getTime() <= now.getTime()) {
    const formatted = info.notAfter.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
    throw new CertificateError(
      "EXPIRED",
      `Certificado vencido em ${formatted}. Envie um certificado digital A1 novo.`
    );
  }
  return info;
}

/**
 * Variante tolerante para recalcular a validade de um certificado já salvo:
 * devolve `null` em vez de lançar (a tela não pode quebrar por isso).
 * Um certificado vencido devolve a data mesmo assim — quem avisa é a tela.
 */
export function readCertificateExpiry(buffer: Buffer, password: string): Date | null {
  try {
    return parseCertificate(buffer, password).notAfter;
  } catch {
    return null;
  }
}
