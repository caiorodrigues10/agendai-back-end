ALTER TYPE "ProductReservationStatus" ADD VALUE IF NOT EXISTS 'EXPIRED';

ALTER TABLE "product_reservations" ADD COLUMN IF NOT EXISTS "reminderSentAt" TIMESTAMP(3);
