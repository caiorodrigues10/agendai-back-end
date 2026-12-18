import { getWorkSummaryRepository } from "@/modules/admin/infra/persistence/getWorkSummaryRepository";

export class GetWorkSummaryUseCase {
  async execute(userId: string) {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const tomorrowStart = new Date(todayStart);
    tomorrowStart.setDate(tomorrowStart.getDate() + 1);

    const [myOpenTickets, myOverdueTasks, myTodayTasks, unassignedTickets, recentActivity] =
      await Promise.all([
        // My open tickets
        getWorkSummaryRepository.listMyOpenTickets(userId),

        // My overdue tasks
        getWorkSummaryRepository.listMyOverdueTasks(userId, now),

        // My tasks due today
        getWorkSummaryRepository.listMyTodayTasks({ userId, todayStart, tomorrowStart }),

        // Unassigned open tickets
        getWorkSummaryRepository.listUnassignedTickets(),

        // Recent activity related to this user
        getWorkSummaryRepository.listTicketHistory(userId),
      ]);

    // Counts
    const [totalOpenTickets, totalInProgressTickets, myActiveTasks, myCompletedToday] =
      await Promise.all([
        getWorkSummaryRepository.countTotalOpenTickets(userId),
        getWorkSummaryRepository.countTotalInProgressTickets(userId),
        getWorkSummaryRepository.countMyActiveTasks(userId),
        getWorkSummaryRepository.countMyCompletedToday(userId, todayStart),
      ]);

    return {
      summary: {
        totalOpenTickets,
        totalInProgressTickets,
        totalMyActiveTasks: myActiveTasks,
        totalCompletedToday: myCompletedToday,
        unassignedCount: unassignedTickets.length,
      },
      myOpenTickets,
      myOverdueTasks,
      myTodayTasks,
      unassignedTickets,
      recentActivity,
    };
  }
}
