// Family plans (Grátis / Premium): limits and the plan that counts today. No database access here.
import { BillingCycle, GroupPlan, PlanSource } from '../generated/prisma/enums.js';
import { addMonthsClamped, todayInBrazil } from './date.js';

export type PlanTier = "FREE" | "PREMIUM";
export type PlanResource = "MEMBERS" | "CARDS" | "RECURRENCES" | "INVOICE_CHECKS";

// The only place with the numbers. null = unlimited. invoiceChecks is per family per Brazil calendar month.
// Expenses, incomes, categories, the dashboard and the bots are never limited.
export const PLAN_LIMITS = {
    FREE: { members: 2, cards: 2, recurrences: 5, invoiceChecks: 1 },
    PREMIUM: { members: null, cards: null, recurrences: null, invoiceChecks: 15 }
} as const satisfies Record<PlanTier, Record<"members" | "cards" | "recurrences" | "invoiceChecks", number | null>>;

// Premium price per family, as strings (money rule). Checked against every Asaas payment before it extends Premium.
export const PLAN_PRICES = { MONTHLY: "9.90", YEARLY: "99.00" } as const satisfies Record<BillingCycle, string>;

// Days of Premium after the paid period, so a renewal charged on its due date (or a day late) never drops a paying family.
export const BILLING_GRACE_DAYS = 3;

export type PlanLimits = { members: number | null, cards: number | null, recurrences: number | null, invoiceChecks: number | null };

export type EffectivePlan = {
    tier: PlanTier
    source: PlanSource | null // Kept when a PAID plan has ended (tier FREE), so the app can say when it ended
    premiumUntil: string | null // YYYY-MM-DD, last Premium day (Brazil date)
};

// The 402 body sent when creating something above the plan limit.
export type PlanLimitHit = { code: "PLAN_LIMIT", resource: PlanResource, message: string };

// @db.Date values come back as UTC midnight, so the UTC date is the stored day (no time zone shift).
const toIsoDate = (date: Date) => date.toISOString().slice(0, 10);

// The plan that counts today, computed at read time (no cron):
// FOUNDER = Premium forever; PAID = Premium while premiumUntil >= today in Brazil, FREE after it.
// Anything inconsistent (blocked by the CHECK constraint anyway) counts as FREE, never as unlimited by mistake.
export function getEffectivePlan(group: { plan: GroupPlan, planSource: PlanSource | null, premiumUntil: Date | null }): EffectivePlan {
    const premiumUntil = group.premiumUntil ? toIsoDate(group.premiumUntil) : null;

    if (group.plan === "PREMIUM" && group.planSource === "FOUNDER") return { tier: "PREMIUM", source: "FOUNDER", premiumUntil: null };

    if (group.plan === "PREMIUM" && group.planSource === "PAID" && premiumUntil) {
        // Both are YYYY-MM-DD, so string order is date order.
        const tier = premiumUntil >= toIsoDate(todayInBrazil()) ? "PREMIUM" : "FREE";
        return { tier, source: "PAID", premiumUntil };
    }

    return { tier: "FREE", source: null, premiumUntil: null };
}

export function getPlanLimits(tier: PlanTier): PlanLimits {
    return { ...PLAN_LIMITS[tier] };
}

// Short pt-BR messages: the app shows them as they are.
export function planLimitHit(resource: PlanResource, tier: PlanTier, limit: number): PlanLimitHit {
    const messages: Record<PlanResource, string> = {
        MEMBERS: `Esta família está cheia. O plano Grátis permite até ${limit} pessoas.`,
        CARDS: `O plano Grátis permite até ${limit} cartões. Para cadastrar mais, assine o Premium.`,
        RECURRENCES: `O plano Grátis permite até ${limit} recorrências ativas. Para criar mais, assine o Premium.`,
        INVOICE_CHECKS: tier === "FREE"
            ? `O plano Grátis permite conferir ${limit} fatura por mês. Para conferir mais, assine o Premium.`
            : `Sua família já conferiu ${limit} faturas este mês. Você poderá conferir de novo no dia 1º.`
    };

    return { code: "PLAN_LIMIT", resource, message: messages[resource] };
}

// "9.90" / "99" -> integer cents. null when it is not a plain amount with up to 2 decimals.
export function priceToCents(price: string): number | null {
    const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(price);
    if (!match) return null;

    return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

// Asaas sends `value` as a JSON number (9.9), so it is compared in integer cents, never with float equality.
// A number with more than 2 decimals (9.904) does not match.
export function amountMatchesPrice(value: unknown, price: string): boolean {
    const expected = priceToCents(price);
    if (expected === null) return false;

    if (typeof value === "number") {
        if (!Number.isFinite(value) || value < 0) return false;
        const cents = Math.round(value * 100);
        return Math.abs(value * 100 - cents) < 1e-6 && cents === expected;
    }

    if (typeof value === "string") return priceToCents(value.trim()) === expected;

    return false;
}

// "YYYY-MM-DD" -> UTC midnight (same format as @db.Date values). null for anything else or a day that does not exist.
export function parseIsoDate(text: string | null | undefined): Date | null {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text ?? "");
    if (!match) return null;

    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const date = new Date(Date.UTC(year, month - 1, day));

    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date : null;
}

export function addDays(date: Date, days: number) {
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));
}

// Last Premium day after a confirmed payment: the payment's due date + 1 cycle + grace days, but never earlier than
// what the family already has. So a second payment for a period that is already covered changes nothing.
// Month math clamps the day (Jan 31 + 1 month = Feb 28/29); dates are UTC midnight, so no time zone shift.
export function paidPremiumUntil(current: Date | null, paymentDueDate: Date, cycle: BillingCycle): Date {
    const periodEnd = addMonthsClamped(paymentDueDate, cycle === "YEARLY" ? 12 : 1);
    const until = addDays(periodEnd, BILLING_GRACE_DAYS);

    return current && current.getTime() > until.getTime() ? current : until;
}
