import { prisma } from "@/libs/prismaClient";

export const fiadoUseCasesRepository = {
  deleteAllCrmFinancialEvent(id: string) {
    return prisma.crmFinancialEvent.deleteMany({
      where: { sourceType: "fiado", sourceId: id },
    });
  },
};
