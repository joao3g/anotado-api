import z from 'zod';
import { Request, Response } from 'express';
import incomeModel from '../models/income.model.js';
import userModel from '../models/user.model.js';
import incomeSchema from '../schemas/income.schema.js';
import incomeService from '../services/income.service.js';

async function getGroupId(userLogin: string) {
    const userData = await userModel.getByLogin(userLogin);
    if (!userData) throw Error("User not found!");
    if (!userData.group?.id) throw Error("User group not found!");

    return { userId: userData.id, groupId: userData.group.id };
}

const create = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const parsed = incomeSchema.create.safeParse(req.body);

        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        await incomeService.create(req.user.login, parsed.data);

        return res.sendStatus(201);
    } catch (error) {
        console.error("[createIncome]: ", error);
        return res.status(500).json({ message: "Failed to create income!" })
    }
}

const duplicate = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const parsed = incomeSchema.duplicate.safeParse(req.body);

        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const status = await incomeService.duplicate(req.user.login, parsed.data);

        if (status === "MONTH_NOT_EMPTY") return res.status(409).json({ code: "MONTH_NOT_EMPTY", message: "Este mês já tem entradas." });
        // Same 404 for "does not exist" and "belongs to another group".
        if (status === "NOT_FOUND") return res.status(404).json({ message: "Income not found!" });

        return res.sendStatus(201);
    } catch (error) {
        console.error("[duplicateIncome]: ", error);
        return res.status(500).json({ message: "Failed to duplicate income!" })
    }
}

const getById = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const parsed = incomeSchema.getById.safeParse(req.params);

        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const { id } = parsed.data;
        const { groupId } = await getGroupId(req.user.login);

        const result = await incomeModel.getByIdInGroup(id, groupId);
        // Same 404 for "does not exist" and "belongs to another group".
        if (!result) return res.status(404).json({ message: "Income not found!" });

        return res.status(200).json(result);
    } catch (error) {
        console.error("[getById(controller)]: ", error);
        return res.status(500).json({ message: "Failed to find income!" })
    }
}

const getByUser = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const parsed = incomeSchema.getByUser.safeParse(req.params);

        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const { id } = parsed.data;
        const { userId, groupId } = await getGroupId(req.user.login);

        // Scoped by group: a user id from another group returns an empty list.
        const result = await incomeModel.getByUser(id || userId, groupId);

        return res.status(200).json(result);
    } catch (error) {
        console.error("[getByUser(controller)]: ", error);
        return res.status(500).json({ message: "Failed to find income!" })
    }
}

const getByGroup = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const parsed = incomeSchema.getByUser.safeParse(req.params);

        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const { id } = parsed.data;
        const { groupId } = await getGroupId(req.user.login);

        // Only the user's own group can be read.
        if (id && id !== groupId) return res.status(404).json({ message: "Group not found!" });

        const result = await incomeModel.getByGroup(groupId);

        return res.status(200).json(result);
    } catch (error) {
        console.error("[getByGroup(controller)]: ", error);
        return res.status(500).json({ message: "Failed to find income!" })
    }
}

const getByMonth = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const parsed = incomeSchema.getByDate.safeParse(req.params);

        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const userData = await userModel.getByLogin(req.user.login);
        if (!userData) throw Error("User not found!");
        if (!userData.group?.id) throw Error("User group not found!");

        const { date } = parsed.data;

        const result = await incomeModel.getByDate(new Date(date), userData.group.id);

        return res.status(200).json(result);
    } catch (error) {
        console.error("[getByDate(controller)]: ", error);
        return res.status(500).json({ message: "Failed to find income!" })
    }
}

// Carryover ("saldo anterior") into the month of :date. Money as strings.
const getCarryover = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const parsed = incomeSchema.getByDate.safeParse(req.params);

        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const result = await incomeService.getCarryover(req.user.login, parsed.data);

        return res.status(200).json(result);
    } catch (error) {
        console.error("[getCarryover(controller)]: ", error);
        return res.status(500).json({ message: "Failed to calculate carryover!" })
    }
}

const totalByRange = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const userData = await userModel.getByLogin(req.user.login);
        if (!userData) throw Error("User not found!");
        if (!userData.group?.id) throw Error("User group not found!");

        const parsed = incomeSchema.totalByRange.safeParse(req.body);
        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const result = await incomeModel.getTotalByRange(new Date(parsed.data.startDate), new Date(parsed.data.endDate), userData.group.id);

        return res.status(200).json(result);
    } catch (error) {
        console.error("[totalByRange(controller)]: ", error);
        return res.status(500).json({ message: "Failed to find expenses!" })
    }
}

const update = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const parsed = incomeSchema.update.safeParse(req.body);

        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const { groupId } = await getGroupId(req.user.login);
        const currentIncome = await incomeModel.getByIdInGroup(parsed.data.id, groupId);
        // Same 404 for "does not exist" and "belongs to another group".
        if (!currentIncome) return res.status(404).json({ message: "Income not found!" });

        // `??` (not `||`): only a field that was NOT sent keeps its current value.
        // Empty title and amount <= 0 are rejected by the Zod schema.
        const toUpdate = {
            id: currentIncome.id,
            title: parsed.data.title ?? currentIncome.title,
            amount: parsed.data.amount ?? currentIncome.amount,
            date: parsed.data.date ?? currentIncome.date,
            group: { connect: { id: currentIncome.group.id } },
            user: { connect: { id: currentIncome.user.id } },
        };

        if (parsed.data.date) toUpdate.date = new Date(parsed.data.date);
        await incomeModel.update(parsed.data.id, toUpdate);

        return res.sendStatus(200);
    } catch (error) {
        console.error("[updateIncome]: ", error);
        return res.status(500).json({ message: "Failed to update income!" })
    }
}

const remove = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const parsed = incomeSchema.remove.safeParse(req.params);

        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const { id } = parsed.data;
        const { groupId } = await getGroupId(req.user.login);

        const removedCount = await incomeModel.remove(id, groupId);
        // Same 404 for "does not exist" and "belongs to another group".
        if (!removedCount) return res.status(404).json({ message: "Income not found!" });

        return res.sendStatus(200);
    } catch (error) {
        console.error("[removeIncome]: ", error);
        return res.status(500).json({ message: "Failed to remove income!" })
    }
}

export default { create, duplicate, getById, getByMonth, getCarryover, getByGroup, getByUser, totalByRange, update, remove };