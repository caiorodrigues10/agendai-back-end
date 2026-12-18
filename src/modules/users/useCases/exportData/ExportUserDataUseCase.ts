import { exportUserDataRepository } from "@/modules/users/infra/persistence/exportUserDataRepository";
import { injectable } from "tsyringe";

import { AppError } from "@/shared/errors/AppError";

export interface IExportUserDataDTO {
  userId: string;
  format?: "json" | "csv";
}

@injectable()
export class ExportUserDataUseCase {
  async execute(data: IExportUserDataDTO) {
    const user = await exportUserDataRepository.findUser(data.userId);

    if (!user) {
      throw new AppError("Usuário não encontrado", 404);
    }

    const barbershop = user.barbershopId
      ? await exportUserDataRepository.findBarbershop(user.barbershopId)
      : null;

    const appointments = await exportUserDataRepository.listAppointment(user.id);

    const payments = user.barbershopId
      ? await exportUserDataRepository.listPayment(user.barbershopId)
      : [];

    const subscriptions = user.barbershopId
      ? await exportUserDataRepository.listSubscription(user.barbershopId)
      : [];

    const referrals = await exportUserDataRepository.listReferral(user.id);

    const feedback = await exportUserDataRepository.listFeedback(user.id);

    const exportData = {
      profile: {
        ...user,
        barbershop,
      },
      appointments,
      payments,
      subscriptions,
      referrals,
      feedback,
      exportedAt: new Date().toISOString(),
    };

    if (data.format === "csv") {
      return this.convertToCSV(exportData);
    }

    return exportData;
  }

  private convertToCSV(
    data: { profile: Record<string, unknown> } & Record<
      "appointments" | "payments" | "subscriptions" | "referrals" | "feedback",
      Record<string, unknown>[]
    >
  ): string {
    const sections = [
      { name: "profile", data: [data.profile] },
      { name: "appointments", data: data.appointments },
      { name: "payments", data: data.payments },
      { name: "subscriptions", data: data.subscriptions },
      { name: "referrals", data: data.referrals },
      { name: "feedback", data: data.feedback },
    ];

    let csv = "";

    for (const section of sections) {
      if (section.data.length === 0) continue;

      csv += `=== ${section.name.toUpperCase()} ===\n`;

      const headers = Object.keys(section.data[0]);
      csv += headers.join(",") + "\n";

      for (const row of section.data) {
        const values = headers.map((h) => {
          const val = row[h];
          if (val === null || val === undefined) return "";
          if (typeof val === "object") return JSON.stringify(val);
          return String(val).replace(/"/g, '""');
        });
        csv += values.map((v) => `"${v}"`).join(",") + "\n";
      }
      csv += "\n";
    }

    return csv;
  }
}
