import { z } from 'zod';
import { BillingCycle } from '../generated/prisma/enums.js';

const checkout = z.object({
    cycle: z.enum(BillingCycle)
});

// Asaas adds new fields over time and some come as null, so the webhook is read leniently: a field with an
// unexpected type becomes null instead of failing the whole event. Only what we use is kept (the rest is dropped).
const text = z.unknown().transform(value => typeof value === "string" && value.length > 0 && value.length <= 200 ? value : null);
const lenientObject = <T extends z.ZodRawShape>(shape: T) => z.object(shape).nullish().catch(null);

const webhook = z.object({
    id: z.string().min(1).max(200),
    event: z.string().min(1).max(100),
    checkout: lenientObject({ id: text, customer: text }),
    subscription: lenientObject({ id: text, customer: text, cycle: text, checkoutSession: text, externalReference: text }),
    payment: lenientObject({
        id: text, subscription: text, customer: text, dueDate: text, checkoutSession: text, externalReference: text,
        value: z.unknown() // A JSON number; compared in cents by amountMatchesPrice
    })
});

export type AsaasWebhookEvent = z.infer<typeof webhook>;

export default { checkout, webhook };
