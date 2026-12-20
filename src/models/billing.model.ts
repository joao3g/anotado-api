import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, Prisma } from '../generated/prisma/client.js';
import { BillingCycle } from '../generated/prisma/enums.js';

const adapter = new PrismaPg({ connectionString: process.env["DATABASE_URL"] });
const prisma = new PrismaClient({ adapter });

type Tx = Prisma.TransactionClient;

const billingSelect = {
    plan: true, planSource: true, premiumUntil: true, asaasCustomerId: true, asaasSubscriptionId: true, billingCycle: true
} as const;

// Runs one webhook event in a single transaction: if anything fails, nothing is saved (not even the event id),
// so Asaas' retry is handled again instead of being skipped as a duplicate.
const transaction = async <T>(work: (tx: Tx) => Promise<T>) => {
    return await prisma.$transaction(work);
}

const getGroupBilling = async (groupId: string, tx: Tx = prisma) => {
    return await tx.group.findUnique({ where: { id: groupId }, select: billingSelect });
}

// Checkouts the family opened since `since`, to limit how many Asaas pages an admin can create.
const countCheckoutsSince = async (groupId: string, since: Date) => {
    return await prisma.billingCheckout.count({ where: { groupId, createdAt: { gte: since } } });
}

const createCheckout = async (data: { asaasCheckoutId: string, groupId: string, cycle: BillingCycle, value: string }) => {
    await prisma.billingCheckout.create({ data, select: { id: true } });
}

// After a cancel at Asaas. Only when the family still has that subscription (a newer one is never cleared by mistake).
const clearSubscription = async (groupId: string, asaasSubscriptionId: string) => {
    await prisma.group.updateMany({ where: { id: groupId, asaasSubscriptionId }, data: { asaasSubscriptionId: null } });
}

// --- Webhook (inside `transaction`) ---

// false when the event id was already handled. ON CONFLICT DO NOTHING, so a duplicate does not abort the transaction.
const recordEvent = async (tx: Tx, asaasEventId: string, type: string) => {
    const result = await tx.billingEvent.createMany({ data: [{ asaasEventId, type: type.slice(0, 100) }], skipDuplicates: true });
    return result.count === 1;
}

const findCheckout = async (tx: Tx, asaasCheckoutId: string) => {
    return await tx.billingCheckout.findUnique({ where: { asaasCheckoutId }, select: { groupId: true, cycle: true } });
}

// The family's last checkout, for events that only carry our externalReference (the group id).
const findLatestCheckoutByGroup = async (tx: Tx, groupId: string) => {
    return await tx.billingCheckout.findFirst({ where: { groupId }, orderBy: { createdAt: "desc" }, select: { groupId: true, cycle: true } });
}

const findGroupIdBySubscription = async (tx: Tx, asaasSubscriptionId: string) => {
    const group = await tx.group.findUnique({ where: { asaasSubscriptionId }, select: { id: true } });
    return group?.id ?? null;
}

const linkSubscription = async (tx: Tx, groupId: string, data: { asaasSubscriptionId: string, asaasCustomerId: string | null, billingCycle: BillingCycle }) => {
    await tx.group.update({ where: { id: groupId }, data, select: { id: true } });
}

const setCustomer = async (tx: Tx, groupId: string, asaasCustomerId: string) => {
    await tx.group.update({ where: { id: groupId }, data: { asaasCustomerId }, select: { id: true } });
}

// Subscription removed or inactivated at Asaas: the family can open a new checkout. Premium is not touched.
const clearSubscriptionById = async (tx: Tx, asaasSubscriptionId: string) => {
    const result = await tx.group.updateMany({ where: { asaasSubscriptionId }, data: { asaasSubscriptionId: null } });
    return result.count;
}

// PAID always has premiumUntil, so this keeps the Group_plan_consistent CHECK. Callers never pass a FOUNDER family.
const setPaidUntil = async (tx: Tx, groupId: string, premiumUntil: Date) => {
    await tx.group.update({ where: { id: groupId }, data: { plan: "PREMIUM", planSource: "PAID", premiumUntil }, select: { id: true } });
}

const paymentMarkId = (paymentId: string) => `payment:${paymentId}`;

const isPaymentApplied = async (tx: Tx, paymentId: string) => {
    return Boolean(await tx.billingEvent.findUnique({ where: { asaasEventId: paymentMarkId(paymentId) }, select: { id: true } }));
}

const markPaymentApplied = async (tx: Tx, paymentId: string, groupId: string) => {
    await tx.billingEvent.create({ data: { asaasEventId: paymentMarkId(paymentId), type: "PAYMENT_APPLIED", groupId }, select: { id: true } });
}

// Removes the mark of a refunded or charged-back payment and returns its family, or null when the payment never
// extended Premium. Removing it lets a won chargeback dispute (a new PAYMENT_CONFIRMED) apply the payment again.
const takePaymentMark = async (tx: Tx, paymentId: string) => {
    const mark = await tx.billingEvent.findUnique({ where: { asaasEventId: paymentMarkId(paymentId) }, select: { groupId: true } });
    if (!mark?.groupId) return null;

    const removed = await tx.billingEvent.deleteMany({ where: { asaasEventId: paymentMarkId(paymentId) } });
    return removed.count === 1 ? mark.groupId : null;
}

export default {
    transaction, getGroupBilling, countCheckoutsSince, createCheckout, clearSubscription,
    recordEvent, findCheckout, findLatestCheckoutByGroup, findGroupIdBySubscription, linkSubscription, setCustomer,
    clearSubscriptionById, setPaidUntil, isPaymentApplied, markPaymentApplied, takePaymentMark
};
