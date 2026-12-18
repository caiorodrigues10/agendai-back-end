-- Sem BEGIN para permitir construção concorrente em tabelas ativas.
CREATE INDEX CONCURRENTLY "users_barbershopId_idx" ON "users"("barbershopId");
