-- Family plan (FREE / PREMIUM). Adds columns, marks every family that exists now as a founder, and adds a consistency rule.

-- CreateEnum
CREATE TYPE "GroupPlan" AS ENUM ('FREE', 'PREMIUM');

-- CreateEnum
CREATE TYPE "PlanSource" AS ENUM ('FOUNDER', 'PAID');

-- AlterTable
ALTER TABLE "Group" ADD COLUMN     "plan" "GroupPlan" NOT NULL DEFAULT 'FREE',
ADD COLUMN     "planSource" "PlanSource",
ADD COLUMN     "premiumUntil" DATE;

-- Data: families created before paid plans keep Premium forever (FOUNDER, premiumUntil NULL).
-- Families created after this migration start FREE through the column default.
UPDATE "Group" SET "plan" = 'PREMIUM', "planSource" = 'FOUNDER';

-- Rule the database enforces (Prisma does not model CHECK constraints, so it lives only here).
-- FREE: no source and no end date. FOUNDER: Premium forever, never an end date.
-- PAID: always has an end date, so a paid plan can never last forever by mistake.
ALTER TABLE "Group" ADD CONSTRAINT "Group_plan_consistent" CHECK (
    ("plan" = 'FREE' AND "planSource" IS NULL AND "premiumUntil" IS NULL)
    OR ("plan" = 'PREMIUM' AND "planSource" IS NOT DISTINCT FROM 'FOUNDER' AND "premiumUntil" IS NULL)
    OR ("plan" = 'PREMIUM' AND "planSource" IS NOT DISTINCT FROM 'PAID' AND "premiumUntil" IS NOT NULL)
);
