/// <reference types="vitest/globals" />
import { buildManageLinkBlock, buildManageUrl, withStaffName } from "./manageLinkBlock";
import { readShortManageCode } from "./publicAppointmentToken";

const id = "3f2b8c1a-9d4e-4f6a-8b2c-1e5d7a9c0b34";

describe("link de remarcar ou cancelar", () => {
  it("é curto e aparece com as duas opções", () => {
    const text = buildManageLinkBlock({ id });
    expect(text).toContain("*remarcar* ou *cancelar*");
    expect(buildManageUrl(id).split("/g#")[1]).toHaveLength(38);
  });

  it("só vale para o agendamento e a versão assinados", () => {
    const code = buildManageUrl(id, 2).split("/g#")[1];
    const read = readShortManageCode(code)!;
    expect(read.appointmentId).toBe(id);
    expect(read.matches(2)).toBe(true);
    expect(read.matches(3)).toBe(false);
    expect(readShortManageCode("abc")).toBeNull();
  });

  it("acrescenta o primeiro nome do profissional", () => {
    expect(withStaffName("Corte + barba", "João Silva")).toBe("Corte + barba com João");
    expect(withStaffName("Corte", null)).toBe("Corte");
  });
});
