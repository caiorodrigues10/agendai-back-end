/// <reference types="vitest/globals" />

import {
  NOTIFICATION_TYPES,
  canOwnerConfigureNotification,
  isNotificationType,
  listNotificationPreferences,
  notificationAudience,
  notificationTypeLabel,
} from "./notificationRegistry";

describe("notificationRegistry", () => {
  it("todo tipo tem rótulo (evita tipo novo sem texto na tela)", () => {
    const missing = NOTIFICATION_TYPES.filter((type) => {
      const label = notificationTypeLabel(type);
      return !label || label === type;
    });
    expect(missing).toEqual([]);
  });

  it("todo tipo é reconhebido por isNotificationType", () => {
    for (const type of NOTIFICATION_TYPES) {
      expect(isNotificationType(type)).toBe(true);
    }
  });

  it("o aviso ao dono tem tipo próprio, separado do aviso ao cliente", () => {
    expect(isNotificationType("APPOINTMENT_CANCELED_OWNER")).toBe(true);
    expect(canOwnerConfigureNotification("APPOINTMENT_CANCELED_OWNER")).toBe(true);

    // Audiências diferentes → preferências diferentes.
    expect(notificationAudience("APPOINTMENT_CANCELED")).toBe("CLIENT");
    expect(notificationAudience("APPOINTMENT_CANCELED_OWNER")).toBe("SHOP");
  });

  it("a preferência do painel lista os dois cancelamentos com rótulos distintos", () => {
    const preferences = listNotificationPreferences();
    const client = preferences.find((item) => item.type === "APPOINTMENT_CANCELED");
    const owner = preferences.find((item) => item.type === "APPOINTMENT_CANCELED_OWNER");

    expect(client).toBeDefined();
    expect(owner).toBeDefined();
    expect(client?.label).not.toBe(owner?.label);
    expect(client?.label).toContain("cliente");
    expect(owner?.label).toContain("dono");
    // Nenhum tipo aparece duas vezes na lista de preferências.
    expect(new Set(preferences.map((item) => item.type)).size).toBe(preferences.length);
  });

  it("tipos operacionais não são configuráveis nem têm audiência", () => {
    expect(canOwnerConfigureNotification("APPOINTMENT_URGENT_CANCELLED")).toBe(false);
    expect(notificationAudience("APPOINTMENT_URGENT_CANCELLED")).toBeNull();
    expect(notificationAudience("CRM_CAMPAIGN")).toBeNull();
  });
});
