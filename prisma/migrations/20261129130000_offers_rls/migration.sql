-- ─── RLS das tabelas de Combos e Promoções ─────────────────────────────────
-- Complementa `20261129120000_add_combos_promotions_pricing` (que criou
-- `appointment_items` e estendeu `vouchers`/`service_combos` sem RLS).
--
-- Padrão do repo (`tenant_isolation` + `FORCE`), idêntico ao de `appointments`
-- (`20260827190000_fix_rls_unset_guc`):
--   · GUC vazio ('') → libera (conexão interna: login, público, crons,
--     MASTER_ADMIN — por design);
--   · GUC preenchido → só as linhas do salão ativo;
--   · `NULLIF` evita o cast de ''::uuid quando os dois ramos do OR são
--     avaliados;
--   · sem `WITH CHECK` explícito → o Postgres reusa o `USING`.
--
-- Tabelas com `barbershopId` direto:
--   · service_combos, appointment_items, vouchers
-- Tabelas sem `barbershopId` (tenant por FK em cadeia):
--   · combo_items     → EXISTS em service_combos
--   · voucher_usages  → EXISTS em vouchers
--
-- A migration é ADITIVA: só habilita RLS e cria policies (nenhum DROP,
-- nenhuma mudança de tipo de coluna, nenhum backfill).
DO $$
DECLARE
  t TEXT;
BEGIN
  -- ─── Tabelas com "barbershopId" direto ────────────────────────────────────
  FOREACH t IN ARRAY ARRAY['service_combos','appointment_items','vouchers'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    IF NOT (EXISTS (
      SELECT 1 FROM pg_policies WHERE tablename = t AND policyname = 'tenant_isolation'
    )) THEN
      EXECUTE format(
        'CREATE POLICY "tenant_isolation" ON %I USING (COALESCE(current_setting(''app.current_barbershop_id'', true), '''') = '''' OR "barbershopId" = NULLIF(current_setting(''app.current_barbershop_id'', true), '''')::uuid)',
        t
      );
    END IF;
  END LOOP;

  -- ─── combo_items (tenant via service_combos) ─────────────────────────────
  EXECUTE 'ALTER TABLE combo_items ENABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE combo_items FORCE ROW LEVEL SECURITY';
  IF NOT (EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'combo_items' AND policyname = 'tenant_isolation'
  )) THEN
    EXECUTE 'CREATE POLICY "tenant_isolation" ON combo_items USING (COALESCE(current_setting(''app.current_barbershop_id'', true), '''') = '''' OR EXISTS (SELECT 1 FROM public.service_combos sc WHERE sc.id = combo_items."comboId" AND sc."barbershopId" = NULLIF(current_setting(''app.current_barbershop_id'', true), '''')::uuid))';
  END IF;

  -- ─── voucher_usages (tenant via vouchers) ────────────────────────────────
  EXECUTE 'ALTER TABLE voucher_usages ENABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE voucher_usages FORCE ROW LEVEL SECURITY';
  IF NOT (EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'voucher_usages' AND policyname = 'tenant_isolation'
  )) THEN
    EXECUTE 'CREATE POLICY "tenant_isolation" ON voucher_usages USING (COALESCE(current_setting(''app.current_barbershop_id'', true), '''') = '''' OR EXISTS (SELECT 1 FROM public.vouchers v WHERE v.id = voucher_usages."voucherId" AND v."barbershopId" = NULLIF(current_setting(''app.current_barbershop_id'', true), '''')::uuid))';
  END IF;
END $$;

-- ─── Grants: acesso exclusivo via Fastify (papel restrito) ─────────────────
-- Remove grants diretos; a API conecta com o papel `agendai` (superuser/
-- BYPASSRLS em dev) e o isolamento real é o `where` da aplicação + RLS em
-- produção com papel não-bypass.
REVOKE ALL ON "service_combos", "combo_items", "appointment_items", "vouchers", "voucher_usages" FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON "service_combos", "combo_items", "appointment_items", "vouchers", "voucher_usages" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON "service_combos", "combo_items", "appointment_items", "vouchers", "voucher_usages" FROM authenticated;
  END IF;
END $$;
