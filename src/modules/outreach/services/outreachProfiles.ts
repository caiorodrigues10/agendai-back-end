/** Perfil padrão de cada ramo: público e o que ele agenda. A Barbearia ("global") tem o texto próprio. */
const SEGMENTS: Record<string, [string, string]> = {
  "cat-hairsalon": ["salões de cabelo", "cortes, coloração e escova"],
  "cat-nailstudio": ["manicures e nail designers", "unhas, alongamento e pedicure"],
  "cat-petshop": ["petshops", "banho e tosa"],
  "cat-beautystudio": ["studios de beleza", "procedimentos de beleza"],
  "cat-lashbrowstudio": ["profissionais de cílios e sobrancelhas", "extensão, design e manutenção"],
  "cat-aesthetics": ["clínicas de estética", "sessões e protocolos"],
  "cat-spa": ["spas e espaços de massagem", "massagens e rituais"],
  "cat-makeupstudio": ["profissionais de maquiagem e penteado", "produções e provas"],
  "cat-physiotherapy": ["fisioterapeutas e quiropraxistas", "sessões e retornos"],
  "cat-nutrition": ["nutricionistas", "consultas e retornos"],
  "cat-psychotherapy": ["psicólogos e terapeutas", "sessões"],
  "cat-veterinary": ["clínicas veterinárias", "consultas e vacinas"],
  "cat-carwash": ["lava jatos", "lavagens e polimentos"],
  "cat-autorepair": ["oficinas mecânicas", "revisões e serviços"],
  "cat-photostudio": ["fotógrafos", "ensaios"],
  "cat-tattoopiercing": ["estúdios de tatuagem e piercing", "sessões e orçamentos"],
  "cat-coaching": ["consultores e coaches", "reuniões e sessões"],
  "cat-privateclasses": ["professores particulares", "aulas"],
  "cat-techsupport": ["assistências técnicas", "atendimentos e reparos"],
  "cat-homeservices": ["prestadores de serviços em domicílio", "visitas e serviços"],
  "cat-lawfirm": ["escritórios de advocacia", "consultas e reuniões"],
  "cat-other": ["negócios que atendem com hora marcada", "horários"],
};

const LINK_ENDING = "{Conheça|Dá uma olhada} no site:\n{{link}}";

/** Troca o antigo pedido de \"quero\" pelo link, também em textos já salvos no painel. */
export const withSiteLink = (message: string) => message.replace('Quer conhecer? Responda "quero".', LINK_ENDING);

export function defaultProfile(id: string): { firstMessage: string; followUpMessage: string } | null {
  const segment = SEGMENTS[id];
  if (!segment) return null;
  const [audience, services] = segment;
  return {
    firstMessage: `{Olá|Oi} {{nome}}! Aqui é do AgendaJá, um sistema para ${audience}.\n\n🎁 *1º mês totalmente GRÁTIS*, depois só *R$ 15 por mês*\n\n💬 *WhatsApp automático:* confirmação e lembrete para o seu cliente\n📅 Agendamento de ${services} pelo link, 24h, sem baixar app\n💰 Financeiro e controle da equipe\n👥 Cadastro de clientes, fidelidade e promoções\n🛍️ Página do seu negócio e venda de produtos\n\n${LINK_ENDING}`,
    followUpMessage: `Que bom! 😊 O maior destaque é o *WhatsApp trabalhando por você*:\n✅ Confirma o horário assim que o cliente agenda\n⏰ Envia o lembrete sozinho, para reduzir faltas\n🔁 Ajuda a chamar de volta quem sumiu\n\nE ainda: agendamento online de ${services}, financeiro, equipe, clientes, fidelidade, promoções, produtos e a página do seu negócio.\n\n🎁 *1º mês totalmente GRÁTIS*, depois só *R$ 15 por mês*:\n{{link}}`,
  };
}
