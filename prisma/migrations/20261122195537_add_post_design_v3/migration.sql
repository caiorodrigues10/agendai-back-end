-- AlterTable
ALTER TABLE "feed_posts" ADD COLUMN     "designKey" VARCHAR(64),
ADD COLUMN     "designOverrides" JSONB,
ADD COLUMN     "designVersion" INTEGER;
