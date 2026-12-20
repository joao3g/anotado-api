// Family plans (Grátis / Premium): limits and the plan that counts today. No database access here.
import { GroupPlan, PlanSource } from '../generated/prisma/enums.js';
import { todayInBrazil } from './date.js';

export type PlanTier = "FREE" | "PREMIUM";
export type PlanResource = "MEMBERS" | "CARDS" | "RECURRENCES" | "INVOICE_CHECKS";

// The only place with the numbers. null = unlimited. invoiceChecks is per family per Brazil calendar month.
// Expenses, incomes, categories, the dashboard and the bots are never limited.
export const PLAN_LIMITS = {
    FREE: { members: 2, cards: 2, recurrences: 5, invoiceChecks: 1 },
    PREMIUM: { members: null, cards: null, recurrences: null, invoiceChecks: 15 }
} as const satisfies Record<PlanTier, Record<"members" | "cards" | "recurrences" | "invoiceChecks", number | null>>;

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
