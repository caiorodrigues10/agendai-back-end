import { notifyClientSchedule } from "@/modules/appointments/services/notifyClientSchedule";
import { prisma } from "@/libs/prismaClient";
import { prismaWaitlistLegado } from "./waitlistRepository";
import { runAppointmentTransaction } from "@/modules/appointments/useCases/appointmentAtomic";
import { AppError } from "@/shared/errors/AppError";
import {
  WaitlistRepository,
  CreateEntryData,
  UpdateEntryData,
  CreateOfferData,
  ListEntriesFilters,
} from "./waitlistRepository";

export class WaitlistUseCases {
  private repo = new WaitlistRepository();

  async createWaitlistEntry(barbershopId: string, data: CreateEntryData) {
    if (!barbershopId) throw new AppError("barbershopId is required", 400);
    return this.repo.createEntry({ ...data, barbershopId });
  }

  async updateWaitlistEntry(barbershopId: string, entryId: string, data: UpdateEntryData) {
    if (!barbershopId) throw new AppError("barbershopId is required", 400);
    if (!entryId) throw new AppError("entryId is required", 400);

    const entry = await this.repo.getEntry(entryId);
    if (!entry) throw new AppError("Waitlist entry not found", 404);
    if (entry.barbershopId !== barbershopId) throw new AppError("Access denied", 403);

    return this.repo.updateEntry(entryId, data);
  }

  async deleteWaitlistEntry(barbershopId: string, entryId: string) {
    if (!barbershopId) throw new AppError("barbershopId is required", 400);
    if (!entryId) throw new AppError("entryId is required", 400);

    const entry = await this.repo.getEntry(entryId);
    if (!entry) throw new AppError("Waitlist entry not found", 404);
    if (entry.barbershopId !== barbershopId) throw new AppError("Access denied", 403);

    return this.repo.deleteEntry(entryId);
  }

  async listWaitlistEntries(barbershopId: string, filters: ListEntriesFilters) {
    if (!barbershopId) throw new AppError("barbershopId is required", 400);
    return this.repo.listEntries(barbershopId, filters);
  }

  async offerSlot(
    barbershopId: string,
    entryId: string,
    data: Omit<CreateOfferData, "entryId" | "barbershopId">
  ) {
    if (!barbershopId) throw new AppError("barbershopId is required", 400);
    if (!entryId) throw new AppError("entryId is required", 400);

    const entry = await this.repo.getEntry(entryId);
    if (!entry) throw new AppError("Waitlist entry not found", 404);
    if (entry.barbershopId !== barbershopId) throw new AppError("Access denied", 403);
    if (entry.status !== "WAITING") {
      throw new AppError(`Cannot offer slot to entry in status ${entry.status}`, 400);
    }

    // O profissional da oferta precisa pertencer ao mesmo salão e estar
    // ativo. Sem essa checagem, um `staffId` de outro tenant criaria uma
    // oferta que aceitaria o agendamento no estabelecimento errado.
    const staff = await prisma.user.findFirst({
      where: {
        id: data.staffId,
        barbershopId,
        active: true,
        role: { in: ["OWNER", "EMPLOYEE"] },
      },
      select: { id: true },
    });
    if (!staff) {
      throw new AppError("Profissional inválido para este estabelecimento", 400);
    }

    return this.repo.createOffer({ ...data, entryId, barbershopId });
  }

  async acceptOffer(token: string) {
    if (!token) throw new AppError("token is required", 400);

    const offer = await this.repo.getOfferByToken(token);
    if (!offer) throw new AppError("Offer not found", 404);
    if (offer.response) {
      throw new AppError(`Offer is already ${offer.response}`, 400);
    }
    if (offer.expiresAt && offer.expiresAt < new Date()) {
      throw new AppError("Offer has expired", 400);
    }
    if (!offer.entry.serviceId) {
      throw new AppError("Offer entry has no service", 400);
    }

    const { barbershopId, customerName, whatsapp } = offer.entry;
    const serviceId = offer.entry.serviceId;
    const date = offer.offeredDate.toISOString().slice(0, 10);

    // Mesma trava e mesma conferência do agendamento normal: a vaga oferecida
    // pode ter sido ocupada ou bloqueada depois do envio da oferta.
    const appointment = await runAppointmentTransaction(
      barbershopId,
      date,
      undefined,
      async (tx, bookable) => {
        await bookable(
          {
            barbershopId,
            serviceId,
            staffId: offer.staffId,
            customerName,
            whatsapp,
            date,
            time: offer.offeredTime,
          },
          tx
        );
        return tx.appointment.create({
          data: {
            barbershopId,
            serviceId,
            staffId: offer.staffId,
            customerName,
            whatsapp,
            date: offer.offeredDate,
            time: offer.offeredTime,
            status: "CONFIRMED",
          },
        });
      }
    );

    await this.repo.respondToOffer(offer.id, "ACCEPTED");

    await prismaWaitlistLegado.waitlistEntry.update({
      where: { id: offer.entryId },
      data: { status: "BOOKED" },
    });
    void notifyClientSchedule(appointment.id, "confirmation");

    return { offer, appointment };
  }

  async declineOffer(token: string) {
    if (!token) throw new AppError("token is required", 400);

    const offer = await this.repo.getOfferByToken(token);
    if (!offer) throw new AppError("Offer not found", 404);
    if (offer.response) {
      throw new AppError(`Offer is already ${offer.response}`, 400);
    }

    await this.repo.respondToOffer(offer.id, "DECLINED");

    const pendingOffers = await prismaWaitlistLegado.waitlistOffer.count({
      where: { entryId: offer.entryId, response: null },
    });

    if (pendingOffers === 0) {
      await prismaWaitlistLegado.waitlistEntry.updateMany({
        where: { id: offer.entryId, status: "OFFERED" },
        data: { status: "WAITING" },
      });
    }

    return { offer };
  }

  async matchWaitlistForSlot(barbershopId: string, serviceId: string, date: Date, time: string) {
    if (!barbershopId) throw new AppError("barbershopId is required", 400);

    const candidates = await this.repo.findCandidates(barbershopId, serviceId, date, time);
    if (candidates.length === 0) return null;

    const bestCandidate = candidates[0];

    const staff = await prisma.user.findFirst({
      where: { barbershopId, role: "EMPLOYEE", active: true },
      select: { id: true },
    });

    if (!staff) return null;

    const offer = await this.repo.createOffer({
      entryId: bestCandidate.id,
      barbershopId,
      offeredDate: date,
      offeredTime: time,
      staffId: staff.id,
    });

    return { candidate: bestCandidate, offer };
  }

  async runWaitlistExpiration() {
    const expiredCount = await this.repo.expireOffers();
    return { expired: expiredCount };
  }
}
