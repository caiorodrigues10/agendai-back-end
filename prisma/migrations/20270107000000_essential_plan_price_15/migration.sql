-- Plano Essencial: R$ 14 -> R$ 15 (anual: 10 meses). Limpa o produto em cache no AbacatePay.
UPDATE plans SET price = 15.0, "abacateProductId" = NULL, "updatedAt" = NOW() WHERE name = 'Essencial';
UPDATE plans SET price = 150.0, "abacateProductId" = NULL, "updatedAt" = NOW() WHERE name = 'Essencial Anual';
