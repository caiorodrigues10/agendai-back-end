// Contrato estável para os controllers, o bot, o cron e os consumidores do módulo.
export { type AppointmentAtomicDeps, UNIT_TEST_ATOMIC_DEPS } from "./appointmentAtomic";
export { CreateAppointmentUseCase, CreatePublicAppointmentUseCase } from "./appointmentCreation";
export {
  GetAppointmentUseCase,
  ListAppointmentsUseCase,
  GetAvailabilityUseCase,
  GetAvailableSlotsUseCase,
} from "./appointmentQueries";
export { UpdateAppointmentUseCase, CancelAppointmentUseCase } from "./appointmentMutations";
export {
  SendAppointmentRemindersUseCase,
  buildReminderMessage,
  buildQueueUpdateMessage,
  type ReminderResult,
} from "./appointmentReminders";

