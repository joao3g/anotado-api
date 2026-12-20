-- Asaas billing: subscription ids on Group, checkouts started by admins, and webhook events already handled.
-- Additive only (no data changed). The Group_plan_consistent CHECK is untouched.
-- CreateEnum
CREATE TYPE "BillingCycle" AS ENUM ('MONTHLY', 'YEARLY');

-- AlterTable
ALTER TABLE "Group" ADD COLUMN     "asaasCustomerId" TEXT,
ADD COLUMN     "asaasSubscriptionId" TEXT,
ADD COLUMN     "billingCycle" "BillingCycle";

-- CreateTable
CREATE TABLE "BillingCheckout" (
    "id" TEXT NOT NULL,
    "asaasCheckoutId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "cycle" "BillingCycle" NOT NULL,
    "value" DECIMAL(10,2) NOT NULL,
    "paidAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BillingCheckout_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BillingEvent" (
    "id" TEXT NOT NULL,
    "asaasEventId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "groupId" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BillingEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BillingCheckout_asaasCheckoutId_key" ON "BillingCheckout"("asaasCheckoutId");

-- CreateIndex
CREATE INDEX "BillingCheckout_groupId_createdAt_idx" ON "BillingCheckout"("groupId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "BillingEvent_asaasEventId_key" ON "BillingEvent"("asaasEventId");

-- CreateIndex
CREATE UNIQUE INDEX "Group_asaasSubscriptionId_key" ON "Group"("asaasSubscriptionId");

-- AddForeignKey
ALTER TABLE "BillingCheckout" ADD CONSTRAINT "BillingCheckout_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE CASCADE ON UPDATE CASCADE;
