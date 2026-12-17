CREATE INDEX CONCURRENTLY "appointments_shop_status_date_idx"
  ON "appointments" ("barbershopId", "status", "date");
