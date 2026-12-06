import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, Prisma } from '../generated/prisma/client.js';

const adapter = new PrismaPg({ connectionString: process.env["DATABASE_URL"] });
const prisma = new PrismaClient({ adapter });

const expenseSelect = {
    id: true,
    title: true,
    description: true,
    amount: true,
    transactionDate: true,
    dueDate: true,
    paymentMethod: true,
    category: true,
    card: { select: { id: true, title: true, lastFourDigits: true, color: true, closingDay: true, dueDay: true } },
    recurrenceId: true,
    installmentNumber: true,
    recurrence: { select: { totalInstallments: true } }, // For the "3/10" label in the UI
    createdAt: true
}

const create = async (data: Prisma.ExpenseCreateInput) => {
    return await prisma.expense.create({ data });
}

const createMany = async (data: Prisma.ExpenseCreateManyInput[]) => {
    return await prisma.expense.createMany({ data });
}

// Always scoped by group: an id from the client alone is never trusted.
const getByIdInGroup = async (id: string, groupId: string) => {
    return await prisma.expense.findFirst({
        where: { id, groupId }
    });
}

const getByRangeAndTitle = async (startDate: Date, endDate: Date, groupId?: string, title?: string) => {
    return await prisma.expense.findMany({
        where: { title, dueDate: { gte: startDate, lte: endDate }, groupId },
        select: expenseSelect
    });
}

const getByTitle = async (title: string, groupId: string) => {
    return await prisma.expense.findMany({
        where: { title, groupId },
        select: expenseSelect
    });
}

const getSummarizedByRange = async (startDate: Date, endDate: Date, groupId?: string) => {
    const summarizedByTitle = await prisma.expense.groupBy({
        where: {
            groupId,
            dueDate: { gte: startDate, lte: endDate },
        },
        by: ["title"],
        _sum: {
            amount: true
        }
    });

    const summarizedByCategory = await prisma.expense.groupBy({
        where: {
            groupId,
            dueDate: { gte: startDate, lte: endDate },
        },
        by: ["categoryId"],
        _sum: {
            amount: true
        }
    });

    const summarizedByPaymentMethod = await prisma.expense.groupBy({
        where: {
            groupId,
            dueDate: { gte: startDate, lte: endDate },
        },
        by: ["paymentMethod"],
        _sum: {
            amount: true
        }
    });

    return {
        summarizedByTitle,
        summarizedByCategory: await Promise.all(summarizedByCategory.map(async item => {
            // categoryId is null for expenses whose category was deleted. The UI shows them as "Sem categoria".
            if (!item.categoryId) return { ...item, categoryTitle: null, categoryColor: null };

            const categoryItem = await prisma.category.findUnique({ where: { id: item.categoryId } });
            return { ...item, categoryTitle: categoryItem?.title ?? null, categoryColor: categoryItem?.color ?? null };
        })),
        summarizedByPaymentMethod
    }
}

const update = async (id: string, data: Prisma.ExpenseUpdateInput) => {
    return await prisma.expense.update({
        where: { id },
        data
    });
}

const getTotalByRange = async (startDate: Date, endDate: Date, groupId?: string) => {
    return await prisma.expense.aggregate({
        where: { groupId, dueDate: { gte: startDate, lte: endDate } },
        _sum: { amount: true }
    });
}

// Expense total per month (by dueDate) for dueDate in [startDate, endDate). One row per month that has expenses.
// month is "YYYY-MM". The sum stays a Decimal: no float math. Parameters are bound by $queryRaw (no SQL injection).
const getMonthlyTotals = async (groupId: string, startDate: Date, endDate: Date) => {
    return await prisma.$queryRaw<{ month: string, total: Prisma.Decimal }[]>`
        SELECT to_char(date_trunc('month', "dueDate"), 'YYYY-MM') AS "month", SUM("amount") AS "total"
        FROM "Expense"
        WHERE "groupId" = ${groupId} AND "dueDate" >= ${startDate} AND "dueDate" < ${endDate}
        GROUP BY 1`;
}

// Expenses of one card with dueDate in [startDate, endDate) (one invoice). Scoped by group.
const getByCardAndDueRange = async (groupId: string, cardId: string, startDate: Date, endDate: Date) => {
    return await prisma.expense.findMany({
        where: { groupId, cardId, paymentMethod: "CREDIT", dueDate: { gte: startDate, lt: endDate } },
        select: { id: true, title: true, amount: true, transactionDate: true, dueDate: true, installmentNumber: true, recurrenceId: true },
        orderBy: { transactionDate: "asc" }
    });
}

// deleteMany with groupId: deletes nothing if the expense belongs to another group. Returns how many were deleted.
const remove = async (id: string, groupId: string) => {
    const result = await prisma.expense.deleteMany({
        where: { id, groupId }
    });

    return result.count;
}

// How many expenses per category since a date (most used categories first in the WhatsApp list).
const countByCategorySince = async (groupId: string, since: Date) => {
    return await prisma.expense.groupBy({
        where: { groupId, createdAt: { gte: since }, categoryId: { not: null } },
        by: ["categoryId"],
        _count: { _all: true }
    });
}

export default { create, createMany, getByRangeAndTitle, getByTitle, getSummarizedByRange, getByIdInGroup, getTotalByRange, getMonthlyTotals, getByCardAndDueRange, update, remove, countByCategorySince };
