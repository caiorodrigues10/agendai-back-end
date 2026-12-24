import { maskPhone } from "../messages";
import { formatBRL, formatBRLShort, formatPercent } from "./money";
import { ownerBotToday } from "./periods";
import { compareShortPeriods } from "./financeCompare";
import { extractOwnerBotPaymentMethod } from "./extractors";
import { calendarDate, financePeriod, INVALID_DATE_MESSAGE } from "./financePeriod";
import { findByIdOrName, numberedList, shortDate, suggestionsLine } from "./helpers";
import { shopDateKey } from "@/modules/financial/ledger/shopTime";
import type { IFiadoResponseDTO } from "@/modules/fiado/dtos/IFiadoDTO";
import type {
  OwnerBotCommand,
  OwnerBotCommandContext,
  OwnerBotCommandOutcome,
  OwnerBotEntities,
  OwnerBotPeriod,
} from "./types";

/**
 * Comandos financeiros.
 *
 * Todos os números vêm dos MESMOS use cases do app:
 * - `GetBarbershopInsightsUseCase` (faturamento, ticket, mejores serviços/dias);
 * - `ProfitUseCases` (lucro, margem, comparação mensal);
 * - `CashMovementUseCases` / `computeDay` (caixa do dia, entradas e saídas);
 * - `ListExpensesUseCase` (despesas), `ListFiadosUseCase` (fiado),
 *   `CommissionRepository` (comissões), `GoalUseCases` (metas).
 *
 * Nenhum valor é calculado "por conta própria": o bot só formata o que o
 * app já mostra.
 */
export const financialCommands: OwnerBotCommand[] = [
  {
    id: "fin.revenue",
    category: "FINANCEIRO",
    risk: "READ",
    triggers: [
      /\b(faturamento|faturei|faturou|quanto (fiz|ganhei|recebi|entrou)|total (de|do) (vendas|receita))\b/,
      /\bquanto (vendi|fiz no (dia|mes|mes))\b/,
      /\b(resumo|resumo financeiro)\b.*\b(hoje|mes|semana)\b/,
    ],
    keywords: ["faturamento", "quanto", "ganhei", "recebi"],
    description: "Faturamento, ticket e atendimentos do período",
    examples: ["faturamento de hoje", "quanto fiz este mês", "faturamento de outubro"],
    async run(ctx, entities) {
      const period = financePeriod(entities, ctx, "day");
      if (!period) return { text: INVALID_DATE_MESSAGE, suggestions: [] };
      const text = await revenueForPeriod(ctx, period, entities);
      return {
        text,
        suggestions: ["caixa de hoje", "despesas do mês", "lucro do mês"],
      };
    },
  },

  {
    id: "fin.ticket",
    category: "FINANCEIRO",
    risk: "READ",
    triggers: [
      /\bticket (medio|médio)\b/,
      /\bquanto (media|media) (cada|por)\b/,
      /\bquanto da em media\b/,
      /\bvalor medio\b/,
    ],
    keywords: ["ticket", "medio", "valor"],
    description: "Ticket médio",
    examples: ["ticket médio", "quanto dá em média"],
    async run(ctx, entities) {
      const period = financePeriod(entities, ctx, "month");
      if (!period) return { text: INVALID_DATE_MESSAGE, suggestions: [] };
      if (period.kind === "month" && period.monthKey) {
        const profit = await ctx.actions.computePeriodProfit(
          ctx.actor.barbershopId,
          period.monthKey
        );
        const { totalRevenue, totalAppointments } = profit.summary;
        if (!totalAppointments) {
          return {
            text: `Não há ${ctx.labels.ticketUnit}s concluídos em ${period.label} para calcular o ticket médio.`,
            suggestions: ["faturamento do mês", "agenda do mês"],
          };
        }
        return {
          text: `Ticket médio de ${period.label}: ${formatBRL(totalRevenue / totalAppointments)} por ${
            totalAppointments
          } ${totalAppointments === 1 ? ctx.labels.ticketUnit : `${ctx.labels.ticketUnit}s`}.`,
          suggestions: ["faturamento do mês", "melhores clientes"],
        };
      }

      const insights = await ctx.actions.insights(ctx.actor.barbershopId, "30d", period);
      return {
        text: `Ticket médio (${period.label}): ${formatBRL(insights.kpis.avgTicket)} por ${
          ctx.labels.ticketUnit
        }.`,
        suggestions: ["faturamento do mês", "melhor serviço"],
      };
    },
  },

  {
    id: "fin.cash",
    category: "FINANCEIRO",
    risk: "READ",
    triggers: [
      /\b(caixa|saldo|quanto (tem|ha) (no|de) caixa|entradas|saidas|saídas)\b/,
      /\b(dinheiro|pix|cartao|cartão)\b.*\b(do dia|hoje)\b/,
    ],
    keywords: ["caixa", "saldo", "entradas"],
    description: "Caixa do dia: entradas, saídas e formas de pagamento",
    examples: ["como está o caixa", "quanto tem no caixa hoje"],
    async run(ctx, entities) {
      const period = financePeriod(entities, ctx, "day");
      if (!period) return { text: INVALID_DATE_MESSAGE, suggestions: [] };
      // Um dia tem o detalhe por forma de pagamento; semana e mês somam o intervalo.
      const date = period.kind === "day" ? shopDateKey(period.from, ctx.timezone) : undefined;
      const [figures, summary] = await Promise.all([
        date
          ? ctx.actions.dayFigures(ctx.actor.barbershopId, date)
          : ctx.actions.rangeFigures(ctx.actor.barbershopId, period.from, period.to),
        date ? ctx.actions.cashSummary(ctx.actor.barbershopId, calendarDate(date)) : undefined,
      ]);

      const methods = Object.entries(summary?.summary ?? {})
        .filter(([, value]) => value.count > 0)
        .map(([method, value]) => `${methodLabel(method)}: ${formatBRL(value.total)}`)
        .join("\n");

      const lines = [
        `Caixa de ${period.label}:`,
        `• Dinheiro: ${formatBRL(figures.cashReceived)}`,
        `• Pix: ${formatBRL(figures.pixReceived)}`,
        `• Cartão: ${formatBRL(figures.cardReceived)}`,
        `• Despesas: ${formatBRL(figures.expenses)}`,
        `• Fiado recebido: ${formatBRL(figures.fiadoPaid)}`,
        `• Venda de produtos: ${formatBRL(figures.productSales)}`,
      ];

      if (methods) lines.push("", "Por forma de pagamento:", methods);

      return {
        text: lines.join("\n"),
        suggestions: ["fechar o caixa do dia", "faturamento de hoje", "despesas de hoje"],
      };
    },
  },

  {
    id: "fin.closeout",
    category: "FINANCEIRO",
    risk: "READ",
    triggers: [
      /\b(fechamento|fechei|fechou)\b.*\b(caixa|dia)\b/,
      /\bstatus do (caixa|fechamento)\b/,
    ],
    keywords: ["fechamento", "caixa", "dia"],
    description: "Status do fechamento do caixa do dia",
    examples: ["fechei o caixa hoje?", "status do fechamento"],
    async run(ctx, entities) {
      const period = financePeriod(entities, ctx, "day");
      if (!period) return { text: INVALID_DATE_MESSAGE, suggestions: [] };
      if (period.kind !== "day") {
        return {
          text: "O fechamento é por dia. Pergunte, por exemplo, “fechei o caixa ontem?”.",
          suggestions: [],
        };
      }
      const date = shopDateKey(period.from, ctx.timezone);
      const closeout = await ctx.actions.closeout(ctx.actor.barbershopId, calendarDate(date));
      const closed = Boolean(closeout.closedAt);
      const discrepancy = Number(closeout.discrepancy ?? 0);

      const lines = [
        closed
          ? `Caixa de ${period.label} já fechado.`
          : `Caixa de ${period.label} não foi fechado.`,
        `• Saldo inicial: ${formatBRL(Number(closeout.balanceOpen ?? 0))}`,
        `• Dinheiro: ${formatBRL(Number(closeout.cashReceived ?? 0))}`,
        `• Pix: ${formatBRL(Number(closeout.pixReceived ?? 0))}`,
        `• Cartão: ${formatBRL(Number(closeout.cardReceived ?? 0))}`,
        `• Despesas: ${formatBRL(Number(closeout.expenses ?? 0))}`,
        `• Comissões: ${formatBRL(Number(closeout.commissions ?? 0))}`,
        discrepancy !== 0 ? `• Diferença: ${formatBRL(discrepancy)}` : null,
      ].filter(Boolean) as string[];

      return {
        text: lines.join("\n"),
        suggestions:
          closed || date !== ownerBotToday(ctx.timezone, ctx.now)
            ? ["resumo de hoje"]
            : ["fechar o caixa do dia"],
      };
    },
  },

  {
    id: "fin.expenses",
    category: "FINANCEIRO",
    risk: "READ",
    triggers: [
      /\b(despesas|gastos|gastei|contas a pagar|contas do mes|despesa)\b/,
      /\bquanto gastei\b/,
      /\b(onde|para que)\b.*\b(gastei|dinheiro)\b/,
    ],
    keywords: ["despesas", "gastos", "contas"],
    description: "Despesas do período por categoria",
    examples: ["despesas do mês", "quanto gastei"],
    async run(ctx, entities) {
      const period = financePeriod(entities, ctx, "month");
      if (!period) return { text: INVALID_DATE_MESSAGE, suggestions: [] };
      const [expenses, summary] = await Promise.all([
        ctx.actions.listExpenses(ctx.actor.barbershopId, {
          // A listagem filtra por dia civil (YYYY-MM-DD) em `referenceDate`;
          // o período do bot é calculado no fuso do salão.
          from: shopDateKey(period.from, ctx.timezone),
          to: shopDateKey(period.to, ctx.timezone),
          limit: 8,
          // O dia civil do filtro é o do salão (fuso do bot).
          timeZone: ctx.timezone,
        }),
        ctx.actions.expenseSummary(ctx.actor.barbershopId, period.from, period.to),
      ]);

      const total = Number(summary?.totalAmount ?? 0);
      const paid = Number(summary?.totalPaid ?? 0);
      const pending = Number(summary?.totalPending ?? 0);

      const byCategory = (summary?.byCategory ?? []).slice(0, 5);
      const categoryLines = byCategory.map(
        (category) => `• ${category.categoryName ?? "sem categoria"}: ${formatBRL(category.total)}`
      );

      const lines = [
        `Despesas de ${period.label}: ${formatBRL(total)}`,
        `• Pago: ${formatBRL(paid)}`,
        `• A pagar: ${formatBRL(pending)}`,
        categoryLines.length ? "\nPor categoria:" : "",
        ...categoryLines,
      ];

      if (expenses.length) {
        lines.push(
          "",
          "Maiores despesas:",
          ...expenses
            .sort((a, b) => b.amount - a.amount)
            .slice(0, 5)
            .map((expense) => `• ${expense.title} — ${formatBRL(expense.amount)}`)
        );
      }

      return {
        text: lines.filter(Boolean).join("\n"),
        suggestions: ["lançar despesa", "lucro do mês", "caixa de hoje"],
      };
    },
  },

  {
    id: "fin.profit",
    category: "FINANCEIRO",
    risk: "READ",
    triggers: [
      /\b(lucro|quanto sobrou|margem|profit|resultado)\b/,
      /\b(ganhei|sobrou)\b.*\b(dinheiro|mes)\b/,
    ],
    keywords: ["lucro", "sobrou", "margem"],
    description: "Lucro e margem do período",
    examples: ["lucro do mês", "quanto sobrou"],
    async run(ctx, entities) {
      const period = financePeriod(entities, ctx, "month");
      if (!period) return { text: INVALID_DATE_MESSAGE, suggestions: [] };
      if (period.kind === "month" && period.monthKey) {
        const profit = await ctx.actions.computePeriodProfit(
          ctx.actor.barbershopId,
          period.monthKey
        );
        const summary = profit.summary;
        const lines = [
          `Lucro de ${period.label}:`,
          `• Faturamento: ${formatBRL(summary.totalRevenue)}`,
          `• Despesas: ${formatBRL(summary.totalExpenses)}`,
          `• Comissões: ${formatBRL(summary.totalCommission)}`,
          `• Impostos: ${formatBRL(summary.totalTax)}`,
          `• Lucro líquido: ${formatBRL(summary.netProfit)}`,
          `• Margem: ${formatPercent(summary.marginPercent)}`,
        ];
        return {
          text: lines.join("\n"),
          suggestions: ["faturamento do mês", "comparar com o mês passado"],
        };
      }

      const insights = await ctx.actions.insights(ctx.actor.barbershopId, "30d", period);
      return {
        text: [
          `Lucro (${period.label}):`,
          `• Faturamento: ${formatBRL(insights.kpis.revenue)}`,
          `• Despesas: ${formatBRL(insights.kpis.expenses)}`,
          `• Lucro: ${formatBRL(insights.kpis.netProfit)}`,
        ].join("\n"),
        suggestions: ["faturamento do mês", "comparar com o mês passado"],
      };
    },
  },

  {
    id: "fin.commissions",
    category: "FINANCEIRO",
    risk: "READ",
    triggers: [
      /\b(comissoes?|comissao)\b/,
      /\b(profissional|colaborador)\b.*\b(comissao|receber)\b/,
    ],
    keywords: ["comissao", "comissoes", "receber"],
    description: "Comissões a receber",
    examples: ["comissões do mês", "resumo de comissões"],
    async run(ctx, entities) {
      const period = financePeriod(entities, ctx, "month");
      if (!period) return { text: INVALID_DATE_MESSAGE, suggestions: [] };
      const from = shopDateKey(period.from, ctx.timezone);
      const to = shopDateKey(period.to, ctx.timezone);

      let professionalId: string | undefined;
      let professionalName: string | undefined;
      if (entities.staffName || entities.staffId) {
        const staff = await ctx.actions.listStaff(ctx.actor.barbershopId);
        const match = findByIdOrName(
          staff,
          entities.staffId,
          entities.staffName,
          (item) => item.name
        );
        if (!match || match.ambiguousItems.length > 1) {
          const choices = match?.ambiguousItems.length ? match.ambiguousItems : staff;
          return {
            text: `Qual ${ctx.labels.professional}?\n${numberedList(
              choices.map((item) => ({ label: item.name }))
            )}`,
            list: {
              kind: "STAFF",
              items: choices.map((item) => ({ id: item.id, label: item.name })),
              selection: { field: "staffName", idField: "staffId" },
            },
            flow: {
              kind: "COMMAND",
              step: "SELECT",
              commandId: "fin.commissions",
              pendingField: "staffName",
              prompt: `Qual ${ctx.labels.professional}? Responda com o número ou o nome da lista.`,
            },
            suggestions: [],
          };
        }
        professionalId = match.item.id;
        professionalName = match.item.name;
      }

      const summary = await ctx.actions.commissionSummary(ctx.actor.barbershopId, {
        from,
        to,
        professionalId,
        timeZone: ctx.timezone,
      });

      if (!summary.byProfessional.length) {
        return {
          text: `Não há comissões registradas em ${period.label}.`,
          suggestions: ["faturamento do mês", "equipe hoje"],
        };
      }

      const lines = summary.byProfessional
        .sort((a, b) => b.commissionTotal - a.commissionTotal)
        .map(
          (item, index) =>
            `${index + 1}. ${item.professionalName} — ${formatBRL(item.commissionTotal)} (${
              item.entryCount
            } ${item.entryCount === 1 ? "atendimento" : "atendimentos"})`
        );

      const total = professionalName
        ? `Comissão de ${professionalName} em ${period.label}`
        : `Comissões de ${period.label}`;

      return {
        text: `${total}:\n${lines.join("\n")}\n\nTotal: ${formatBRL(summary.commissionTotal)}`,
        suggestions: ["ranking do mês", "equipe hoje"],
      };
    },
  },

  {
    id: "fin.fiado",
    category: "FINANCEIRO",
    risk: "READ",
    triggers: [
      /\b(fiados?|fiado)\b/,
      /\bquem (deve|esta devendo|tem (algo )?a pagar)\b/,
      /\b(dividas?|devedores)\b/,
    ],
    keywords: ["fiado", "deve", "divida"],
    description: "Fiado em aberto e vencido",
    examples: ["quanto tenho de fiado", "quem está devendo"],
    async run(ctx) {
      const [fiados, summary] = await Promise.all([
        ctx.actions.listFiados(ctx.actor.barbershopId, { limit: 50 }),
        ctx.actions.fiadoSummary(ctx.actor.barbershopId),
      ]);
      const open = fiados.filter((item) => item.status === "PENDING" || item.status === "PARTIAL");

      if (!open.length) {
        return {
          text: "Nenhum fiado em aberto. 🎉",
          suggestions: ["faturamento do mês", "caixa de hoje"],
        };
      }

      const lines = open
        .sort((a, b) => b.remainingAmount - a.remainingAmount)
        .slice(0, 10)
        .map(
          (item, index) =>
            `${index + 1}. ${item.customerName} — ${formatBRL(item.remainingAmount)}${
              item.isOverdue ? " (vencido)" : ""
            }${item.whatsapp ? ` — ${maskPhone(item.whatsapp)}` : ""}`
        );

      const overdue = Number(summary?.overdueAmount ?? 0);
      return {
        text: [
          `Fiados em aberto: ${formatBRL(Number(summary?.totalPending ?? 0))}`,
          overdue > 0 ? `Vencidos: ${formatBRL(overdue)}` : null,
          "",
          lines.join("\n"),
        ]
          .filter(Boolean)
          .join("\n"),
        suggestions: ["receber fiado", "cobrar fiado", "clientes sumidos"],
      };
    },
  },

  {
    id: "fin.goals",
    category: "FINANCEIRO",
    risk: "READ",
    triggers: [/\b(meta|metas|objetivo|objetivos)\b/, /\b(quanto falta|progresso)\b/],
    keywords: ["meta", "metas", "progresso"],
    description: "Metas do salão e progresso",
    examples: ["como está minha meta", "progresso da meta do mês"],
    async run(ctx) {
      const goals = await ctx.actions.goals(ctx.actor.barbershopId);
      if (!goals.length) {
        return {
          text: "Nenhuma meta cadastrada por aqui. Quer cadastrar uma?",
          suggestions: ["ajuda", "faturamento do mês"],
        };
      }

      const staff = await ctx.actions.listStaff(ctx.actor.barbershopId);
      const today = ownerBotToday(ctx.timezone, ctx.now);
      const lines = goals.map((goal, index) => {
        const { label, format } = goalMetric(goal.metric);
        const name = staff.find((item) => item.id === goal.professionalId)?.name;
        // Datas de meta são dias civis (@db.Date): lidas em UTC.
        const start = new Date(goal.startDate).toISOString().slice(0, 10);
        const end = new Date(goal.endDate).toISOString().slice(0, 10);
        const head = `${index + 1}. ${label}${name ? ` — ${name}` : ""} (${shortDate(
          start
        )} a ${shortDate(end)}${end < today ? ", encerrada" : ""})`;
        const target = Number(goal.target);
        if (goal.current === undefined) {
          return `${head}: não consegui calcular o progresso (meta ${format(target)})`;
        }
        const missing = target - goal.current;
        return `${head}: ${format(goal.current)} de ${format(target)} (${goal.percentage}%)${
          missing > 0 ? ` — faltam ${format(missing)}` : " ✅"
        }`;
      });

      return {
        text: `Suas metas:\n${lines.join("\n")}`,
        suggestions: ["faturamento do mês", "lucro do mês"],
      };
    },
  },

  {
    id: "fin.compare",
    category: "FINANCEIRO",
    risk: "READ",
    triggers: [
      /\b(comparar|comparacao|comparação|vs|contra)\b/,
      /\b(faturamento|receita|caixa|lucro)\b.*\b(vs|comparado|comparacao|comparação)\b/,
      /\b(em relacao|comparado)\b.*\b(mes|mes anterior|semana)\b/,
      /\bcomo foi (esse mes|esse) (comparado|em relacao)\b/,
    ],
    keywords: ["comparar", "comparacao", "mes"],
    description: "Comparativo com o período anterior",
    examples: ["como foi esse mês comparado ao anterior", "faturamento vs mês passado"],
    async run(ctx, entities) {
      const short = await compareShortPeriods(ctx, entities.raw ?? "");
      if (short) return short;
      const trend = await ctx.actions.profitTrend(ctx.actor.barbershopId, 6);
      if (trend.length < 2) {
        return {
          text: "Ainda não tenho meses fechados suficientes para comparar.",
          suggestions: ["faturamento do mês", "lucro do mês"],
        };
      }

      const current = trend[trend.length - 1];
      const previous = trend[trend.length - 2];
      const diff = current.revenue - previous.revenue;
      const diffPercent = previous.revenue > 0 ? (diff / previous.revenue) * 100 : 0;

      const lines = [
        `Faturamento ${current.period}: ${formatBRL(current.revenue)}`,
        `Faturamento ${previous.period}: ${formatBRL(previous.revenue)}`,
        `Diferença: ${diff >= 0 ? "+" : ""}${formatBRL(diff)} (${formatPercent(diffPercent)})`,
        `Lucro ${current.period}: ${formatBRL(current.netProfit)} (margem ${formatPercent(
          current.marginPercent
        )})`,
        `Lucro ${previous.period}: ${formatBRL(previous.netProfit)} (margem ${formatPercent(
          previous.marginPercent
        )})`,
      ];

      return {
        text: lines.join("\n"),
        suggestions: ["lucro do mês", "melhor serviço"],
      };
    },
  },

  {
    id: "fin.best",
    category: "FINANCEIRO",
    risk: "READ",
    triggers: [
      /\b(melhor (dia|servico|serviço|horario|horário)|servico que mais rende|horario mais cheio|qual servico mais vende)\b/,
      /\b(o que|qual) (mais rende|mais vende|mais lucra)\b/,
      /\b(qual|que) (servico|serviço) (mais rende|mais vende|mais lucra)\b/,
    ],
    keywords: ["melhor", "servico", "dia", "horario"],
    description: "Melhor dia, serviço e horário",
    examples: ["qual serviço mais rende", "melhor dia da semana"],
    async run(ctx) {
      const insights = await ctx.actions.insights(ctx.actor.barbershopId, "90d");
      const topService = insights.topServices[0];
      const topStaff = insights.byStaff[0];
      const bestDay = [...insights.byWeekday].sort((a, b) => b.revenue - a.revenue)[0];
      const bestHour = [...insights.byHour].sort((a, b) => b.volume - a.volume)[0];

      const lines = [
        "Últimos 90 dias:",
        topService
          ? `• ${ctx.labels.service[0].toUpperCase()}${ctx.labels.service.slice(1)} que mais rende: ${
              topService.name
            } — ${formatBRL(topService.revenue)} em ${topService.count} ${
              topService.count === 1 ? ctx.labels.ticketUnit : `${ctx.labels.ticketUnit}s`
            }`
          : null,
        topStaff
          ? `• Melhor ${ctx.labels.professional}: ${topStaff.name} — ${formatBRL(topStaff.revenue)}`
          : null,
        bestDay ? `• Melhor dia: ${bestDay.label} — ${formatBRL(bestDay.revenue)}` : null,
        bestHour ? `• Horário mais cheio: ${bestHour.label} (${bestHour.volume})` : null,
      ].filter(Boolean) as string[];

      if (lines.length === 1) {
        return {
          text: "Ainda não tenho histórico suficiente para comparar dias e serviços.",
          suggestions: ["faturamento do mês", "clientes sumidos"],
        };
      }

      return {
        text: lines.join("\n"),
        suggestions: ["faturamento do mês", "ticket médio"],
      };
    },
  },

  {
    id: "fin.packages",
    category: "FINANCEIRO",
    risk: "READ",
    triggers: [
      /\b(pacotes (vendidos|ativos)|venda de pacotes|pacotes do mes)\b/,
      /\bquantos pacotes\b/,
    ],
    keywords: ["pacotes", "vendidos"],
    description: "Pacotes vendidos",
    examples: ["pacotes vendidos no mês"],
    async run(ctx) {
      const packages = await ctx.actions.listClientPackages(ctx.actor.barbershopId);
      if (!packages.length) {
        return {
          text: "Nenhum pacote vendido por aqui ainda.",
          suggestions: ["faturamento do mês", "vender pacote"],
        };
      }
      const total = packages.reduce((sum, pkg) => sum + Number(pkg.totalSessions ?? 0), 0);
      const remaining = packages.reduce((sum, pkg) => sum + Number(pkg.remainingSessions ?? 0), 0);
      const active = packages.filter((pkg) => pkg.status === "ACTIVE");

      return {
        text: [
          `Pacotes: ${packages.length} (${active.length} ativos)`,
          `• Sessões contratadas: ${total}`,
          `• Sessões restantes: ${remaining}`,
        ].join("\n"),
        suggestions: ["faturamento do mês", "clientes sumidos"],
      };
    },
  },

  {
    id: "fin.vouchers",
    category: "FINANCEIRO",
    risk: "READ",
    triggers: [/\b(vouchers?|cupons?|cupom)\b/],
    keywords: ["voucher", "cupom"],
    description: "Vouchers e cupons",
    examples: ["quais vouchers tenho"],
    async run(ctx) {
      const vouchers = await ctx.actions.listVouchers(ctx.actor.barbershopId);
      if (!vouchers.length) {
        return {
          text: "Nenhum voucher cadastrado.",
          suggestions: ["faturamento do mês"],
        };
      }
      const active = vouchers.filter((voucher) => voucher.active);
      const lines = vouchers
        .slice(0, 10)
        .map(
          (voucher, index) =>
            `${index + 1}. ${voucher.code} — ${voucher.active ? "ativo" : "inativo"}${
              voucher.discountValue ? ` (${formatBRL(voucher.discountValue)})` : ""
            }`
        );
      return {
        text: `Vouchers (${active.length} ativos de ${vouchers.length}):\n${lines.join("\n")}`,
        suggestions: ["faturamento do mês"],
      };
    },
  },

  // ─── Escritas ──────────────────────────────────────────────────────────────

  {
    id: "fin.expense.create",
    category: "FINANCEIRO",
    risk: "WRITE",
    triggers: [
      /\b(lancar|lance|registrar|anotar)\b.*\b(despesa|gasto|conta)\b/,
      /\b(gastei|paguei)\b.*\b\d+\b/,
      /(?<!quanto )(?<!quanto eu )\b(gastei|paguei)\b.*\b(na|no|com|ao|a)\b/,
      /\bgasto de\b/,
      /\bdespesa de\b/,
    ],
    keywords: ["gastei", "despesa", "lancar", "paguei"],
    description: "Lançar uma despesa",
    examples: ["gastei 80 de produto", "lançar despesa de 120 com a distribuidora"],
    async run(ctx, entities) {
      const amount = entities.amount;
      if (!amount) {
        return {
          text: "Quanto foi a despesa? (ex.: 80 ou R$ 1.200,50)",
          flow: {
            kind: "COMMAND",
            step: "FIELD",
            commandId: "fin.expense.create",
            pendingField: "amount",
            prompt: "Quanto foi a despesa? (ex.: 80 ou R$ 1.200,50)",
          },
          suggestions: [],
        };
      }

      const title = expenseTitle(entities);
      const summary = `Lançar despesa de ${formatBRL(amount)} — ${title}`;
      if (!ctx.confirmed) {
        return {
          text: `${summary}\n\nConfirma? Responda 1-Sim ou 2-Não.`,
          confirmation: { summary },
        };
      }

      const expense = await ctx.actions.createExpense(
        {
          title,
          amount,
          referenceDate: ctx.now,
          paidAt: ctx.now,
          type: "VARIABLE",
        },
        ctx.actor
      );

      return {
        text: `Despesa lançada: ${expense.title} — ${formatBRL(expense.amount)}.`,
        affectedIds: [expense.id],
        suggestions: ["despesas do mês", "lucro do mês", "caixa de hoje"],
      };
    },
  },

  {
    id: "fin.cash.movement",
    category: "FINANCEIRO",
    risk: "SENSITIVE",
    triggers: [
      /\b(lancar|lance|registrar)\b.*\b(entrada|saida|saída)\b.*\b(caixa|no caixa)\b/,
      /\b(entrada|saida) de (dinheiro|caixa)\b/,
    ],
    keywords: ["entrada", "saida", "caixa"],
    description: "Lançar entrada ou saída no caixa",
    examples: ["lançar entrada de 200 no caixa"],
    async run(ctx, entities) {
      const amount = entities.amount;
      if (!amount) {
        return {
          text: "Qual valor? (ex.: 200 ou R$ 1.200,50)",
          flow: {
            kind: "COMMAND",
            step: "FIELD",
            commandId: "fin.cash.movement",
            pendingField: "amount",
            prompt: "Qual valor? (ex.: 200 ou R$ 1.200,50)",
          },
          suggestions: [],
        };
      }

      const isExpense = /saida|saída|gasto|pagamento/.test(entities.raw);
      const type = isExpense ? "EXPENSE" : "OTHER";
      const description = isExpense
        ? "Saída de caixa (lançamento manual)"
        : "Entrada de caixa (lançamento manual)";
      const summary = `${isExpense ? "Registrar saída" : "Registrar entrada"} de ${formatBRL(amount)} no caixa`;

      if (!ctx.confirmed) {
        return {
          text: `${summary}\n\nConfirma? Responda 1-Sim ou 2-Não.`,
          confirmation: { summary },
        };
      }

      await ctx.actions.registerCashMovement(ctx.actor.barbershopId, ctx.actor.userId, {
        type,
        amount,
        paymentMethod: "cash",
        description,
        occurredAt: ctx.now,
        idempotencyKey: ctx.operationId,
      });

      return {
        text: `${summary} — registrado.`,
        suggestions: ["caixa de hoje", "despesas do mês"],
      };
    },
  },

  {
    id: "fin.fiado.payment",
    category: "FINANCEIRO",
    risk: "WRITE",
    triggers: [
      /\b(recebi|receber|pagou|pagamento)\b.*\b(fiado|divida|dívida)\b/,
      /\b(registrar|baixar)\b.*\bpagamento\b/,
    ],
    keywords: ["receber", "fiado", "pagamento"],
    description: "Registrar pagamento de fiado",
    examples: ["a Maria pagou 50 do fiado"],
    async run(ctx, entities) {
      const resolved = await resolveOpenFiado(ctx, entities);
      if (!resolved.selected) {
        if (!resolved.choices.length) {
          return {
            text: "Não encontrei fiado em aberto para esse cliente.",
            suggestions: ["fiados em aberto", "caixa de hoje"],
          };
        }
        return fiadoSelectionOutcome(ctx, resolved.choices, "fin.fiado.payment");
      }
      const fiado = resolved.selected;

      const amount = entities.amount ?? fiado.remainingAmount;
      const paymentMethod =
        (entities.paymentMethod as string | undefined) ??
        extractOwnerBotPaymentMethod(entities.raw);
      if (!paymentMethod) {
        const prompt = `Como ${fiado.customerName} pagou? Responda: Pix, Dinheiro, Crédito ou Débito.`;
        return {
          text: prompt,
          flow: {
            kind: "COMMAND",
            step: "FIELD",
            commandId: "fin.fiado.payment",
            pendingField: "paymentMethod",
            prompt,
            // Mantém o fiado e o valor já escolhidos.
            entities: { fiadoId: fiado.id, amount },
          },
          suggestions: [],
        };
      }
      const summary = `Registrar pagamento de ${formatBRL(amount)} (${methodLabel(
        paymentMethod.toUpperCase()
      )}) do fiado de ${fiado.customerName}`;
      if (!ctx.confirmed) {
        return {
          text: `${summary}\n\nConfirma? Responda 1-Sim ou 2-Não.`,
          confirmation: { summary },
        };
      }

      await ctx.actions.addFiadoPayment(
        {
          fiadoId: fiado.id,
          amount,
          paymentMethod,
          idempotencyKey: ctx.operationId,
        },
        ctx.actor
      );

      return {
        text: `Pagamento de ${formatBRL(amount)} registrado. ${fiado.customerName} ainda deve ${formatBRL(
          Math.max(0, fiado.remainingAmount - amount)
        )}.`,
        affectedIds: [fiado.id],
        suggestions: ["fiados em aberto", "caixa de hoje"],
      };
    },
  },

  {
    id: "fin.fiado.charge",
    category: "FINANCEIRO",
    risk: "WRITE",
    triggers: [
      /\b(cobrar|cobranca|cobrança)\b.*\b(fiado|cliente|dividas?)\b/,
      /\bmandar (a )?cobranca\b/,
    ],
    keywords: ["cobrar", "fiado", "cobranca"],
    description: "Cobrar fiado do cliente",
    examples: ["cobrar o fiado da Maria"],
    async run(ctx, entities) {
      const resolved = await resolveOpenFiado(ctx, entities);
      if (!resolved.selected) {
        if (!resolved.choices.length) {
          return {
            text: "Não encontrei fiado em aberto para esse cliente.",
            suggestions: ["fiados em aberto"],
          };
        }
        return fiadoSelectionOutcome(ctx, resolved.choices, "fin.fiado.charge");
      }
      const fiado = resolved.selected;

      const summary = `Enviar cobrança de ${formatBRL(fiado.remainingAmount)} para ${
        fiado.customerName
      } (${maskPhone(fiado.whatsapp)})`;
      if (!ctx.confirmed) {
        return {
          text: `${summary}\n\nConfirma? Responda 1-Sim ou 2-Não.`,
          confirmation: { summary },
        };
      }

      const charge = await ctx.actions.chargeFiado(fiado.id, {}, ctx.actor, ctx.operationId);
      if (charge.skipped) {
        return {
          text: `A cobrança de ${fiado.customerName} já estava registrada; nenhuma nova mensagem foi agendada.`,
          affectedIds: [fiado.id],
          suggestions: ["fiados em aberto"],
        };
      }

      return {
        text: `Cobrança agendada para envio para ${fiado.customerName} pelo WhatsApp do salão.`,
        affectedIds: [fiado.id],
        suggestions: ["fiados em aberto", "caixa de hoje"],
      };
    },
  },

  {
    id: "fin.cash.close",
    category: "FINANCEIRO",
    risk: "SENSITIVE",
    triggers: [/\b(fechar (o )?caixa|fechamento (do )?caixa|encerrar (o )?caixa)\b/],
    keywords: ["fechar", "caixa", "fechamento"],
    description: "Fechar o caixa do dia",
    examples: ["fechar o caixa de hoje"],
    async run(ctx, entities) {
      const today = ownerBotToday(ctx.timezone, ctx.now);
      const period = financePeriod(entities, ctx, "day");
      if (!period || period.kind !== "day" || shopDateKey(period.from, ctx.timezone) !== today) {
        return {
          text: "Por aqui eu só fecho o caixa de hoje. Para conferir outro dia, pergunte “fechei o caixa ontem?”.",
          suggestions: ["caixa de ontem"],
        };
      }

      const openingBalance = entities.openingBalance as number | undefined;
      const countedCash = entities.countedCash as number | undefined;
      // Sem o que há de fato na gaveta não existe conferência: pergunta antes.
      if (openingBalance === undefined) {
        return askCashValue(
          "openingBalance",
          "Com quanto em dinheiro o caixa começou hoje (troco)? Se começou vazio, responda 0."
        );
      }
      if (countedCash === undefined) {
        return askCashValue(
          "countedCash",
          "Conte o dinheiro da gaveta agora, com o troco. Quanto tem?"
        );
      }

      const date = calendarDate(today);
      const [figures, current] = await Promise.all([
        ctx.actions.dayFigures(ctx.actor.barbershopId, today),
        ctx.actions.closeout(ctx.actor.barbershopId, date),
      ]);
      const expected = openingBalance + figures.cashReceived;

      if (!ctx.confirmed) {
        const summary = [
          "Fechar o caixa de hoje",
          `• Saldo inicial: ${formatBRL(openingBalance)}`,
          `• Movimento em dinheiro: ${formatBRL(figures.cashReceived)}`,
          `• Deveria ter na gaveta: ${formatBRL(expected)}`,
          `• Você contou: ${formatBRL(countedCash)}`,
          `• ${differenceLabel(countedCash - expected)}`,
          `• Pix: ${formatBRL(figures.pixReceived)}`,
          `• Cartão: ${formatBRL(figures.cardReceived)}`,
          ...(current.closedAt
            ? ["⚠️ O caixa de hoje já foi fechado. Confirmar substitui o fechamento anterior."]
            : []),
        ].join("\n");
        return {
          text: `${summary}\n\nPara confirmar, digite CONFIRMAR.`,
          confirmation: { summary, strong: true },
        };
      }

      const result = await ctx.actions.closeCashDay(
        ctx.actor.barbershopId,
        date,
        ctx.actor.userId,
        {
          cashReceived: countedCash,
          pixReceived: figures.pixReceived,
          cardReceived: figures.cardReceived,
          balanceOpen: openingBalance,
        }
      );

      const discrepancy = Number((result as { cashDiscrepancy?: number }).cashDiscrepancy ?? 0);
      return {
        text: [
          "Caixa de hoje fechado.",
          `• Contado: ${formatBRL(countedCash)}`,
          `• ${differenceLabel(discrepancy)}`,
          "• Sem desfazer: fechamento de caixa é definitivo.",
        ].join("\n"),
        suggestions: ["resumo de hoje", "faturamento de hoje"],
      };
    },
  },
];

function askCashValue(
  field: "openingBalance" | "countedCash",
  prompt: string
): OwnerBotCommandOutcome {
  return {
    text: prompt,
    flow: {
      kind: "COMMAND",
      step: "FIELD",
      commandId: "fin.cash.close",
      pendingField: field,
      prompt,
    },
    suggestions: [],
  };
}

function differenceLabel(value: number): string {
  const cents = Math.round(value * 100);
  if (cents === 0) return "Diferença: nenhuma ✅";
  return `${cents < 0 ? "Falta" : "Sobra"}: ${formatBRL(Math.abs(cents) / 100)}`;
}

/** Revenue by period — same source as the app screens. */
async function revenueForPeriod(
  ctx: Parameters<OwnerBotCommand["run"]>[0],
  period: OwnerBotPeriod,
  entities: OwnerBotEntities
): Promise<string> {
  if (period.kind === "month" && period.monthKey) {
    const profit = await ctx.actions.computePeriodProfit(ctx.actor.barbershopId, period.monthKey);
    const summary = profit.summary;
    const ticket = summary.totalAppointments ? summary.totalRevenue / summary.totalAppointments : 0;
    return [
      `Faturamento de ${period.label}: ${formatBRL(summary.totalRevenue)}`,
      `• ${ctx.labels.servicePlural[0].toUpperCase()}${ctx.labels.servicePlural.slice(1)}: ${formatBRL(
        summary.serviceRevenue
      )}`,
      `• Produtos: ${formatBRL(summary.productRevenue)}`,
      `• Atendimentos concluídos: ${summary.totalAppointments}`,
      `• Ticket médio: ${formatBRL(ticket)}`,
    ].join("\n");
  }

  if (period.kind === "day") {
    const date = shopDateKey(period.from, ctx.timezone);
    const [figures, appointments] = await Promise.all([
      ctx.actions.dayFigures(ctx.actor.barbershopId, date),
      ctx.actions.listAppointments(ctx.actor.barbershopId, date),
    ]);
    const completed = appointments.filter((item) => item.status === "COMPLETED");
    const ticket = completed.length
      ? completed.reduce((sum, item) => sum + Number(item.servicePrice ?? 0), 0) / completed.length
      : 0;

    return [
      `Faturamento de ${period.label}:`,
      `• Dinheiro: ${formatBRL(figures.cashReceived)}`,
      `• Pix: ${formatBRL(figures.pixReceived)}`,
      `• Cartão: ${formatBRL(figures.cardReceived)}`,
      `• Produtos: ${formatBRL(figures.productSales)}`,
      `• Atendimentos concluídos: ${completed.length}`,
      completed.length ? `• Ticket médio: ${formatBRL(ticket)}` : null,
    ]
      .filter(Boolean)
      .join("\n");
  }

  const preset = period.kind === "week" ? "7d" : "90d";
  const insights = await ctx.actions.insights(ctx.actor.barbershopId, preset, period);
  return [
    `Faturamento (${period.label}): ${formatBRL(insights.kpis.revenue)}`,
    `• Atendimentos concluídos: ${insights.kpis.completedServices}`,
    `• Ticket médio: ${formatBRL(insights.kpis.avgTicket)}`,
    `• Clientes diferentes: ${insights.kpis.uniqueCustomers}`,
  ].join("\n");
}

function goalMetric(metric: string): { label: string; format: (value: number) => string } {
  switch (metric) {
    case "REVENUE":
      return { label: "Faturamento", format: formatBRL };
    case "PRODUCTS_SOLD":
      return { label: "Venda de produtos", format: formatBRL };
    case "APPOINTMENTS":
      return { label: "Atendimentos", format: String };
    default:
      return { label: metric, format: String };
  }
}

/** Título da despesa a partir do que o dono escreveu. */
function expenseTitle(entities: OwnerBotEntities): string {
  const raw = entities.raw
    .replace(/r\$?\s*\d+(?:[.,]\d+)?/gi, "")
    .replace(
      /\b(gastei|paguei|lancar|lance|registrar|anotar|despesa|de|do|da|em|com|para)\b/gi,
      " "
    )
    .replace(/\s+/g, " ")
    .trim();
  return raw.length >= 3 ? raw.slice(0, 80) : "Despesa";
}

function methodLabel(method: string): string {
  switch (method) {
    case "CASH":
      return "Dinheiro";
    case "PIX":
      return "Pix";
    case "CREDIT_CARD":
      return "Cartão de crédito";
    case "DEBIT_CARD":
      return "Cartão de débito";
    case "FIADO":
      return "Fiado";
    default:
      return method;
  }
}

/**
 * Resolve um fiado em aberto sem depender da paginação da lista.
 *
 * Quando há `fiadoId`, busca o registro exato pelo use case (que valida o
 * tenant). Sem id, a lista carrega candidatos em aberto; um nome com empate
 * vira lista numerada e nunca escolhe o primeiro registro silenciosamente.
 */
async function resolveOpenFiado(
  ctx: OwnerBotCommandContext,
  entities: OwnerBotEntities
): Promise<{ selected?: IFiadoResponseDTO; choices: IFiadoResponseDTO[] }> {
  if (entities.fiadoId) {
    const selected = await ctx.actions.getFiado(entities.fiadoId, ctx.actor);
    if (selected.status !== "PENDING" && selected.status !== "PARTIAL") {
      return { choices: [] };
    }
    return { selected, choices: [] };
  }

  const fiados = await ctx.actions.listFiados(ctx.actor.barbershopId, {
    search: entities.clientName,
    status: ["PENDING", "PARTIAL"],
    limit: 50,
  });
  const match = findByIdOrName(fiados, undefined, entities.clientName, (item) => item.customerName);
  if (match && match.ambiguousItems.length === 1) {
    return { selected: match.item, choices: [] };
  }
  const choices = match?.ambiguousItems.length ? match.ambiguousItems : fiados;
  return { choices: choices.slice(0, 10) };
}

function fiadoSelectionOutcome<
  T extends {
    id: string;
    customerName: string;
    remainingAmount?: number;
    description?: string | null;
    dueDate?: Date | null;
  },
>(ctx: OwnerBotCommandContext, fiados: T[], commandId: string): OwnerBotCommandOutcome {
  const labelFor = (item: T) => {
    const amount =
      item.remainingAmount === undefined ? "" : ` — ${formatBRL(item.remainingAmount)}`;
    const description = item.description?.trim()
      ? ` (${item.description.trim().slice(0, 40)})`
      : "";
    return `${item.customerName}${amount}${description}`;
  };
  return {
    text: `Qual ${ctx.labels.client}?\n${numberedList(
      fiados.map((item) => ({ label: labelFor(item) }))
    )}`,
    list: {
      kind: "FIADOS",
      items: fiados.map((item) => ({ id: item.id, label: labelFor(item) })),
      selection: { field: "clientName", idField: "fiadoId" },
    },
    flow: {
      kind: "COMMAND",
      step: "SELECT",
      commandId,
      pendingField: "clientName",
      prompt: `Qual ${ctx.labels.client}? Responda com o número ou o nome da lista.`,
    },
    suggestions: [],
  };
}

export { suggestionsLine, formatBRLShort };
