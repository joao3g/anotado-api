import 'dotenv/config';
import z from 'zod';
import incomeModel from '../models/income.model.js';
import groupModel from '../models/group.model.js';
import userModel from '../models/user.model.js';
import incomeSchema from '../schemas/income.schema.js';
import expenseModel from '../models/expense.model.js';
import recurrenceService from './recurrence.service.js';
import { CARRYOVER_START, calculateCarryover, monthKey } from '../utils/carryover.js';
import { endOfMonth } from '../utils/date.js';

const create = async (userLogin: string, data: z.infer<typeof incomeSchema.create>) => {
    try {
        const userData = await userModel.getByLogin(userLogin);
        if (!userData) throw Error("User not found!");
        if (!userData.group?.id) throw Error("User group not found!");
    
        await incomeModel.create({
            ...data,
            date: new Date(data.date),
            user: { connect: { login: userLogin } },
            group: { connect: { id: userData.group.id } }
        });
    } catch (error) {
        console.error("[createIncome(service)]: ", error);
        throw error;
    }
}

// Copies incomes of the family into another month. The copies belong to who asked for them.
const duplicate = async (userLogin: string, data: z.infer<typeof incomeSchema.duplicate>) => {
    try {
        const userData = await userModel.getByLogin(userLogin);
        if (!userData) throw Error("User not found!");
        if (!userData.group?.id) throw Error("User group not found!");
        const groupId = userData.group.id;

        const date = new Date(data.date);
        date.setUTCDate(1); // Income dates are always the 1st of the month

        // Checked here too: someone else in the family may have added an income after the screen was loaded.
        if (data.onlyIfEmpty && (await incomeModel.getByDate(date, groupId)).length) return "MONTH_NOT_EMPTY";

        const originals = await incomeModel.getManyByIdInGroup(data.ids, groupId);
        if (originals.length !== data.ids.length) return "NOT_FOUND";

        await incomeModel.createMany(originals.map(income => ({ ...income, date, userId: userData.id, groupId })));

        return "OK";
    } catch (error) {
        console.error("[duplicateIncome(service)]: ", error);
        throw error;
    }
}

// Carryover ("saldo anterior") into the month of `date`, worked out from the real data on every call (nothing is stored).
// Live: while the previous month is still open, the value follows its current incomes and expenses.
const getCarryover = async (userLogin: string, data: z.infer<typeof incomeSchema.getByDate>) => {
    try {
        const userData = await userModel.getByLogin(userLogin);
        if (!userData) throw Error("User not found!");
        if (!userData.group?.id) throw Error("User group not found!");
        const groupId = userData.group.id;

        const date = new Date(data.date);
        const monthStart = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));

        // Months up to the start never get a carryover.
        if (monthStart <= CARRYOVER_START) return { carryover: "0.00", previousCarryover: "0.00" };

        // Never-ending recurrences: their installments are created on demand. Create them up to the previous month,
        // or months nobody opened would miss expenses and the carryover would come out too high.
        const previousMonthStart = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() - 1, 1));
        await recurrenceService.ensureGeneratedForMonth(groupId, endOfMonth(previousMonthStart));

        const [incomeRows, expenseRows] = await Promise.all([
            incomeModel.getMonthlyTotals(groupId, CARRYOVER_START, monthStart),
            expenseModel.getMonthlyTotals(groupId, CARRYOVER_START, monthStart)
        ]);

        const incomeTotals = new Map(incomeRows.filter(row => row._sum.amount).map(row => [monthKey(row.date), row._sum.amount!]));
        const expenseTotals = new Map(expenseRows.map(row => [row.month, row.total]));

        const { carryover, previousCarryover } = calculateCarryover(monthStart, incomeTotals, expenseTotals);

        // Money travels as a string with 2 decimals.
        return { carryover: carryover.toFixed(2), previousCarryover: previousCarryover.toFixed(2) };
    } catch (error) {
        console.error("[getCarryover(service)]: ", error);
        throw error;
    }
}

export default { create, duplicate, getCarryover };