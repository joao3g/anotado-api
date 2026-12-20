import { timingSafeEqual } from 'node:crypto';
import { NextFunction, Request, Response } from 'express';
import { billingConfig, isBillingEnabled } from '../utils/billing-config.js';

// The Asaas webhook has no JWT: Asaas is the caller. Every call must carry the asaas-access-token header with the
// authToken configured in the Asaas webhook. Without settings nothing is accepted (an empty token never matches).
// Only the event type is logged on a wrong token, never the body (it has personal data).
export default (req: Request, res: Response, next: NextFunction) => {
    if (!isBillingEnabled()) return res.sendStatus(503);

    const expected = Buffer.from(billingConfig.webhookToken, "utf8");
    const received = Buffer.from(req.get("asaas-access-token") ?? "", "utf8");

    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
        const type = (req.body as { event?: unknown } | undefined)?.event;
        console.warn("[asaasWebhook]: wrong token", typeof type === "string" && /^[A-Z_]{1,60}$/.test(type) ? type : "");
        return res.sendStatus(401);
    }

    next();
}
