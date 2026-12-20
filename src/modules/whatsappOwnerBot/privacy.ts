/**
 * Privacidade das respostas, da auditoria e do estado do assistente.
 *
 * Nenhuma resposta ou registro pode conter CPF completo, CNPJ completo,
 * telefone completo ou e-mail completo. O texto é mascarado no ponto único de
 * saída (`reply`, `log`, `logCommand`) e também na fronteira da persistência
 * da auditoria, para que nenhum caminho direto escape da regra.
 *
 * A entrada é mantida somente enquanto o comando é processado. Valores
 * estruturados necessários à operação (por exemplo, o telefone escolhido
 * para uma mensagem) ficam no estado temporário da conversa, com TTL curto.
 */

/** CPF precedido da palavra "CPF", com pontos, espaços ou hífen. */
const CPF_CONTEXT_PATTERN =
  /(\bCPF\b[^0-9\n]{0,40})(\d{3}(?:[.\s-]?\d{3}){2}[-\s]?\d{2})\b/giu;

/** CNPJ precedido da palavra "CNPJ", com pontos, espaços ou hífen. */
const CNPJ_CONTEXT_PATTERN =
  /(\bCNPJ\b[^0-9\n]{0,40})(\d{2}(?:[.\s-]?\d{3}){2}\/\d{4}[-\s]?\d{2})\b/giu;

/**
 * Telefone explicitamente identificado. O contexto permite mascarar também
 * números locais de 8 ou 9 dígitos, que são ambíguos fora de um telefone.
 */
const PHONE_CONTEXT_PATTERN =
  /(\b(?:telefone|whatsapp|celular)\b\s*:?\s*)(\+?\d[\d\s().-]{7,20}\d)\b/giu;

/** CNPJ com ou sem alguns separadores; a barra é obrigatória. */
const CNPJ_PATTERN = /\b\d{2}(?:[.\s-]?\d{3}){2}\/\d{4}[-\s]?\d{2}\b/g;

/**
 * CPF com ou sem separadores. Um bloco de 11 dígitos sem contexto é
 * ambíguo: o validador de dígitos verificáveis decide entre CPF e telefone.
 */
const CPF_PATTERN = /\b\d{3}(?:[.\s-]?\d{3}){2}[-\s]?\d{2}\b/g;

/** Telefone brasileiro com DDD, espaços, parênteses ou hífen. */
const PHONE_FORMATTED_PATTERN =
  /(?:\+?55[\s-]?)?(?:\(\d{2}\)|\b\d{2})[\s.-]?\d{4,5}[\s.-]?\d{4}\b/g;

/** Telefone local solto (10 ou 11 dígitos). */
const PHONE_BARE_PATTERN = /\b\d{10,11}\b/g;

/** Telefone internacional solto (12 ou 13 dígitos, começando por 55). */
const INTERNATIONAL_PHONE_PATTERN = /\b55\d{10,11}\b/g;

/** E-mail: joao@email.com vira j***@email.com. */
const EMAIL_PATTERN = /([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;

function digitsOnly(value: string): string {
  return value.replace(/\D/g, "");
}

/** CPF válido pelos dígitos verificáveis. */
export function isValidOwnerBotCpf(value: string): boolean {
  const cpf = digitsOnly(value);
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;

  const firstDigit = Number(cpf[9]);
  const firstSum = cpf
    .slice(0, 9)
    .split("")
    .reduce((sum, digit, index) => sum + Number(digit) * (10 - index), 0);
  const firstCheck = (firstSum * 10) % 11;
  const expectedFirst = firstCheck === 10 ? 0 : firstCheck;
  if (firstDigit !== expectedFirst) return false;

  const secondDigit = Number(cpf[10]);
  const secondSum = cpf
    .slice(0, 10)
    .split("")
    .reduce((sum, digit, index) => sum + Number(digit) * (11 - index), 0);
  const secondCheck = (secondSum * 10) % 11;
  const expectedSecond = secondCheck === 10 ? 0 : secondCheck;
  return secondDigit === expectedSecond;
}

/**
 * Mascara canônica de telefone. Preserva no máximo os quatro últimos
 * dígitos; DDD e DDI não são expostos.
 */
export function maskOwnerBotPhone(value: string): string {
  if (/^\*{3}\d{4}$/.test(value)) return value;
  const digits = digitsOnly(value);
  if (digits.length <= 4) return "***";
  return `***${digits.slice(-4)}`;
}

/**
 * Mascara dados sensíveis de um texto.
 *
 * A ordem importa: os padrões com contexto explícito vêm primeiro; depois
 * CNPJ, CPF e telefones. Um CPF sem pontuação só recebe a máscara de CPF
 * quando os dígitos verificáveis são válidos; caso contrário, é tratado
 * como telefone para não expor um número local completo.
 */
export function sanitizeOwnerBotText(text: string): string {
  if (!text) return text;

  return text
    .replace(CPF_CONTEXT_PATTERN, (_full, label: string) => `${label}***.***.***-**`)
    .replace(CNPJ_CONTEXT_PATTERN, (_full, label: string) => `${label}**.***.***/****-**`)
    .replace(PHONE_CONTEXT_PATTERN, (_full, label: string, phone: string) => {
      const digits = digitsOnly(phone);
      if (digits.length < 8 || digits.length > 13) return `${label}${phone}`;
      return `${label}${maskOwnerBotPhone(phone)}`;
    })
    .replace(CNPJ_PATTERN, "**.***.***/****-**")
    .replace(CPF_PATTERN, (match) => {
      return isValidOwnerBotCpf(match)
        ? "***.***.***-**"
        : maskOwnerBotPhone(match);
    })
    .replace(PHONE_FORMATTED_PATTERN, (match) => maskOwnerBotPhone(match))
    .replace(INTERNATIONAL_PHONE_PATTERN, (match) => maskOwnerBotPhone(match))
    .replace(PHONE_BARE_PATTERN, (match) => maskOwnerBotPhone(match))
    .replace(EMAIL_PATTERN, (_full, local: string, domain: string) => `${local[0]}***@${domain}`);
}

/**
 * Mascara recursivamente strings de um valor estruturado (payload de log).
 * Não há corte por profundidade: strings continuam protegidas em qualquer
 * nível. Referências circulares são substituídas por um marcador seguro.
 */
export function sanitizeOwnerBotValue<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value === "string") return sanitizeOwnerBotText(value) as unknown as T;
  if (Array.isArray(value)) {
    if (seen.has(value)) return "[Circular]" as unknown as T;
    seen.add(value);
    const result = value.map((item) => sanitizeOwnerBotValue(item, seen)) as unknown as T;
    seen.delete(value);
    return result;
  }
  if (value && typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    // Objetos de domínio (Date, Decimal etc.) mantêm seu tipo; apenas
    // registros JSON/estruturados são percorridos recursivamente.
    if (prototype !== Object.prototype && prototype !== null) return value;
    if (seen.has(value)) return "[Circular]" as unknown as T;
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = sanitizeOwnerBotValue(item, seen);
    }
    seen.delete(value);
    return out as unknown as T;
  }
  return value;
}
