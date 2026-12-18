# Índices de relacionamentos em 17/12/2026

O catálogo local após as migrações contém 110 chaves estrangeiras sem índice válido e não parcial que comece pelas colunas da referência. A consulta considera chaves compostas. Os dados operacionais vêm de uma leitura agregada do AgendAI-BD. A base remota ainda apresentava 112 casos. Os índices por salão em users e services já estão previstos localmente. Para essas duas tabelas encontrei, respectivamente, 527 e 517 chamadas candidatas no histórico disponível.

## Decisão

Nenhum dos 110 justifica criação imediata pela amostra atual. A primeira rodada de EXPLAIN (ANALYZE, BUFFERS) em homologação deve reproduzir as consultas marcadas “Medir plano” com volumes realistas de cada salão. Começar pelas reservas de produtos por agendamento, depois prontuários por cliente e agenda por profissional. Comparar latência, blocos lidos, tamanho do índice e custo de escrita antes de propor uma migração. Índice composto com o salão na frente pode atender ao filtro do aplicativo e ainda deixar a verificação de FK sem cobertura.

- Medir plano indica que houve possível filtro ou junção na coluna.
- Rever cascata e Rever SET NULL indicam que a exclusão do registro pai pode percorrer a tabela filha. Medir a exclusão de teste em cópia descartável antes de fazer limpezas grandes.
- Aguardar volume indica ausência de sinal no histórico. Rever após crescimento real, inclusive para exclusões restritas.
- Sem amostra indica uma FK local ausente da lista remota.

## Como interpretar

Linhas são estimativas de pg_class, com valores negativos exibidos como zero. Varreduras são da tabela inteira em pg_stat_user_tables. Chamadas e milissegundos são totais de comandos candidatos em pg_stat_statements, pesquisando nome da tabela entre aspas em FROM, UPDATE ou JOIN e nome da coluna em predicados após WHERE ou ON. A correspondência pode confundir colunas de mesmo nome ou perder SQL sem aspas. Os contadores têm janelas próprias, podem ter sido reiniciados e não medem o custo isolado da chave. Não somar métricas entre linhas.

| Decisão | Tabela | Colunas | Chave estrangeira | Linhas | Varreduras | Chamadas | ms |
|---|---|---|---|---:|---:|---:|---:|
| Medir plano | appointment_product_reservations | appointmentId | appointment_product_reservations_appointmentId_fkey | 0 | 10 | 19 | 1.51 |
| Medir plano | client_procedure_records | clientId | client_procedure_records_clientId_fkey | 0 | 7 | 8 | 0.10 |
| Medir plano | appointments | staffId | appointments_staffId_fkey | 8 | 8046 | 7 | 0.13 |
| Medir plano | organization_members | userId | organization_members_userId_fkey | 0 | 13 | 6 | 0.20 |
| Medir plano | referrals | referrerBarbershopId | referrals_referrerBarbershopId_fkey | 0 | 30 | 5 | 0.10 |
| Aguardar volume | admin_plan_grants | planId | admin_plan_grants_planId_fkey | 0 | 4 | 0 | 0.00 |
| Aguardar volume | appointment_addons | addonId | appointment_addons_addonId_fkey | 0 | 6 | 0 | 0.00 |
| Rever SET NULL | appointment_deposits | confirmedById | appointment_deposits_confirmedById_fkey | 0 | 9429 | 0 | 0.00 |
| Rever SET NULL | appointment_deposits | serviceId | appointment_deposits_serviceId_fkey | 0 | 9429 | 0 | 0.00 |
| Aguardar volume | appointment_items | serviceId | appointment_items_serviceId_fkey | 0 | 10 | 0 | 0.00 |
| Aguardar volume | appointment_series | createdById | appointment_series_createdById_fkey | 0 | 8 | 0 | 0.00 |
| Rever SET NULL | appointment_waitlist_entries | clientId | appointment_waitlist_entries_clientId_fkey | 0 | 9418 | 0 | 0.00 |
| Rever SET NULL | appointment_waitlist_entries | preferredStaffId | appointment_waitlist_entries_preferredStaffId_fkey | 0 | 9418 | 0 | 0.00 |
| Rever SET NULL | appointment_waitlist_entries | serviceId | appointment_waitlist_entries_serviceId_fkey | 0 | 9418 | 0 | 0.00 |
| Rever SET NULL | appointment_waitlist_offers | appointmentId | appointment_waitlist_offers_appointmentId_fkey | 0 | 6285 | 0 | 0.00 |
| Rever cascata | appointment_waitlist_offers | entryId | appointment_waitlist_offers_entryId_fkey | 0 | 6285 | 0 | 0.00 |
| Rever SET NULL | appointment_waitlist_offers | staffId | appointment_waitlist_offers_staffId_fkey | 0 | 6285 | 0 | 0.00 |
| Rever SET NULL | appointments | caseId | appointments_caseId_fkey | 8 | 8046 | 0 | 0.00 |
| Rever SET NULL | appointments | comboId | appointments_comboId_fkey | 8 | 8046 | 0 | 0.00 |
| Rever SET NULL | appointments | promotionId | appointments_promotionId_fkey | 8 | 8046 | 0 | 0.00 |
| Rever SET NULL | appointments | rescheduledFromId | appointments_rescheduledFromId_fkey | 8 | 8046 | 0 | 0.00 |
| Aguardar volume | appointments | serviceId | appointments_serviceId_fkey | 8 | 8046 | 0 | 0.00 |
| Rever SET NULL | barbershops | organizationId | barbershops_organizationId_fkey | 8 | 3786 | 0 | 0.00 |
| Aguardar volume | calendar_blocks | createdById | calendar_blocks_createdById_fkey | 0 | 11 | 0 | 0.00 |
| Rever SET NULL | care_instruction_templates | serviceId | care_instruction_templates_serviceId_fkey | 0 | 13 | 0 | 0.00 |
| Rever cascata | case_contracts | caseId | case_contracts_caseId_fkey | 0 | 7 | 0 | 0.00 |
| Rever cascata | case_contracts | clientId | case_contracts_clientId_fkey | 0 | 7 | 0 | 0.00 |
| Rever SET NULL | case_contracts | createdByUserId | case_contracts_createdByUserId_fkey | 0 | 7 | 0 | 0.00 |
| Rever cascata | case_documents | caseId | case_documents_caseId_fkey | 0 | 5 | 0 | 0.00 |
| Rever SET NULL | case_documents | createdByUserId | case_documents_createdByUserId_fkey | 0 | 5 | 0 | 0.00 |
| Rever cascata | case_events | caseId | case_events_caseId_fkey | 0 | 6 | 0 | 0.00 |
| Rever SET NULL | case_events | createdByUserId | case_events_createdByUserId_fkey | 0 | 6 | 0 | 0.00 |
| Rever SET NULL | case_fee_invoices | caseId | case_fee_invoices_caseId_fkey | 0 | 6 | 0 | 0.00 |
| Rever SET NULL | case_fee_invoices | clientId | case_fee_invoices_clientId_fkey | 0 | 6 | 0 | 0.00 |
| Rever cascata | case_success_fees | caseId | case_success_fees_caseId_fkey | 0 | 5 | 0 | 0.00 |
| Rever SET NULL | case_tasks | assigneeStaffId | case_tasks_assigneeStaffId_fkey | 0 | 6 | 0 | 0.00 |
| Rever cascata | case_tasks | caseId | case_tasks_caseId_fkey | 0 | 6 | 0 | 0.00 |
| Rever cascata | case_time_entries | caseId | case_time_entries_caseId_fkey | 0 | 8 | 0 | 0.00 |
| Rever cascata | case_time_entries | clientId | case_time_entries_clientId_fkey | 0 | 8 | 0 | 0.00 |
| Aguardar volume | case_time_entries | staffUserId | case_time_entries_staffUserId_fkey | 0 | 8 | 0 | 0.00 |
| Rever SET NULL | client_care_instructions | appointmentId | client_care_instructions_appointmentId_fkey | 0 | 27 | 0 | 0.00 |
| Rever SET NULL | client_care_instructions | sentById | client_care_instructions_sentById_fkey | 0 | 27 | 0 | 0.00 |
| Rever SET NULL | client_care_instructions | templateId | client_care_instructions_templateId_fkey | 0 | 27 | 0 | 0.00 |
| Rever cascata | client_cases | clientId | client_cases_clientId_fkey | 0 | 7 | 0 | 0.00 |
| Rever SET NULL | client_cases | responsibleStaffId | client_cases_responsibleStaffId_fkey | 0 | 7 | 0 | 0.00 |
| Aguardar volume | client_packages | packageId | client_packages_packageId_fkey | 0 | 18 | 0 | 0.00 |
| Aguardar volume | client_packages | serviceId | client_packages_serviceId_fkey | 0 | 18 | 0 | 0.00 |
| Rever SET NULL | client_packages | soldById | client_packages_soldById_fkey | 0 | 18 | 0 | 0.00 |
| Rever cascata | client_pets | clientId | client_pets_clientId_fkey | 0 | 4 | 0 | 0.00 |
| Aguardar volume | client_recurring_packages | planId | client_recurring_packages_planId_fkey | 0 | 60 | 0 | 0.00 |
| Rever SET NULL | client_reviews | clientId | client_reviews_clientId_fkey | 0 | 14 | 0 | 0.00 |
| Rever SET NULL | client_salon_links | confirmedById | client_salon_links_confirmedById_fkey | 0 | 31 | 0 | 0.00 |
| Rever SET NULL | client_salon_links | rejectedById | client_salon_links_rejectedById_fkey | 0 | 31 | 0 | 0.00 |
| Rever SET NULL | client_salon_links | salonClientId | client_salon_links_salonClientId_fkey | 0 | 31 | 0 | 0.00 |
| Rever cascata | client_vehicles | clientId | client_vehicles_clientId_fkey | 0 | 5 | 0 | 0.00 |
| Rever cascata | combo_items | serviceId | combo_items_serviceId_fkey | 0 | 13 | 0 | 0.00 |
| Rever SET NULL | combo_items | variationId | combo_items_variationId_fkey | 0 | 13 | 0 | 0.00 |
| Aguardar volume | commission_entries | serviceId | commission_entries_serviceId_fkey | 0 | 12 | 0 | 0.00 |
| Rever cascata | corporate_subscriptions | barbershopId | corporate_subscriptions_barbershopId_fkey | 0 | 13 | 0 | 0.00 |
| Rever SET NULL | court_intimations | caseId | court_intimations_caseId_fkey | 0 | 5 | 0 | 0.00 |
| Rever SET NULL | equipment_movements | staffId | equipment_movements_staffId_fkey | 0 | 18 | 0 | 0.00 |
| Rever SET NULL | equipment_needs | requestedBy | equipment_needs_requestedBy_fkey | 0 | 18 | 0 | 0.00 |
| Rever SET NULL | export_jobs | createdById | export_jobs_createdById_fkey | 0 | 6 | 0 | 0.00 |
| Rever SET NULL | feed_posts | authorId | feed_posts_authorId_fkey | 2 | 212 | 0 | 0.00 |
| Rever SET NULL | feed_posts | primaryMediaId | feed_posts_primaryMediaId_fkey | 2 | 212 | 0 | 0.00 |
| Rever SET NULL | feed_posts | secondaryMediaId | feed_posts_secondaryMediaId_fkey | 2 | 212 | 0 | 0.00 |
| Rever SET NULL | form_responses | clientId | form_responses_clientId_fkey | 0 | 18 | 0 | 0.00 |
| Rever SET NULL | import_batches | createdById | import_batches_createdById_fkey | 0 | 6 | 0 | 0.00 |
| Rever SET NULL | inventory_receipts | supplierId | inventory_receipts_supplierId_fkey | 0 | 6 | 0 | 0.00 |
| Rever cascata | loyalty_accounts | clientId | loyalty_accounts_clientId_fkey | 0 | 5 | 0 | 0.00 |
| Rever cascata | nfe_records | configId | nfe_records_configId_fkey | 0 | 15 | 0 | 0.00 |
| Rever SET NULL | notification_deliveries | clientId | notification_deliveries_clientId_fkey | 0 | 27 | 0 | 0.00 |
| Rever SET NULL | notification_deliveries | retryOfId | notification_deliveries_retryOfId_fkey | 0 | 27 | 0 | 0.00 |
| Rever SET NULL | notification_deliveries | userId | notification_deliveries_userId_fkey | 0 | 27 | 0 | 0.00 |
| Rever SET NULL | notification_provider_events | deliveryId | notification_provider_events_deliveryId_fkey | 0 | 8 | 0 | 0.00 |
| Rever SET NULL | nps_surveys | clientId | nps_surveys_clientId_fkey | 0 | 6 | 0 | 0.00 |
| Rever cascata | outreach_campaign_recipients | leadId | outreach_campaign_recipients_leadId_fkey | 0 | 6 | 0 | 0.00 |
| Rever cascata | owner_bot_campaigns | userId | owner_bot_campaigns_userId_fkey | 0 | 4 | 0 | 0.00 |
| Rever cascata | owner_invites | invitedById | owner_invites_invitedById_fkey | 0 | 7 | 0 | 0.00 |
| Rever SET NULL | post_media | uploadedById | post_media_uploadedById_fkey | 0 | 11 | 0 | 0.00 |
| Rever SET NULL | products | categoryId | products_categoryId_fkey | 0 | 67 | 0 | 0.00 |
| Rever cascata | professional_goals | professionalId | professional_goals_professionalId_fkey | 0 | 6 | 0 | 0.00 |
| Rever SET NULL | purchase_orders | createdById | purchase_orders_createdById_fkey | 0 | 19 | 0 | 0.00 |
| Rever SET NULL | purchase_orders | supplierId | purchase_orders_supplierId_fkey | 0 | 19 | 0 | 0.00 |
| Rever SET NULL | quality_audits | auditedById | quality_audits_auditedById_fkey | 0 | 21 | 0 | 0.00 |
| Aguardar volume | queue | serviceId | queue_serviceId_fkey | 13 | 1472 | 0 | 0.00 |
| Rever SET NULL | recurring_package_benefits | serviceId | recurring_package_benefits_serviceId_fkey | 0 | 35 | 0 | 0.00 |
| Rever SET NULL | recurring_package_usages | appointmentId | recurring_package_usages_appointmentId_fkey | 0 | 22 | 0 | 0.00 |
| Aguardar volume | recurring_package_usages | benefitId | recurring_package_usages_benefitId_fkey | 0 | 22 | 0 | 0.00 |
| Rever cascata | referrals | refereeUserId | referrals_refereeUserId_fkey | 0 | 30 | 0 | 0.00 |
| Rever SET NULL | refunds | requestedById | refunds_requestedById_fkey | 0 | 18 | 0 | 0.00 |
| Aguardar volume | retail_sale_refund_lines | productId | retail_sale_refund_lines_productId_fkey | 0 | 7 | 0 | 0.00 |
| Rever SET NULL | retail_sales | appointmentId | retail_sales_appointmentId_fkey | 0 | 15 | 0 | 0.00 |
| Rever SET NULL | retail_sales | queueItemId | retail_sales_queueItemId_fkey | 0 | 15 | 0 | 0.00 |
| Rever SET NULL | review_responses | respondedById | review_responses_respondedById_fkey | 0 | 16 | 0 | 0.00 |
| Rever SET NULL | salon_clients | clientIdentityId | salon_clients_clientIdentityId_fkey | 4 | 6456 | 0 | 0.00 |
| Rever cascata | service_addon_links | addonId | service_addon_links_addonId_fkey | 0 | 5 | 0 | 0.00 |
| Rever SET NULL | services | categoryId | services_categoryId_fkey | 42 | 1633 | 0 | 0.00 |
| Rever SET NULL | showcase_entries | authorizedById | showcase_entries_authorizedById_fkey | 0 | 30 | 0 | 0.00 |
| Rever SET NULL | showcase_entries | serviceId | showcase_entries_serviceId_fkey | 0 | 30 | 0 | 0.00 |
| Rever SET NULL | showcase_entries | staffId | showcase_entries_staffId_fkey | 0 | 30 | 0 | 0.00 |
| Rever cascata | staff_schedules | staffId | staff_schedules_staffId_fkey | 0 | 13 | 0 | 0.00 |
| Rever cascata | staff_services | serviceId | staff_services_serviceId_fkey | 0 | 13 | 0 | 0.00 |
| Rever cascata | staff_services | staffId | staff_services_staffId_fkey | 0 | 13 | 0 | 0.00 |
| Rever SET NULL | staff_time_off | approvedById | staff_time_off_approvedById_fkey | 0 | 19 | 0 | 0.00 |
| Rever cascata | staff_time_off | staffId | staff_time_off_staffId_fkey | 0 | 19 | 0 | 0.00 |
| Aguardar volume | subscriptions | planId | subscriptions_planId_fkey | 1 | 1677 | 0 | 0.00 |
| Rever SET NULL | tasks | completedById | tasks_completedById_fkey | 0 | 42 | 0 | 0.00 |
| Rever SET NULL | visit_tabs | closedById | visit_tabs_closedById_fkey | 0 | 21 | 0 | 0.00 |
| Rever SET NULL | visits | clientId | visits_clientId_fkey | 0 | 11 | 0 | 0.00 |
