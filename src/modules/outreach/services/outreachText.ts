/**
 * Funções puras de texto/telefone da divulgação: normalização de número,
 * modelo de mensagem ({{nome}}, {{link}} + variações {a|b|c}) e detecção de descadastro.
 */

/** DDDs brasileiros em uso. */
const VALID_DDD = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28, 31, 32, 33, 34, 35, 37, 38,
  41, 42, 43, 44, 45, 46, 47, 48, 49, 51, 53, 54, 55, 61, 62, 63, 64, 65, 66, 67, 68, 69,
  71, 73, 74, 75, 77, 79, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92, 93, 94, 95, 96, 97, 98, 99,
]);

/**
 * Normaliza para o formato da Evolution (somente dígitos, com DDI 55).
 * Aceita celulares brasileiros: 55 + DDD (2) + 9 dígitos (ou 8, legado).
 * Retorna null quando não parece um número brasileiro válido.
 */
export function normalizeLeadPhone(raw: string): string | null {
  let digits = String(raw ?? "").replace(/\D/g, "");
  if (!digits) return null;
  digits = digits.replace(/^0+/, "");

  if (digits.length === 10 || digits.length === 11) digits = `55${digits}`;
  if (!digits.startsWith("55")) return null;
  if (digits.length !== 12 && digits.length !== 13) return null;

  if (!VALID_DDD.has(Number(digits.slice(2, 4)))) return null;

  // Celular: 9 dígitos começando com 9 (ou 8 dígitos começando com 6-9, formato antigo).
  const subscriber = digits.slice(4);
  if (subscriber.length === 9 && subscriber[0] !== "9") return null;
  if (subscriber.length === 8 && !/^[6-9]/.test(subscriber)) return null;

  return digits;
}

export function firstName(name: string | null | undefined): string {
  const first = (name ?? "").trim().split(/\s+/)[0] ?? "";
  if (!first) return "";
  return first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
}

const SPINTAX = /\{([^{}|]+(?:\|[^{}|]*)+)\}/g;

/** Escolhe uma opção de cada grupo `{olá|oi|e aí}`. */
export function expandSpintax(text: string, rng: () => number = Math.random): string {
  return text.replace(SPINTAX, (_match, group: string) => {
    const options = group.split("|");
    return options[Math.floor(rng() * options.length)] ?? "";
  });
}

/** Único link permitido nas mensagens de divulgação. */
export const SITE_URL = "https://agendaja.dev.br/";

/** Endereços com http/www, ou domínio seguido de caminho. */
const ANY_LINK = /(?:https?:\/\/|www\.)\S+|\b[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\/\S*/gi;

/** Troca `{{nome}}`; sem nome, remove o marcador e o espaço antes dele. */
export function renderLeadTemplate(template: string, vars: { name?: string | null }): string {
  const name = firstName(vars.name);
  if (name) return template.replace(/\{\{\s*nome\s*\}\}/gi, name);
  return template.replace(/[ \t]*\{\{\s*nome\s*\}\}/gi, "");
}

/**
 * Mensagem final: modelo + variações. Sem rodapé.
 */
export function buildOutreachMessage(
  template: string,
  vars: { name?: string | null },
  rng: () => number = Math.random
): string {
  // Qualquer outro link escrito no modelo vira o do site.
  return expandSpintax(renderLeadTemplate(template, vars), rng)
    .replace(/\{\{\s*link\s*\}\}/gi, () => SITE_URL)
    .trim()
    .replace(ANY_LINK, () => SITE_URL);
}

function normalizeReply(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const OPT_OUT_EXACT = new Set([
  "sair",
  "parar",
  "pare",
  "stop",
  "cancelar",
  "cancela",
  "descadastrar",
  "remover",
  "remova",
  "nao",
  "n",
  "chega",
]);

const OPT_OUT_PREFIXES = [
  "sair ",
  "parar ",
  "pare ",
  "stop ",
  "cancelar ",
  "descadastrar",
  "nao quero",
  "nao tenho interesse",
  "sem interesse",
  "nao mande",
  "nao envie",
  "nao enviar",
  "me remova",
  "me remove",
  "me tire",
  "me exclua",
  "para de me",
  "pare de me",
  "nao me envie",
  "nao me mande",
];

/** A resposta do lead pede para não receber mais mensagens? */
export function isOptOutText(text: string): boolean {
  const normalized = normalizeReply(text);
  if (!normalized) return false;
  if (OPT_OUT_EXACT.has(normalized)) return true;
  return OPT_OUT_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

const INTEREST =
  /\b(sim|quero|queria|interesse|interessado|interessada|claro|bora|manda|mande|envia|envie|pode (mandar|enviar|mostrar|sim)|como funciona|me mostra|preco|valor|quanto custa|conhecer|saber mais|gostei|link)\b/;

/** A resposta mostra interesse? Na dúvida (ou com "não"), fica para atendimento humano. */
export function isInterestText(text: string, words = ""): boolean {
  const normalized = normalizeReply(text);
  if (/\bnao\b/.test(normalized)) return false;
  // Lista do painel (separada por vírgula); vazia = palavras padrão.
  const custom = words.split(",").map(normalizeReply).filter(Boolean);
  if (!custom.length) return INTEREST.test(normalized);
  return custom.some((word) => ` ${normalized} `.includes(` ${word} `));
}

/**
 * Lê uma lista colada/CSV: uma linha por lead, em qualquer ordem de colunas
 * ("Maria;11912345678", "11912345678,Maria", ou só o telefone).
 */
export function parseLeadLines(text: string): Array<{ phone: string; name?: string }> {
  const rows: Array<{ phone: string; name?: string }> = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const fields = trimmed.split(/[;,\t]/).map((field) => field.trim()).filter(Boolean);
    const phoneField = fields.find((field) => field.replace(/\D/g, "").length >= 10);
    if (!phoneField) continue;
    const nameField = fields.find((field) => field !== phoneField && /[A-Za-zÀ-ÿ]/.test(field));
    rows.push(nameField ? { phone: phoneField, name: nameField } : { phone: phoneField });
  }
  return rows;
}

/** O WhatsApp BR às vezes entrega o número sem o 9 (ou com). Testa as duas formas. */
export function phoneVariants(phone: string): string[] {
  const variants = new Set([phone]);
  if (phone.startsWith("55") && phone.length === 12) {
    variants.add(`${phone.slice(0, 4)}9${phone.slice(4)}`);
  }
  if (phone.startsWith("55") && phone.length === 13 && phone[4] === "9") {
    variants.add(`${phone.slice(0, 4)}${phone.slice(5)}`);
  }
  return Array.from(variants);
}
