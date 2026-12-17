import forge from "node-forge";

/**
 * Gera certificados A1 de teste em tempo de execução — nenhum .pfx é versionado.
 *
 * Cifras cobertas:
 * - `3des`: `pbeWithSHA1And3-KeyTripleDES-CBC` (legada, OpenSSL 1.x / Windows);
 * - `aes256`: PBES2 + PBKDF2 + AES-256-CBC com PRF HMAC-SHA256 (OpenSSL 3.x).
 */
export type TestPfxAlgorithm = "3des" | "aes256";

export interface TestPfxOptions {
  password: string;
  algorithm?: TestPfxAlgorithm;
  /** Validade final do certificado da folha (padrão: ~1 ano a partir de hoje). */
  notAfter?: Date;
  notBefore?: Date;
  commonName?: string;
  cnpj?: string;
  /** Inclui um certificado de cadeia (CA) junto: o leitor deve escolher a folha. */
  withChain?: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

let cachedLeafKeys: forge.pki.rsa.KeyPair | null = null;
let cachedCaKeys: forge.pki.rsa.KeyPair | null = null;

/** Chaves RSA única por suíte (gerar RSA é caro demais para cada teste). */
function leafKeys(): forge.pki.rsa.KeyPair {
  if (!cachedLeafKeys) cachedLeafKeys = forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 });
  return cachedLeafKeys;
}

function caKeys(): forge.pki.rsa.KeyPair {
  if (!cachedCaKeys) cachedCaKeys = forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 });
  return cachedCaKeys;
}

const NAME = (cn: string): forge.pki.CertificateField[] => [
  { name: "commonName", value: cn },
  { name: "organizationName", value: "AGENDAI TESTE" },
];

function makeCert(input: {
  subject: forge.pki.CertificateField[];
  issuer: forge.pki.CertificateField[];
  publicKey: forge.pki.rsa.PublicKey;
  signingKey: forge.pki.rsa.PrivateKey;
  notBefore: Date;
  notAfter: Date;
  isCa: boolean;
  cnpj?: string;
}): forge.pki.Certificate {
  const cert = forge.pki.createCertificate();
  cert.publicKey = input.publicKey;
  cert.serialNumber = "01";
  cert.validity.notBefore = input.notBefore;
  cert.validity.notAfter = input.notAfter;
  cert.setSubject(input.subject);
  cert.setIssuer(input.issuer);
  cert.setExtensions([
    { name: "basicConstraints", cA: input.isCa },
    {
      name: "keyUsage",
      digitalSignature: true,
      keyEncipherment: true,
      ...(input.isCa ? { keyCertSign: true } : {}),
    },
    { name: "subjectKeyIdentifier" },
    ...(input.cnpj
      ? [
          {
            name: "subjectAltName",
            value: forge.asn1
              .toDer(
                forge.asn1.create(0, 16, true, [
                  forge.asn1.create(128, 0, true, [
                    forge.asn1.create(0, 6, false, forge.asn1.oidToDer("2.16.76.1.3.3").getBytes()),
                    forge.asn1.create(128, 0, true, [forge.asn1.create(0, 4, false, input.cnpj)]),
                  ]),
                ])
              )
              .getBytes(),
          },
        ]
      : []),
  ]);
  cert.sign(input.signingKey, forge.md.sha256.create());
  return cert;
}

/** Monta o .pfx em memória (folha + opcionalmente a cadeia). */
export function createTestPfx(options: TestPfxOptions): Buffer {
  const {
    password,
    algorithm = "3des",
    commonName = "AGENDAI TESTE LTDA",
    withChain = false,
  } = options;
  const now = Date.now();
  const notBefore = options.notBefore ?? new Date(now - DAY_MS);
  const notAfter = options.notAfter ?? new Date(now + 364 * DAY_MS);

  const own = leafKeys();
  const issuerCn = withChain ? "CA AGENDAI TESTE" : commonName;
  const leaf = makeCert({
    subject: NAME(commonName),
    issuer: NAME(issuerCn),
    publicKey: own.publicKey,
    signingKey: withChain ? caKeys().privateKey : own.privateKey,
    notBefore,
    notAfter,
    isCa: false,
    cnpj: options.cnpj,
  });

  const chain: forge.pki.Certificate[] = [leaf];
  if (withChain) {
    const ca = caKeys();
    chain.push(
      makeCert({
        subject: NAME("CA AGENDAI TESTE"),
        issuer: NAME("CA AGENDAI TESTE"),
        publicKey: ca.publicKey,
        signingKey: ca.privateKey,
        notBefore: new Date(now - 365 * DAY_MS),
        notAfter: new Date(now + 3650 * DAY_MS),
        isCa: true,
      })
    );
  }

  const p12 = forge.pkcs12.toPkcs12Asn1(own.privateKey, chain, password, {
    algorithm,
    count: 2048,
  });
  return Buffer.from(forge.asn1.toDer(p12).getBytes(), "binary");
}
