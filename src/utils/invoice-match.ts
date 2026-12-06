// Compares the lines read from a card invoice with the app's expenses of that card and invoice month.
// Pure functions (no database, no API), so the money rules can be tested alone.
// Money is integer cents end to end: no float math.

export type InvoiceLineKind = "PURCHASE" | "FEE" | "PAYMENT" | "REFUND" | "OTHER";

export type InvoiceLine = {
    date: string | null // "YYYY-MM-DD", or null when the invoice has no date for it
    description: string
    amount: string // Always positive, 2 decimals: "1234.56". The kind says if it is a charge or a credit.
    kind: InvoiceLineKind
    installment: { number: number, total: number } | null // "03/10" = { number: 3, total: 10 }
};

export type AppExpense = {
    id: string
    title: string
    amount: string // Decimal as "1234.56"
    transactionDate: string // "YYYY-MM-DD"
    installmentNumber: number | null
};

export type IgnoredLine = InvoiceLine & { reason: "PAYMENT" | "REFUND" | "OTHER" | "INVALID" };

const MAX_DAYS_APART = 5; // Bank and app dates can differ by a few days (posting date vs purchase date)
const AMOUNT_REGEX = /^\d{1,8}\.\d{2}$/;
const DAY_MS = 24 * 60 * 60_000;

export const toCents = (amount: string) => {
    const [integer, fraction = ""] = amount.split(".");
    return Number(integer) * 100 + Number(fraction.padEnd(2, "0").slice(0, 2));
};
export const centsToAmount = (cents: number) => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

function isRealDate(value: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    return new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value; // Rejects "2026-02-30"
}

function daysApart(a: string, b: string) {
    return Math.abs(Date.parse(`${a}T00:00:00.000Z`) - Date.parse(`${b}T00:00:00.000Z`)) / DAY_MS;
}

const words = (text: string) => new Set(text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length >= 3));

// 0..1: share of words in common. Only a tie-breaker: the amount and the date decide.
function titleSimilarity(a: string, b: string) {
    const wordsA = words(a), wordsB = words(b);
    if (!wordsA.size || !wordsB.size) return 0;
    let common = 0;
    for (const word of wordsA) if (wordsB.has(word)) common++;
    return common / Math.min(wordsA.size, wordsB.size);
}

// A line the model returned is used only if its amount and date are well formed. Otherwise it is listed, never dropped.
function isValidLine(line: InvoiceLine) {
    if (!AMOUNT_REGEX.test(line.amount) || toCents(line.amount) <= 0) return false;
    if (line.date !== null && !isRealDate(line.date)) return false;
    if (line.installment && (line.installment.number < 1 || line.installment.number > line.installment.total)) return false;
    return true;
}

export function matchInvoice(lines: InvoiceLine[], expenses: AppExpense[]) {
    const ignored: IgnoredLine[] = [];
    const charges: InvoiceLine[] = [];

    for (const line of lines) {
        if (!isValidLine(line)) ignored.push({ ...line, reason: "INVALID" });
        else if (line.kind === "PURCHASE" || line.kind === "FEE") charges.push(line);
        else ignored.push({ ...line, reason: line.kind });
    }

    // Every (line, expense) pair that could be the same purchase, with a score (lower = better).
    type Pair = { line: number, expense: number, score: number };
    const pairs: Pair[] = [];
    charges.forEach((line, lineIndex) => {
        const cents = toCents(line.amount);
        expenses.forEach((expense, expenseIndex) => {
            if (toCents(expense.amount) !== cents) return;

            let score: number;
            if (line.installment) {
                // Installment lines show the original purchase date, months before this invoice: compare the number instead.
                if (expense.installmentNumber !== null && expense.installmentNumber !== line.installment.number) return;
                score = expense.installmentNumber === line.installment.number ? 0 : 1;
            } else if (line.date) {
                const days = daysApart(line.date, expense.transactionDate);
                if (days > MAX_DAYS_APART) return;
                score = days;
            } else {
                score = MAX_DAYS_APART; // No date on the invoice: the amount alone, worst score
            }

            pairs.push({ line: lineIndex, expense: expenseIndex, score: score - titleSimilarity(line.description, expense.title) * 0.5 });
        });
    });

    // Best pairs first; each line and each expense is used once.
    pairs.sort((a, b) => a.score - b.score || a.line - b.line || a.expense - b.expense);
    const usedLines = new Set<number>(), usedExpenses = new Set<number>();
    const matched: { line: InvoiceLine, expense: AppExpense }[] = [];
    for (const pair of pairs) {
        if (usedLines.has(pair.line) || usedExpenses.has(pair.expense)) continue;
        usedLines.add(pair.line);
        usedExpenses.add(pair.expense);
        matched.push({ line: charges[pair.line]!, expense: expenses[pair.expense]! });
    }

    const sumCents = (values: string[]) => values.reduce((total, amount) => total + toCents(amount), 0);

    return {
        matched,
        missingInApp: charges.filter((_, index) => !usedLines.has(index)),
        notOnInvoice: expenses.filter((_, index) => !usedExpenses.has(index)),
        ignored,
        totals: {
            invoiceCharges: centsToAmount(sumCents(charges.map(line => line.amount))),
            invoiceCredits: centsToAmount(sumCents(ignored.filter(line => line.reason === "REFUND").map(line => line.amount))),
            app: centsToAmount(sumCents(expenses.map(expense => expense.amount)))
        }
    };
}

export type PreviousInvoiceExpense = AppExpense & { recurrenceId: string | null };

// Purchases made a few days before the closing day: the app put them in the previous invoice, but the bank
// posted them after the closing, so they are on this invoice. For each line still missing in the app, look for an
// expense of the previous invoice with the same amount, near the closing date. Only a suggestion: the user confirms.
// `closingDate` = the day the previous invoice closed ("YYYY-MM-DD"). A purchase on that day already goes to this invoice,
// so it is also the date suggested for the move when the invoice line's own date would not move it.
export function matchPreviousInvoice(missingLines: InvoiceLine[], previousExpenses: PreviousInvoiceExpense[], closingDate: string) {
    // Installments and recurrences follow their own dates: never suggest moving them.
    const candidates = previousExpenses.filter(expense => expense.installmentNumber === null && expense.recurrenceId === null
        && daysApart(expense.transactionDate, closingDate) <= MAX_DAYS_APART);

    type Pair = { line: number, expense: number, score: number };
    const pairs: Pair[] = [];
    missingLines.forEach((line, lineIndex) => {
        if (line.installment) return;
        const cents = toCents(line.amount);
        candidates.forEach((expense, expenseIndex) => {
            if (toCents(expense.amount) !== cents) return;
            const days = line.date ? daysApart(line.date, expense.transactionDate) : MAX_DAYS_APART;
            if (days > MAX_DAYS_APART) return;
            pairs.push({ line: lineIndex, expense: expenseIndex, score: days - titleSimilarity(line.description, expense.title) * 0.5 });
        });
    });

    pairs.sort((a, b) => a.score - b.score || a.line - b.line || a.expense - b.expense);
    const usedLines = new Set<number>(), usedExpenses = new Set<number>();
    const moves: { line: InvoiceLine, expense: AppExpense, suggestedDate: string }[] = [];
    for (const pair of pairs) {
        if (usedLines.has(pair.line) || usedExpenses.has(pair.expense)) continue;
        usedLines.add(pair.line);
        usedExpenses.add(pair.expense);
        const line = missingLines[pair.line]!;
        const { recurrenceId: _, ...expense } = candidates[pair.expense]!;
        // The bank's date moves it when it is on or after the closing day; otherwise the closing day itself.
        const suggestedDate = line.date && line.date >= closingDate ? line.date : closingDate;
        moves.push({ line, expense, suggestedDate });
    }

    return { moves, stillMissing: missingLines.filter((_, index) => !usedLines.has(index)) };
}
