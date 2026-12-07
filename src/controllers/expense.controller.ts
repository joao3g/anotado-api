import z from 'zod';
import { Request, Response } from 'express';
import expenseModel from '../models/expense.model.js';
import userModel from '../models/user.model.js';
import expenseService from '../services/expense.service.js';
import expenseSchema from '../schemas/expense.schema.js';

const create = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const parsed = expenseSchema.create.safeParse(req.body);

        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const created = await expenseService.create(req.user.login, parsed.data);
        if (!created) return res.status(404).json({ message: "Category or card not found!" });

        // "YYYY-MM-DD": for CREDIT, the due date of the invoice the purchase went to.
        return res.status(201).json({ dueDate: created.dueDate.toISOString().slice(0, 10) });
    } catch (error) {
        console.error("[createExpense(controller)]: ", error);
        return res.status(500).json({ message: "Failed to create expense!" });
    }
}

const createMany = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const parsed = expenseSchema.createMany.safeParse(req.body);

        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).errors);

        const created = await expenseService.createMany(req.user.login, parsed.data);
        if (!created) return res.status(404).json({ message: "Category or card not found!" });

        return res.sendStatus(201);
    } catch (error) {
        console.error("[createManyExpense(controller)]: ", error);
        return res.status(500).json({ message: "Failed to create expense!" });
    }
}

const getByMonth = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const parsed = expenseSchema.getByMonth.safeParse(req.params);
        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const result = await expenseService.getByMonth(req.user.login, parsed.data);

        return res.status(200).json(result);
    } catch (error) {
        console.error("[getByMonth(controller)]: ", error);
        return res.status(500).json({ message: "Failed to find expenses!" });
    }
}

const getByTitle = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const parsed = expenseSchema.getByTitle.safeParse(req.params);
        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const result = await expenseService.getByTitle(req.user.login, parsed.data);

        return res.status(200).json(result);
    } catch (error) {
        console.error("[getByTitle(controller)]: ", error);
        return res.status(500).json({ message: "Failed to find expenses!" });
    }
}

const getSummarizedByMonth = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const parsed = expenseSchema.getSummarizedByMonth.safeParse(req.params);
        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const result = await expenseService.getSummarizedByMonth(req.user.login, parsed.data);

        return res.status(200).json(result);
    } catch (error) {
        console.error("[getSummarizedByMonth(controller)]: ", error);
        return res.status(500).json({ message: "Failed to find expenses!" });
    }
}

const totalByRange = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const userData = await userModel.getByLogin(req.user.login);
        if (!userData) throw Error("User not found!");
        if (!userData.group?.id) throw Error("User group not found!");

        const parsed = expenseSchema.totalByRange.safeParse(req.body);
        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const result = await expenseModel.getTotalByRange(new Date(parsed.data.startDate), new Date(parsed.data.endDate), userData.group.id);

        return res.status(200).json(result);
    } catch (error) {
        console.error("[totalByRange(controller)]: ", error);
        return res.status(500).json({ message: "Failed to find expenses!" });
    }
}

const update = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const parsed = expenseSchema.update.safeParse(req.body);

        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const result = await expenseService.update(req.user.login, parsed.data);
        if (!result.ok && result.reason === "CARD_REQUIRED") return res.status(400).json({ message: "Card is required for CREDIT!" });
        // Same 404 for "does not exist" and "belongs to another group".
        if (!result.ok) return res.status(404).json({ message: "Expense, category or card not found!" });

        return res.status(200).json(result.data);
    } catch (error) {
        console.error("[updateExpense]: ", error);
        return res.status(500).json({ message: "Failed to update expense!" })
    }
}

const remove = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const parsed = expenseSchema.remove.safeParse(req.params);

        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const removed = await expenseService.remove(req.user.login, parsed.data);
        // Same 404 for "does not exist" and "belongs to another group".
        if (!removed) return res.status(404).json({ message: "Expense not found!" });

        return res.sendStatus(200);
    } catch (error) {
        console.error("[removeExpense]: ", error);
        return res.status(500).json({ message: "Failed to remove expense!" });
    }
}

export default { create, createMany, getByMonth, getByTitle, getSummarizedByMonth, totalByRange, update, remove };