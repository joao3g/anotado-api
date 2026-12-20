-- Monthly "Conferir fatura" count for the family plan limits. One row per successful check; no file or invoice data.
-- CreateTable
CREATE TABLE "InvoiceCheckUsage" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InvoiceCheckUsage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "InvoiceCheckUsage_groupId_createdAt_idx" ON "InvoiceCheckUsage"("groupId", "createdAt");

-- AddForeignKey
ALTER TABLE "InvoiceCheckUsage" ADD CONSTRAINT "InvoiceCheckUsage_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoiceCheckUsage" ADD CONSTRAINT "InvoiceCheckUsage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
