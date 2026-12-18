-- Escopo explícito. Sessões e tabelas com registros globais (salão nulo)
-- precisam de regras próprias. Jobs sem contexto mantêm o comportamento global.
DO $$
DECLARE
  t text;
  client_role text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'activation_metrics', 'admin_plan_grants', 'ai_conversations', 'ai_intent_logs',
    'appointment_policies', 'appointment_product_reservations', 'appointment_series',
    'barbershop_onboardings', 'barbershop_page_themes', 'care_instruction_templates',
    'client_care_instructions', 'client_reviews', 'client_salon_links', 'commission_entries',
    'copilot_suggestions', 'corporate_subscriptions', 'custom_forms', 'daily_closeouts',
    'daily_weather_logs', 'dismissed_recommendations', 'equipment', 'equipment_movements',
    'equipment_needs', 'financial_correction_logs', 'fiscal_configs', 'form_responses',
    'integrations', 'nfe_records', 'nps_responses', 'nps_surveys', 'owner_invites',
    'post_media', 'pricing_rules', 'profit_entries', 'profit_settings', 'purchase_orders',
    'quality_audits', 'quality_protocols', 'review_invitations', 'salon_reputation',
    'showcase_entries', 'showcase_events', 'staff_schedules', 'staff_services',
    'staff_time_off', 'visit_tabs', 'visits'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    -- USING também é aplicado às escritas quando WITH CHECK é omitido.
    EXECUTE format($policy$
      CREATE POLICY tenant_isolation ON public.%I USING (
        COALESCE(current_setting('app.current_barbershop_id', true), '') = ''
        OR "barbershopId" = NULLIF(current_setting('app.current_barbershop_id', true), '')::uuid
      )
    $policy$, t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', t);
    FOR client_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', t, client_role);
    END LOOP;
  END LOOP;
END $$;
