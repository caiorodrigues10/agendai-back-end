import { describe, expect, it } from "vitest";
import {
  cancelHandoffReply,
  invoiceReply,
  loyaltyReply,
  matchAiProducts,
  pixReply,
  productsReply,
  promotionsReply,
  queueReply,
  rescheduleHandoffReply,
} from "./whatsappAiInfoReplies";
import type { AiLoyaltyInfo, AiProductInfo, AiPromotionInfo } from "./whatsappAiInfo";

const TZ = "America/Sao_Paulo";

const upcoming = [{ date: "2026-12-20", time: "10:00", serviceName: "Corte de cabelo" }];

describe("cancelar / remarcar → atendente", () => {
  it("cancelamento avisa do atendente e lista o próximo horário", () => {
    const text = cancelHandoffReply("Studio Marina", upcoming);
    expect(text).toContain("atendente do Studio Marina");
    expect(text).toContain("20/12 às 10h — Corte de cabelo");
    expect(text).not.toContain("qual deles");
  });

  it("cancelamento pergunta qual horário quando há mais de um", () => {
    const text = cancelHandoffReply("Studio Marina", [
      ...upcoming,
      { date: "2026-12-22", time: "15:30", serviceName: null },
    ]);
    expect(text).toContain("22/12 às 15h30");
    expect(text).toContain("qual deles");
  });

  it("cancelamento sem agendamento pede serviço e horário", () => {
    expect(cancelHandoffReply("Studio Marina", [])).toContain("serviço e o dia/horário");
  });

  it("remarcação encaminha ao atendente", () => {
    const text = rescheduleHandoffReply("Studio Marina", upcoming);
    expect(text).toContain("atendente do Studio Marina");
    expect(text).toContain("remarca");
  });
});

describe("nota fiscal", () => {
  it("envia o link do PDF oficial", () => {
    const text = invoiceReply(
      [
        {
          number: "123",
          pdfUrl: "https://notas.exemplo/123.pdf",
          issuedAt: new Date("2026-12-10T15:00:00Z"),
          value: 80,
        },
      ],
      TZ
    );
    expect(text).toContain("sua nota fiscal");
    expect(text).toContain("NF 123");
    expect(text).toContain("10/12");
    expect(text).toContain("https://notas.exemplo/123.pdf");
  });

  it("sem nota, oferece atendente", () => {
    const text = invoiceReply([], TZ);
    expect(text).toContain("Não encontrei nota fiscal");
    expect(text).toContain("atendente");
  });
});

describe("Pix", () => {
  it("mostra sinal pendente com a chave", () => {
    const text = pixReply(
      {
        pixKey: "pix@studio.com",
        instructions: "Envie o comprovante.",
        pendingDeposits: [
          {
            amount: 30,
            expiresAt: new Date("2026-12-18T15:00:00Z"),
            appointmentDate: "2026-12-20",
            appointmentTime: "10:00",
            serviceName: "Corte de cabelo",
          },
        ],
      },
      TZ
    );
    expect(text).toContain("um sinal pendente");
    expect(text).toContain("20/12 às 10h");
    expect(text).toContain("Pague até 18/12 às 12h");
    expect(text).toContain("pix@studio.com");
    expect(text).toContain("Envie o comprovante.");
  });

  it("sem pendência mas com chave, só informa a chave", () => {
    const text = pixReply(
      { pixKey: "pix@studio.com", instructions: null, pendingDeposits: [] },
      TZ
    );
    expect(text).toContain("pix@studio.com");
    expect(text).not.toContain("pendente");
  });

  it("sem chave cadastrada, não inventa e chama atendente", () => {
    const text = pixReply({ pixKey: null, instructions: null, pendingDeposits: [] }, TZ);
    expect(text).toContain("Não tenho uma chave Pix");
    expect(text).toContain("atendente");
  });
});

describe("promoções", () => {
  const promo: AiPromotionInfo = {
    name: "Terça do corte",
    description: null,
    code: "TERCA10",
    type: "PERCENT",
    value: 10,
    allServices: false,
    serviceNames: ["Corte de cabelo"],
    weekdays: [2],
    startMinutes: null,
    endMinutes: null,
    firstAppointmentOnly: false,
    minPurchase: null,
    endAt: new Date("2026-12-31T20:00:00Z"),
  };

  it("lista promoções e combos com condições", () => {
    const text = promotionsReply(
      { promotions: [promo], combos: [{ name: "Corte + Barba", price: 85 }] },
      TZ
    );
    expect(text).toContain("Terça do corte — 10% de desconto");
    expect(text).toContain("em Corte de cabelo");
    expect(text).toContain("às ter");
    expect(text).toContain("até 31/12");
    expect(text).toContain("Cupom: TERCA10");
    expect(text).toContain("Corte + Barba");
  });

  it("desconto fixo em reais", () => {
    const text = promotionsReply(
      { promotions: [{ ...promo, type: "FIXED", value: 15, code: null }], combos: [] },
      TZ
    );
    expect(text).toContain("de desconto");
    expect(text).not.toContain("Cupom:");
  });

  it("sem promoção ativa, diz que não há", () => {
    expect(promotionsReply({ promotions: [], combos: [] }, TZ)).toContain(
      "não temos promoções ativas"
    );
  });
});

describe("fila", () => {
  it("mostra a posição, quem está na frente e a previsão", () => {
    const text = queueReply(
      {
        enabled: true,
        waitingCount: 4,
        mine: {
          status: "WAITING",
          position: 3,
          estimatedStartAt: new Date("2026-12-17T18:30:00Z"),
          serviceName: "Barba",
        },
      },
      TZ
    );
    expect(text).toContain("3º da fila");
    expect(text).toContain("2 pessoas na sua frente");
    expect(text).toContain("17/12 às 15h30");
  });

  it("primeiro da fila", () => {
    const text = queueReply(
      {
        enabled: true,
        waitingCount: 1,
        mine: { status: "WAITING", position: 1, estimatedStartAt: null, serviceName: null },
      },
      TZ
    );
    expect(text).toContain("próximo(a)");
  });

  it("na cadeira", () => {
    const text = queueReply(
      {
        enabled: true,
        waitingCount: 0,
        mine: { status: "IN_CHAIR", position: null, estimatedStartAt: null, serviceName: null },
      },
      TZ
    );
    expect(text).toContain("sendo atendido");
  });

  it("fora da fila informa quantos aguardam", () => {
    expect(queueReply({ enabled: true, waitingCount: 2, mine: null }, TZ)).toContain(
      "2 pessoas aguardando"
    );
  });

  it("salão sem fila", () => {
    expect(queueReply({ enabled: false, waitingCount: 0, mine: null }, TZ)).toContain(
      "só com horário marcado"
    );
  });
});

describe("fidelidade", () => {
  const base: AiLoyaltyInfo = {
    programActive: true,
    clientFound: true,
    visitsRequired: 10,
    rewardDescription: "um corte grátis",
    totalVisits: 7,
    rewardsAvailable: 0,
    visitsToNextReward: 3,
    cashbackEnabled: false,
    cashbackBalance: 0,
  };

  it("mostra progresso até a recompensa", () => {
    const text = loyaltyReply(base);
    expect(text).toContain("Visitas: 7");
    expect(text).toContain("Faltam 3 visitas");
    expect(text).toContain("um corte grátis");
  });

  it("recompensa disponível manda resgatar com atendente", () => {
    const text = loyaltyReply({ ...base, rewardsAvailable: 1 });
    expect(text).toContain("1 recompensa disponível");
    expect(text).toContain("atendente");
  });

  it("inclui cashback quando habilitado", () => {
    expect(loyaltyReply({ ...base, cashbackEnabled: true, cashbackBalance: 12.5 })).toContain(
      "Cashback"
    );
  });

  it("programa inativo / cliente fora do CRM", () => {
    expect(loyaltyReply({ ...base, programActive: false })).toContain("não temos programa");
    expect(loyaltyReply({ ...base, clientFound: false })).toContain("primeiro atendimento");
  });
});

describe("produtos", () => {
  const products: AiProductInfo[] = [
    { name: "Pomada Modeladora", description: null, price: 45, available: 5, unitLabel: "unidade" },
    {
      name: "Shampoo Anticaspa",
      description: null,
      price: 38.9,
      available: 0,
      unitLabel: "unidade",
    },
    { name: "Óleo de Barba", description: null, price: 29, available: null, unitLabel: "unidade" },
  ];

  it("acha produto pelo nome parcial", () => {
    expect(matchAiProducts("vocês têm pomada?", products).map((p) => p.name)).toEqual([
      "Pomada Modeladora",
    ]);
    expect(matchAiProducts("quanto custa o oleo de barba", products).map((p) => p.name)).toEqual([
      "Óleo de Barba",
    ]);
  });

  it("responde o produto pedido com preço e estoque", () => {
    const text = productsReply(products, "tem pomada?");
    expect(text).toContain("Pomada Modeladora");
    expect(text).toContain("R$");
    expect(text).toContain("5 unidade disponível");
  });

  it("produto sem estoque é informado", () => {
    expect(productsReply(products, "tem shampoo?")).toContain("sem estoque no momento");
  });

  it("pergunta genérica lista só o que tem estoque", () => {
    const text = productsReply(products, "quais produtos vocês têm?");
    expect(text).toContain("Pomada Modeladora");
    expect(text).toContain("Óleo de Barba");
    expect(text).not.toContain("Shampoo Anticaspa");
  });

  it("sem produtos cadastrados", () => {
    expect(productsReply([], "produtos")).toContain("não temos produtos");
  });
});
