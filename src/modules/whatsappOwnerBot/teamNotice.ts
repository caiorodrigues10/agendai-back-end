/** O que a equipe já sabe sobre um atendimento. */
export type TeamNotice = {
  /** "AAAA-MM-DD HH:mm" do último horário considerado. */
  slot?: string;
  /** Quem sabe que o atendimento existe. */
  told: string[];
  /** Quem já recebeu o aviso do dia para este horário. */
  text: string[];
  /** "telefone|idDaFoto" entregues. */
  photos: string[];
  /** Quem ainda precisa saber da remarcação. */
  moved: string[];
  /** Quem já recebeu o cancelamento. */
  cancelled: string[];
  /** Avisado pela versão anterior: não repetir aviso nem foto neste horário. */
  legacy?: boolean;
  /** Cancelado antes desta versão. */
  skipCancel?: boolean;
};

export type NoticeAppointment = {
  status: string;
  cancellationSource: string | null;
  day: string;
  time: string;
  customerName: string;
  serviceName?: string | null;
  staffName?: string | null;
};

export type NoticeContext = {
  today: string;
  nowTime: string;
  /** Já passou da hora de começar os avisos do dia. */
  morning: boolean;
  team: string[];
  staff: string[];
  photoIds: string[];
  sendText(phone: string, text: string): Promise<boolean>;
  sendPhoto(phone: string, photoId: string): Promise<boolean>;
};

const label = (day: string, today: string) =>
  day === today ? "hoje" : `${day.slice(8, 10)}/${day.slice(5, 7)}`;

const add = (list: string[], value: string) => {
  if (!list.includes(value)) list.push(value);
};

/** Envia o que falta e devolve o novo estado. Falhas ficam para a próxima rodada. */
export async function processNotice(
  item: NoticeAppointment,
  previous: Partial<TeamNotice> | null,
  ctx: NoticeContext
): Promise<TeamNotice> {
  const state: TeamNotice = {
    ...previous,
    told: [...(previous?.told ?? [])],
    text: [...(previous?.text ?? [])],
    photos: [...(previous?.photos ?? [])],
    moved: [...(previous?.moved ?? [])],
    cancelled: [...(previous?.cancelled ?? [])],
  };
  if (state.legacy) {
    state.told = [...ctx.team];
    state.text = [...ctx.team];
    state.photos = ctx.team.flatMap((phone) => ctx.photoIds.map((id) => `${phone}|${id}`));
    state.legacy = false;
  }

  const slot = `${item.day} ${item.time}`;
  const past = slot < `${ctx.today} ${ctx.nowTime}`;
  const service = item.serviceName ? `\nServiço: ${item.serviceName}` : "";
  const staff = item.staffName ? `\nProfissional: ${item.staffName}` : "";

  if (item.status === "CANCELLED") {
    if (past || state.skipCancel) return state;
    // Quem já sabia, mais os funcionários. Expiração automática só avisa quem sabia.
    const targets = new Set([
      ...state.told,
      ...(item.cancellationSource === "SYSTEM" ? [] : ctx.staff),
    ]);
    const text = `❌ *Cancelado:* ${item.customerName}, ${label(item.day, ctx.today)} às ${item.time}${service}`;
    for (const phone of targets) {
      if (!ctx.team.includes(phone) || state.cancelled.includes(phone)) continue;
      if (await ctx.sendText(phone, text)) state.cancelled.push(phone);
    }
    return state;
  }

  state.cancelled = [];
  state.skipCancel = false;
  if (state.slot && state.slot !== slot) {
    state.moved = [...state.told];
    state.text = [];
    // Outro dia: a foto vai de novo junto com o aviso daquele dia.
    if (item.day !== ctx.today) state.photos = [];
  }
  state.slot = slot;
  if (past) return state;

  const moved = `🔁 *Remarcado:* ${item.customerName} agora é ${label(item.day, ctx.today)} às *${item.time}*${service}${staff}`;
  for (const phone of [...state.moved]) {
    if (!ctx.team.includes(phone) || !(await ctx.sendText(phone, moved))) continue;
    state.moved = state.moved.filter((value) => value !== phone);
    if (item.day === ctx.today) add(state.text, phone);
  }

  if (item.day !== ctx.today || !ctx.morning) return state;

  const reminder = `📅 Hoje às *${item.time}*: ${item.customerName}${service}${staff}`;
  for (const phone of ctx.team) {
    if (!state.text.includes(phone)) {
      if (!(await ctx.sendText(phone, reminder))) continue;
      state.text.push(phone);
      add(state.told, phone);
      state.moved = state.moved.filter((value) => value !== phone);
    }
    for (const id of ctx.photoIds) {
      const key = `${phone}|${id}`;
      if (!state.photos.includes(key) && (await ctx.sendPhoto(phone, id))) state.photos.push(key);
    }
  }
  return state;
}
