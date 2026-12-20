import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from '../generated/prisma/client.js';
import { lockGroup } from './group.model.js';

const adapter = new PrismaPg({ connectionString: process.env["DATABASE_URL"] });
const prisma = new PrismaClient({ adapter });

// "Conferir fatura" uses of the family since `since` (start of the Brazil month).
const countSince = async (groupId: string, since: Date) => {
    return await prisma.invoiceCheckUsage.count({ where: { groupId, createdAt: { gte: since } } });
}

// Takes one use of the monthly allowance before the invoice is read. Returns the row id, or null when the family
// already used `limit` this month. Count and insert run inside the group lock, so two members at once cannot
// both take the last use. The caller releases it when the read fails, so only successful checks stay counted.
const reserve = async (groupId: string, userId: string, limit: number, since: Date) => {
    return await prisma.$transaction(async tx => {
        await lockGroup(tx, groupId);

        if (await tx.invoiceCheckUsage.count({ where: { groupId, createdAt: { gte: since } } }) >= limit) return null;

        // createdAt set here (UTC) like the `since` it is compared with, never from the database session time zone.
        const usage = await tx.invoiceCheckUsage.create({ data: { groupId, userId, createdAt: new Date() }, select: { id: true } });
        return usage.id;
    });
}

// Gives a use back after a failed read. Scoped by group too.
const release = async (id: string, groupId: string) => {
    await prisma.invoiceCheckUsage.deleteMany({ where: { id, groupId } });
}

export default { countSince, reserve, release };
