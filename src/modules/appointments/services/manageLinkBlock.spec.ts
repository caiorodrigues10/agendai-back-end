/// <reference types="vitest/globals" />
const token = vi.hoisted(() => vi.fn(() => "abc"));

vi.mock("./publicAppointmentToken", () => ({ createPublicAppointmentToken: token }));

import { buildManageLinkBlock, withStaffName } from "./manageLinkBlock";

const appointment = { id: "a1", barbershopId: "shop-1", date: "2099-01-10T00:00:00.000Z" };

describe("link de remarcar ou cancelar", () => {
  it("só entra para agendamento feito pelo site", () => {
    expect(buildManageLinkBlock({ ...appointment, source: "APP" })).toBe("");
    expect(buildManageLinkBlock({ ...appointment, source: "WHATSAPP_OWNER_BOT" })).toBe("");
    expect(buildManageLinkBlock({ ...appointment, source: "PUBLIC" })).toContain(
      "/agendamento/gerenciar?token=abc"
    );
  });

  it("vale além de 14 dias quando o horário é distante", () => {
    token.mockClear();
    buildManageLinkBlock({ ...appointment, source: "PUBLIC", publicAccessVersion: 3 });
    const [, , version, , expiresIn] = token.mock.calls[0] as unknown[];
    expect(version).toBe(3);
    expect(expiresIn as number).toBeGreaterThan(14 * 86_400);
  });

  it("acrescenta o primeiro nome do profissional", () => {
    expect(withStaffName("Corte + barba", "João Silva")).toBe("Corte + barba com João");
    expect(withStaffName("Corte", null)).toBe("Corte");
  });
});
