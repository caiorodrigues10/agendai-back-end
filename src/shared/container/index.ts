import 'reflect-metadata'
import { container } from 'tsyringe'
import '@/shared/container/providers'

import { IUserRepository } from '@/modules/users/repositories/IUserRepository'
import { UserRepository } from '@/modules/users/infra/repositories/UserRepository'

import { IServiceRepository } from '@/modules/services/repositories/IServiceRepository'
import { ServiceRepository } from '@/modules/services/infra/repositories/ServiceRepository'

import { IAdminTeamRepository } from '@/modules/admin/repositories/IAdminTeamRepository'
import { AdminTeamRepository } from '@/modules/admin/infra/repositories/AdminTeamRepository'

import { ICpfNameVerifier } from '@/shared/services/cpfNameVerification/ICpfNameVerifier'
import { NoopCpfNameVerifier } from '@/shared/services/cpfNameVerification/NoopCpfNameVerifier'

import { IBarbershopRepository } from '@/modules/barbershops/repositories/IBarbershopRepository'
import { BarbershopRepository } from '@/modules/barbershops/infra/repositories/BarbershopRepository'

import { IProcedureRecordRepository } from '@/modules/clients/repositories/ProcedureRecordRepository'
import { ProcedureRecordRepository } from '@/modules/clients/repositories/ProcedureRecordRepository'

import { IClientPetRepository } from '@/modules/clients/repositories/ClientPetRepository'
import { ClientPetRepository } from '@/modules/clients/repositories/ClientPetRepository'

import { IClientVehicleRepository } from '@/modules/clients/repositories/ClientVehicleRepository'
import { ClientVehicleRepository } from '@/modules/clients/repositories/ClientVehicleRepository'

import { IClientCaseRepository } from '@/modules/clients/repositories/ClientCaseRepository'
import { ClientCaseRepository } from '@/modules/clients/repositories/ClientCaseRepository'
import { CaseManagementRepository } from '@/modules/cases/repositories/CaseManagementRepository'
import { CaseBacklogRepository } from '@/modules/cases/repositories/CaseBacklogRepository'

import { IQueueRepository } from '@/modules/queue/repositories/IQueueRepository'
import { QueueRepository } from '@/modules/queue/infra/repositories/QueueRepository'

import { IPaymentRepository } from '@/modules/payments/repositories/IPaymentRepository'
import { PaymentRepository } from '@/modules/payments/infra/repositories/PaymentRepository'

import { MercadoPagoService } from '@/modules/payments/services/MercadoPagoService'
import { AbacatePayService } from '@/modules/payments/services/AbacatePayService'
import { AsaasService } from '@/modules/payments/services/AsaasService'

import { IPlanRepository } from '@/modules/plans/repositories/IPlanRepository'
import { PlanRepository } from '@/modules/plans/infra/repositories/PlanRepository'

import { IFiadoRepository } from '@/modules/fiado/repositories/IFiadoRepository'
import { FiadoRepository } from '@/modules/fiado/infra/repositories/FiadoRepository'

import { IOutreachLeadRepository } from '@/modules/outreach/repositories/IOutreachLeadRepository'
import { OutreachLeadRepository } from '@/modules/outreach/infra/repositories/OutreachLeadRepository'
import { IOutreachCampaignRepository } from '@/modules/outreach/repositories/IOutreachCampaignRepository'
import { OutreachCampaignRepository } from '@/modules/outreach/infra/repositories/OutreachCampaignRepository'

import { IExpenseRepository } from '@/modules/expenses/repositories/IExpenseRepository'
import { ExpenseRepository } from '@/modules/expenses/infra/repositories/ExpenseRepository'

import {
	IServiceCategoryRepository,
	IExpenseCategoryRepository,
} from '@/modules/serviceCategories/repositories/ICategoryRepository'
import {
	ServiceCategoryRepository,
	ExpenseCategoryRepository,
} from '@/modules/serviceCategories/infra/repositories/CategoryRepository'

import { IAppointmentRepository } from '@/modules/appointments/repositories/IAppointmentRepository'
import { AppointmentRepository } from '@/modules/appointments/infra/repositories/AppointmentRepository'
import { IAppointmentCancellationRepository } from '@/modules/appointments/repositories/IAppointmentCancellationRepository'
import { AppointmentCancellationRepository } from '@/modules/appointments/infra/repositories/AppointmentCancellationRepository'
import { IReferenceImageRepository } from '@/modules/appointments/referenceImages/repositories/IReferenceImageRepository'
import { PrismaReferenceImageRepository } from '@/modules/appointments/referenceImages/infra/repositories/PrismaReferenceImageRepository'
import { ReferenceImagesAvailabilityService } from '@/modules/appointments/referenceImages/services/ReferenceImagesAvailabilityService'
import { ReferenceImageDeletionService } from '@/modules/appointments/referenceImages/services/ReferenceImageDeletionService'

import { ISalonClientRepository } from '@/modules/clients/repositories/ISalonClientRepository'
import { SalonClientRepository } from '@/modules/clients/infra/repositories/SalonClientRepository'

import { IServicePackageRepository } from '@/modules/packages/repositories/IServicePackageRepository'
import { ServicePackageRepository } from '@/modules/packages/infra/repositories/ServicePackageRepository'
import { IClientPackageRepository } from '@/modules/packages/repositories/IClientPackageRepository'
import { ClientPackageRepository } from '@/modules/packages/infra/repositories/ClientPackageRepository'
import { ICommissionRepository } from '@/modules/commissions/repositories/ICommissionRepository'
import { CommissionRepository } from '@/modules/commissions/infra/repositories/CommissionRepository'
import { ICrmRepository } from '@/modules/crm/repositories/ICrmRepository'
import { CrmRepository } from '@/modules/crm/infra/repositories/CrmRepository'

import { InventoryEngine } from '@/modules/products/infra/InventoryEngine'
import { ProductCatalogUseCase } from '@/modules/products/useCases/productUseCases'

import {
	IProductReservationRepository,
	ProductReservationRepository,
} from '@/modules/productReservations/productReservationRepository'
import { ProductReservationUseCases } from '@/modules/productReservations/productReservationUseCases'

import { GetWeatherInsightsUseCase } from '@/modules/barbershops/useCases/getWeatherInsights/GetWeatherInsightsUseCase'
import { WhatsAppAiRepository } from '@/modules/whatsappAi/whatsappAiRepository'
import { WhatsAppAiService } from '@/modules/whatsappAi/whatsappAiService'

container.registerSingleton<IUserRepository>('UserRepository', UserRepository)
container.registerSingleton<IServiceRepository>(
	'ServiceRepository',
	ServiceRepository,
)
container.registerSingleton<IAdminTeamRepository>(
	'AdminTeamRepository',
	AdminTeamRepository,
)
container.registerSingleton<IBarbershopRepository>(
	'BarbershopRepository',
	BarbershopRepository,
)
container.registerSingleton<IQueueRepository>(
	'QueueRepository',
	QueueRepository,
)
container.registerSingleton<IPaymentRepository>(
	'PaymentRepository',
	PaymentRepository,
)
container.registerSingleton<MercadoPagoService>(
	'MercadoPagoService',
	MercadoPagoService,
)
container.registerSingleton<AbacatePayService>(
	'AbacatePayService',
	AbacatePayService,
)
container.registerSingleton<AsaasService>('AsaasService', AsaasService)
container.registerSingleton<IPlanRepository>('PlanRepository', PlanRepository)
container.registerSingleton<IFiadoRepository>(
	'FiadoRepository',
	FiadoRepository,
)
container.registerSingleton<IOutreachLeadRepository>(
	'OutreachLeadRepository',
	OutreachLeadRepository,
)
container.registerSingleton<IOutreachCampaignRepository>(
	'OutreachCampaignRepository',
	OutreachCampaignRepository,
)
container.registerSingleton<IExpenseRepository>(
	'ExpenseRepository',
	ExpenseRepository,
)
container.registerSingleton<IServiceCategoryRepository>(
	'ServiceCategoryRepository',
	ServiceCategoryRepository,
)
container.registerSingleton<IExpenseCategoryRepository>(
	'ExpenseCategoryRepository',
	ExpenseCategoryRepository,
)
container.registerSingleton<IAppointmentRepository>(
	'AppointmentRepository',
	AppointmentRepository,
)
container.registerSingleton<IAppointmentCancellationRepository>(
	'AppointmentCancellationRepository',
	AppointmentCancellationRepository,
)
// ─── Imagens de referência do agendamento ────────────────────────────────
container.registerSingleton<IReferenceImageRepository>(
	'ReferenceImageRepository',
	PrismaReferenceImageRepository,
)
container.registerSingleton(ReferenceImagesAvailabilityService)
container.registerSingleton(ReferenceImageDeletionService)
container.registerSingleton<ISalonClientRepository>(
	'SalonClientRepository',
	SalonClientRepository,
)
container.registerSingleton<IServicePackageRepository>(
	'ServicePackageRepository',
	ServicePackageRepository,
)
container.registerSingleton<IClientPackageRepository>(
	'ClientPackageRepository',
	ClientPackageRepository,
)
container.registerSingleton<IProcedureRecordRepository>(
	'ProcedureRecordRepository',
	ProcedureRecordRepository,
)
container.registerSingleton<IClientPetRepository>('ClientPetRepository', ClientPetRepository)
container.registerSingleton<IClientVehicleRepository>('ClientVehicleRepository', ClientVehicleRepository)
container.registerSingleton<IClientCaseRepository>('ClientCaseRepository', ClientCaseRepository)
container.registerSingleton('CaseManagementRepository', CaseManagementRepository)
container.registerSingleton('CaseBacklogRepository', CaseBacklogRepository)
container.registerSingleton<ICommissionRepository>('CommissionRepository', CommissionRepository)
container.registerSingleton<ICrmRepository>('CrmRepository', CrmRepository)
container.registerSingleton(InventoryEngine)
container.registerSingleton(ProductCatalogUseCase)
container.registerSingleton<IProductReservationRepository>(
	'ProductReservationRepository',
	ProductReservationRepository,
)
container.registerSingleton(ProductReservationUseCases)
container.registerSingleton('GetWeatherInsightsUseCase', GetWeatherInsightsUseCase)
container.registerSingleton<WhatsAppAiRepository>('WhatsAppAiRepository', WhatsAppAiRepository)
container.registerSingleton<WhatsAppAiService>('WhatsAppAiService', WhatsAppAiService)

container.registerSingleton<ICpfNameVerifier>('CpfNameVerifier', NoopCpfNameVerifier)

import {
	AddonCatalogUseCases,
	SALON_ADDON_REPOSITORY,
	SERVICE_ADDON_LINK_REPOSITORY,
} from '@/modules/addons/application/addonCatalogUseCases'
import { PrismaSalonAddonRepository } from '@/modules/addons/infrastructure/prismaSalonAddonRepository'
import { PrismaServiceAddonLinkRepository } from '@/modules/addons/infrastructure/prismaServiceAddonLinkRepository'

container.registerSingleton(SALON_ADDON_REPOSITORY, PrismaSalonAddonRepository)
container.registerSingleton(SERVICE_ADDON_LINK_REPOSITORY, PrismaServiceAddonLinkRepository)
container.registerSingleton(AddonCatalogUseCases)

import { TRAFFIC_COUNTER } from '@/modules/traffic/application/useCases/RecordVisitUseCase'
import { TRAFFIC_REPORT_REPOSITORY } from '@/modules/traffic/application/useCases/GetTrafficReportUseCase'
import {
	ConsolidateTrafficUseCase,
	TRAFFIC_CONSOLIDATION_REPOSITORY,
	TRAFFIC_CONSOLIDATION_SOURCE,
} from '@/modules/traffic/application/useCases/ConsolidateTrafficUseCase'
import { RedisTrafficCounter } from '@/modules/traffic/infra/redisTrafficCounter'
import { RedisTrafficConsolidationSource } from '@/modules/traffic/infra/redisTrafficConsolidationSource'
import { PrismaTrafficConsolidationRepository } from '@/modules/traffic/infra/trafficConsolidationRepository'
import { PrismaTrafficReportRepository } from '@/modules/traffic/infra/trafficReportRepository'
import {
	SALON_TRAFFIC_ATTRIBUTION_RESOLVER,
	RecordSalonTrafficUseCase,
} from '@/modules/traffic/application/useCases/RecordSalonTrafficUseCase'
import {
	SALON_TRAFFIC_REPORT_REPOSITORY,
	GetSalonTrafficReportUseCase,
} from '@/modules/traffic/application/useCases/GetSalonTrafficReportUseCase'
import { PrismaSalonAttributionResolver } from '@/modules/traffic/infra/prismaSalonAttributionResolver'
import { PrismaSalonTrafficReportRepository } from '@/modules/traffic/infra/prismaSalonTrafficReportRepository'

// Tráfego anônimo do site (beacon + relatório do painel master).
container.registerSingleton(TRAFFIC_COUNTER, RedisTrafficCounter)
container.registerSingleton(TRAFFIC_REPORT_REPOSITORY, PrismaTrafficReportRepository)
container.registerSingleton(TRAFFIC_CONSOLIDATION_SOURCE, RedisTrafficConsolidationSource)
container.registerSingleton(TRAFFIC_CONSOLIDATION_REPOSITORY, PrismaTrafficConsolidationRepository)
container.registerSingleton(ConsolidateTrafficUseCase)

// Beacon de página pública de salão (atribuição + contagem).
container.registerSingleton(SALON_TRAFFIC_ATTRIBUTION_RESOLVER, PrismaSalonAttributionResolver)
container.registerSingleton(RecordSalonTrafficUseCase)

// Relatório de tráfego do salão (leitura do dono).
container.registerSingleton(SALON_TRAFFIC_REPORT_REPOSITORY, PrismaSalonTrafficReportRepository)
container.registerSingleton(GetSalonTrafficReportUseCase)