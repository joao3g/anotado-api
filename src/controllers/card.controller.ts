import z from 'zod';
import { Request, Response } from 'express';
import cardService, { CardResult } from '../services/card.service.js';
import cardSchema from '../schemas/card.schema.js';
import { Prisma } from '../generated/prisma/client.js';
import invoiceCheckService, { InvoiceCheckFailure } from '../services/invoice-check.service.js';
import { isInvoiceCheckEnabled } from '../utils/claude-config.js';

// Same 404 for "does not exist" and "belongs to another group": we never reveal other groups' ids.
function sendFailure(res: Response, result: Extract<CardResult<unknown>, { ok: false }>) {
    if (result.reason === "IN_USE") return res.status(409).json({ message: "Card has expenses or recurrences!" });
    return res.status(404).json({ message: "Card not found!" });
}

const create = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const parsed = cardSchema.create.safeParse(req.body);
        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const created = await cardService.create(req.user.login, parsed.data);
        if (!created.ok) return res.status(402).json(created.planLimit);

        return res.status(201).json(created.data);
    } catch (error) {
        console.error("[createCard(controller)]: ", error);
        return res.status(500).json({ message: "Failed to create card!" });
    }
}

const list = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const result = await cardService.list(req.user.login);

        return res.status(200).json(result);
    } catch (error) {
        console.error("[listCards(controller)]: ", error);
        return res.status(500).json({ message: "Failed to find cards!" });
    }
}

const update = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const parsed = cardSchema.update.safeParse(req.body);
        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const result = await cardService.update(req.user.login, parsed.data);
        if (!result.ok) return sendFailure(res, result);

        return res.status(200).json(result.data);
    } catch (error) {
        console.error("[updateCard(controller)]: ", error);
        return res.status(500).json({ message: "Failed to update card!" });
    }
}

const remove = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });

        const parsed = cardSchema.remove.safeParse(req.params);
        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const result = await cardService.remove(req.user.login, parsed.data);
        if (!result.ok) return sendFailure(res, result);

        return res.sendStatus(200);
    } catch (error) {
        // An expense was linked between the usage check and the delete: the database blocks it (ON DELETE RESTRICT).
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
            return res.status(409).json({ message: "Card has expenses or recurrences!" });
        }

        console.error("[removeCard(controller)]: ", error);
        return res.status(500).json({ message: "Failed to remove card!" });
    }
}

// Messages in pt-BR: the modal shows them as they are.
const INVOICE_FAILURE: Record<InvoiceCheckFailure, { status: number, message: string }> = {
    NOT_FOUND: { status: 404, message: "Card not found!" },
    TOO_LARGE: { status: 413, message: "Arquivo grande demais: PDF até 10 MB, CSV até 1 MB, Excel até 2 MB." },
    BAD_FILE: { status: 422, message: "Arquivo inválido: envie o PDF, o CSV ou o Excel (.xlsx) da fatura." },
    TOO_MANY: { status: 429, message: "Você já conferiu muitas faturas na última hora. Tente de novo mais tarde." },
    UNREADABLE: { status: 422, message: "Não consegui ler essa fatura. Tente o PDF original do banco, o CSV ou o Excel." },
    API_ERROR: { status: 503, message: "A leitura de faturas está indisponível agora. Tente de novo em alguns minutos." }
};

// "Conferir fatura": reads the invoice (nothing is saved) and compares it with the card's expenses of that month.
const invoiceCheck = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });
        if (!isInvoiceCheckEnabled()) return res.status(503).json({ message: "A conferência de faturas ainda não está disponível." });

        const params = cardSchema.invoiceCheckParams.safeParse(req.params);
        if (!params.success) return res.status(404).json({ message: "Card not found!" });

        const parsed = cardSchema.invoiceCheck.safeParse(req.body);
        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const result = await invoiceCheckService.check(req.user.login, params.data.id, parsed.data);
        if (!result.ok && result.reason === "PLAN_LIMIT") return res.status(402).json(result.planLimit);
        if (!result.ok) {
            const failure = INVOICE_FAILURE[result.reason];
            return res.status(failure.status).json({ message: failure.message });
        }

        return res.status(200).json(result.data);
    } catch (error) {
        console.error("[invoiceCheck(controller)]: ", error);
        return res.status(500).json({ message: "Failed to check invoice!" });
    }
}

export default { create, list, update, remove, invoiceCheck };
