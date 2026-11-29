import { Prisma } from '../generated/prisma/client.js';

// First month that counts for the carryover ("saldo anterior"): November 2026. It starts at 0, so the
// first carryover shows in December. Months before it never get one (older data may have missing incomes).
export const CARRYOVER_START = new Date(Date.UTC(2026, 10, 1));

// "YYYY-MM" of a UTC date.
export function monthKey(date: Date) {
    return date.toISOString().slice(0, 7);
}

// Carryover into each month, from CARRYOVER_START up to `monthStart` (included).
// carry(next) = max(0, carry(month) + incomes(month) - expenses(month)): what is left moves on, a negative month resets to 0.
// Totals are keyed by "YYYY-MM". Decimal math only: no float rounding.
// Returns the carryover into `monthStart` and into the month before it (both 0 before the start).
export function calculateCarryover(
    monthStart: Date,
    incomeTotals: Map<string, Prisma.Decimal>,
    expenseTotals: Map<string, Prisma.Decimal>
) {
    const zero = new Prisma.Decimal(0);
    let previous = zero;
    let current = zero;

    for (let month = CARRYOVER_START; month < monthStart; month = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1))) {
        const key = monthKey(month);
        const left = current.plus(incomeTotals.get(key) ?? zero).minus(expenseTotals.get(key) ?? zero);

        previous = current;
        current = Prisma.Decimal.max(zero, left);
    }

    return { carryover: current, previousCarryover: previous };
}
