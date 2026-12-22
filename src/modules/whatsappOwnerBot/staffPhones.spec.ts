import { describe, expect, it } from "vitest";
import { isStaffOnlyPhone, shopAllowsPhone } from "./authorizedPhones";
import { teamPhones } from "./teamReminder";

const shop = {
  whatsapp: "11999990000",
  extraWhatsappNumbers: [{ normalizedPhone: "5511988880000", disconnectedAt: null }],
  users: [{ phone: "5511977770000" }],
};

describe("telefone de funcionário", () => {
  it("é autorizado, mas só como equipe", () => {
    expect(shopAllowsPhone(shop, "5511977770000")).toBe(true);
    expect(isStaffOnlyPhone(shop, "5511977770000")).toBe(true);
    expect(isStaffOnlyPhone(shop, "5511988880000")).toBe(false);
    expect(shopAllowsPhone(shop, "5511900000000")).toBe(false);
  });

  it("dono, extras e funcionários recebem o aviso uma vez", () => {
    expect(teamPhones(shop)).toEqual(["5511999990000", "5511988880000", "5511977770000"]);
  });
});
