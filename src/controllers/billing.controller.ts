import z from 'zod';
import { Request, Response } from 'express';
import billingSchema from '../schemas/billing.schema.js';
import billingService from '../services/billing.service.js';
import { isBillingEnabled } from '../utils/billing-config.js';

const DISABLED = { code: "BILLING_DISABLED", message: "Pagamentos indisponíveis no momento." };

// POST /billing/checkout (admin): the Asaas payment page for Premium. The app sends the user to `url`.
const checkout = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });
        if (!isBillingEnabled()) return res.status(503).json(DISABLED);

        const parsed = billingSchema.checkout.safeParse(req.body);
        if (!parsed.success) return res.status(400).json(z.treeifyError(parsed.error).properties);

        const result = await billingService.createCheckout(req.user.login, parsed.data.cycle);

        switch (result.status) {
            case "OK": return res.status(200).json({ url: result.url });
            case "FOUNDER": return res.status(409).json({ code: "FOUNDER", message: "Sua família é fundadora: o Premium já é de vocês para sempre." });
            case "ALREADY_SUBSCRIBED": return res.status(409).json({ code: "ALREADY_SUBSCRIBED", message: "Sua família já tem uma assinatura ativa." });
            case "PAYMENT_PENDING": return res.status(409).json({ code: "PAYMENT_PENDING", message: "Já existe um pagamento em análise. Aguarde a confirmação." });
            case "TOO_MANY": return res.status(429).json({ message: "Muitas tentativas. Tente de novo mais tarde." });
            case "ASAAS_FAILED": return res.status(502).json({ message: "Não foi possível abrir o pagamento. Tente de novo." });
        }
    } catch (error) {
        console.error("[billingCheckout]: ", error);
        return res.status(500).json({ message: "Failed to start the payment!" });
    }
}

// POST /billing/cancel (admin): stops the subscription; Premium lasts until premiumUntil.
const cancel = async (req: Request, res: Response) => {
    try {
        if (!req.user) return res.status(401).json({ message: "Authentication failed!" });
        if (!isBillingEnabled()) return res.status(503).json(DISABLED);

        const result = await billingService.cancel(req.user.login);

        switch (result.status) {
            case "OK": return res.status(200).json({ premiumUntil: result.premiumUntil });
            case "NO_SUBSCRIPTION": return res.status(409).json({ code: "NO_SUBSCRIPTION", message: "Sua família não tem assinatura ativa." });
            case "ASAAS_FAILED": return res.status(502).json({ message: "Não foi possível cancelar agora. Tente de novo." });
        }
    } catch (error) {
        console.error("[billingCancel]: ", error);
        return res.status(500).json({ message: "Failed to cancel the subscription!" });
    }
}

// POST /billing/asaas/webhook (Asaas, token checked by asaas-token.middleware). 200 for handled, duplicate, unknown
// and unreadable events, so Asaas does not pause its queue. 500 only when saving failed: nothing was saved, so
// Asaas' retry is handled again. Errors are logged without the payload.
const webhook = async (req: Request, res: Response) => {
    const parsed = billingSchema.webhook.safeParse(req.body);
    if (!parsed.success) {
        console.warn("[asaasWebhook]: unreadable event, ignored");
        return res.sendStatus(200);
    }

    try {
        await billingService.handleWebhook(parsed.data);
        return res.sendStatus(200);
    } catch (error) {
        console.error(`[asaasWebhook]: ${parsed.data.event} ${parsed.data.id} failed`, error instanceof Error ? error.message.slice(0, 300) : "unknown error");
        return res.sendStatus(500);
    }
}

export default { checkout, cancel, webhook };
