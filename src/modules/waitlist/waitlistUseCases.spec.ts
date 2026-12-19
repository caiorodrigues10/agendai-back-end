/// <reference types="vitest/globals" />

const mocks = vi.hoisted(() => ({
  getEntry: vi.fn(),
  createOffer: vi.fn(),
  findStaff: vi.fn(),
}));

vi.mock("./waitlistRepository", () => ({
  WaitlistRepository: class {
    getEntry = mocks.getEntry;
    createOffer = mocks.createOffer;
  },
  prismaWaitlistLegado: {},
}));

vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    user: {
      findFirst: mocks.findStaff,
    },
  },
}));

import { WaitlistUseCases } from "./waitlistUseCases";

function entry(overrides: Record<string, unknown> = {}) {
  return {
    id: "entry-1",
    barbershopId: "shop-1",
    status: "WAITING",
    ...overrides,
  };
}

describe("WaitlistUseCases.offerSlot", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getEntry.mockResolvedValue(entry());
    mocks.findStaff.mockResolvedValue({ id: "staff-1" });
    mocks.createOffer.mockResolvedValue({ id: "offer-1" });
  });

  it("recusa profissional de outro estabelecimento", async () => {
    mocks.findStaff.mockResolvedValue(null);
    const useCases = new WaitlistUseCases();

    await expect(
      useCases.offerSlot("shop-1", "entry-1", {
        offeredDate: new Date("2026-10-28T00:00:00.000Z"),
        offeredTime: "10:00",
        staffId: "staff-other",
      })
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(mocks.createOffer).not.toHaveBeenCalled();
  });

  it("recusa a entrada antes de tocar no profissional", async () => {
    mocks.getEntry.mockResolvedValue(entry({ barbershopId: "shop-2" }));
    const useCases = new WaitlistUseCases();

    await expect(
      useCases.offerSlot("shop-1", "entry-1", {
        offeredDate: new Date("2026-10-28T00:00:00.000Z"),
        offeredTime: "10:00",
        staffId: "staff-1",
      })
    ).rejects.toMatchObject({ statusCode: 403 });

    expect(mocks.findStaff).not.toHaveBeenCalled();
    expect(mocks.createOffer).not.toHaveBeenCalled();
  });

  it("cria a oferta quando o profissional pertence ao mesmo salão", async () => {
    const useCases = new WaitlistUseCases();

    await useCases.offerSlot("shop-1", "entry-1", {
      offeredDate: new Date("2026-10-28T00:00:00.000Z"),
      offeredTime: "10:00",
      staffId: "staff-1",
    });

    expect(mocks.findStaff).toHaveBeenCalledWith({
      where: {
        id: "staff-1",
        barbershopId: "shop-1",
        active: true,
        role: { in: ["OWNER", "EMPLOYEE"] },
      },
      select: { id: true },
    });
    expect(mocks.createOffer).toHaveBeenCalledWith({
      entryId: "entry-1",
      barbershopId: "shop-1",
      offeredDate: new Date("2026-10-28T00:00:00.000Z"),
      offeredTime: "10:00",
      staffId: "staff-1",
    });
  });
});
