import { Request, Response } from 'express';
import healthService from '../services/health.service.js';

// Never puts error text in the answer.
const check = async (_req: Request, res: Response) => {
    try {
        const up = await healthService.isDatabaseUp();
        res.set("Cache-Control", "no-store");
        if (up) return res.status(200).json({ status: "ok" });
        return res.status(503).json({ status: "error" });
    } catch (error) {
        console.error("[healthCheck]: ", error);
        return res.status(500).json({ status: "error" });
    }
}

export default { check };
