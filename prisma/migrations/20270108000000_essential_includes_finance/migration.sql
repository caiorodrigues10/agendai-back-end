-- Essencial passa a incluir relatórios, financeiro e lucro (textos dos planos).
UPDATE plans SET description = 'Fila, agenda e equipe ilimitada. Com relatórios, financeiro e lucro.',
  features = array_replace(features, 'Sem dashboard de relatórios/financeiro', 'Relatórios, financeiro e lucro'), "updatedAt" = NOW()
  WHERE name = 'Essencial';
UPDATE plans SET description = 'Acesso completo: tudo do Essencial + produtos, notas fiscais e promoções.',
  features = ARRAY['Tudo do Essencial','Produtos e estoque','Notas fiscais','Promoções','Equipamentos e várias unidades','Funcionários ilimitados','Suporte prioritário']::text[], "updatedAt" = NOW()
  WHERE name = 'Pro';
UPDATE plans SET features = array_replace(features, 'Dashboard + financeiro', 'Todos os recursos'), "updatedAt" = NOW()
  WHERE name = 'Pro Anual';
