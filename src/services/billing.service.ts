// Premium payment with Asaas Checkout (hosted page): the family admin opens it, Asaas webhooks change the plan.
// Coming back from the Asaas page proves nothing: only a confirmed payment (webhook) extends Premium.
import { readFile } from 'node:fs/promises';
import { Prisma } from '../generated/prisma/client.js';
import { BillingCycle } from '../generated/prisma/enums.js';
import billingModel from '../models/billing.model.js';
import userModel from '../models/user.model.js';
import { lockGroup } from '../models/group.model.js';
import asaasClient from './asaas.client.js';
import { billingConfig } from '../utils/billing-config.js';
import { todayInBrazil } from '../utils/date.js';
import { PLAN_PRICES, addDays, amountMatchesPrice, paidPremiumUntil, parseIsoDate } from '../utils/plan.js';
import type { AsaasWebhookEvent } from '../schemas/billing.schema.js';

type Tx = Prisma.TransactionClient;

const toIsoDate = (date: Date) => date.toISOString().slice(0, 10); // UTC midnight dates only: no day shift

// Checkouts an admin may open per family per hour: each one creates a page at Asaas.
const CHECKOUTS_PER_HOUR = 10;

// Product picture on the Asaas page (the API asks for one). Read once; without the file the item goes without it.
let itemImage: Promise<string | null> | null = null;
const loadItemImage = () => itemImage ??= readFile(new URL("../../assets/checkout-item.png", import.meta.url))
    .then(file => file.toString("base64"))
    .catch(() => null);

const getGroupId = async (login: string) => {
    const userData = await userModel.getByLogin(login);
    if (!userData?.group?.id) throw new Error("Group not found!");

    return userData.group.id;
}

// Only a link on an Asaas https host is used as is; otherwise it is built from ASAAS_CHECKOUT_URL.
const checkoutLink = (id: string, link: string | null) => {
    try {
        if (link) {
            const url = new URL(link);
            if (url.protocol === "https:" && (url.hostname === "asaas.com" || url.hostname.endsWith(".asaas.com"))) return url.toString();
        }
    } catch { /* not a URL: fall back */ }

    return `${billingConfig.checkoutUrl}${encodeURIComponent(id)}`;
}

type CheckoutResult = { status: "OK", url: string } | { status: "FOUNDER" | "ALREADY_SUBSCRIBED" | "PAYMENT_PENDING" | "TOO_MANY" | "ASAAS_FAILED" };

// A checkout page is offered again only while it surely still works: Asaas closes it after 60 minutes.
const REUSE_MINUTES = 55;
// Before a new page is created, every page that may still be open is canceled at Asaas. A few minutes past the
// 60, since our clock and Asaas' may differ.
const CANCEL_MINUTES = 65;

// POST /billing/checkout (admin). Founders never pay; a family with a subscription, or with a payment waiting for
// its subscription, cannot open another page. Runs under the family lock, so two clicks cannot both create a page:
// the second gets the same page (same cycle, under 55 min), or every page that may still be open is canceled at
// Asaas before a new one is created.
const createCheckout = async (login: string, cycle: BillingCycle): Promise<CheckoutResult> => {
    const groupId = await getGroupId(login);

    return await billingModel.checkoutTransaction(async (tx): Promise<CheckoutResult> => {
        await lockGroup(tx, groupId);
        const group = await billingModel.getGroupBilling(groupId, tx);
        if (!group) throw new Error("Group not found!");

        if (group.plan === "PREMIUM" && group.planSource === "FOUNDER") return { status: "FOUNDER" };
        if (group.asaasSubscriptionId) return { status: "ALREADY_SUBSCRIBED" };
        if (await billingModel.hasPendingPayment(tx, groupId)) return { status: "PAYMENT_PENDING" };

        const open = await billingModel.findOpenCheckouts(tx, groupId, new Date(Date.now() - CANCEL_MINUTES * 60 * 1000));
        const reuse = open[0];
        if (reuse && reuse.cycle === cycle && reuse.createdAt.getTime() >= Date.now() - REUSE_MINUTES * 60 * 1000) {
            return { status: "OK", url: reuse.url }; // Same page again: no Asaas call, not counted
        }

        if (await billingModel.countCheckoutsSince(tx, groupId, new Date(Date.now() - 60 * 60 * 1000)) >= CHECKOUTS_PER_HOUR) return { status: "TOO_MANY" };

        // Old pages (other cycle, or too close to expiry) must be dead before a new one exists, or the family could pay both.
        for (const old of open) {
            const canceled = await asaasClient.cancelCheckout(old.asaasCheckoutId);
            if (canceled === "PAID") {
                await billingModel.markCheckoutPaidById(tx, old.id);
                return { status: "PAYMENT_PENDING" };
            }
            if (canceled === "FAILED") return { status: "ASAAS_FAILED" };
            await billingModel.closeCheckoutById(tx, old.id);
        }

        const value = PLAN_PRICES[cycle];
        const back = (result: string) => `${billingConfig.appUrl}/settings/family?pagamento=${result}#plano`;

        const created = await asaasClient.createCheckout({
            cycle,
            value,
            nextDueDate: toIsoDate(todayInBrazil()), // First charge today (Brazil date)
            description: cycle === "YEARLY" ? "Plano Premium anual da família" : "Plano Premium mensal da família",
            imageBase64: await loadItemImage(),
            externalReference: groupId,
            callback: { successUrl: back("sucesso"), cancelUrl: back("cancelado"), expiredUrl: back("expirado") }
        });
        if (!created) return { status: "ASAAS_FAILED" };

        const url = checkoutLink(created.id, created.link);
        await billingModel.createCheckout(tx, { asaasCheckoutId: created.id, url, groupId, cycle, value });

        return { status: "OK", url };
    });
}

type CancelResult = { status: "OK", premiumUntil: string | null } | { status: "NO_SUBSCRIPTION" | "ASAAS_FAILED" };

// POST /billing/cancel (admin). Stops future charges at Asaas; the days already paid are kept (premiumUntil unchanged).
const cancel = async (login: string): Promise<CancelResult> => {
    const groupId = await getGroupId(login);
    const group = await billingModel.getGroupBilling(groupId);
    if (!group) throw new Error("Group not found!");
    if (!group.asaasSubscriptionId) return { status: "NO_SUBSCRIPTION" };

    if (await asaasClient.deleteSubscription(group.asaasSubscriptionId) !== "DELETED") return { status: "ASAAS_FAILED" };

    await billingModel.clearSubscription(groupId, group.asaasSubscriptionId);

    return { status: "OK", premiumUntil: group.premiumUntil ? toIsoDate(group.premiumUntil) : null };
}

// --- Webhook ---

// Only the event id and type (and a short reason): never the payload, it has personal data.
const log = (event: AsaasWebhookEvent, note: string) => console.log(`[asaasWebhook]: ${event.event} ${event.id}: ${note}`);

// Our checkout for an Asaas object: by checkout id first, else by externalReference (our group id).
const findCheckout = async (tx: Tx, checkoutId: string | null | undefined, externalReference: string | null | undefined) => {
    if (checkoutId) {
        const checkout = await billingModel.findCheckout(tx, checkoutId);
        if (checkout) return checkout;
    }

    return externalReference ? await billingModel.findLatestCheckoutByGroup(tx, externalReference) : null;
}

// Saves the subscription on the family. Never on a founder, never over another subscription of the same family
// (that would be a second subscription: logged so it can be refunded by hand).
const linkSubscription = async (tx: Tx, event: AsaasWebhookEvent, groupId: string, subscriptionId: string, customerId: string | null, cycle: BillingCycle) => {
    const owner = await billingModel.findGroupIdBySubscription(tx, subscriptionId);
    if (owner && owner !== groupId) return log(event, "ignored, subscription belongs to another family");

    await lockGroup(tx, groupId);
    const group = await billingModel.getGroupBilling(groupId, tx);
    if (!group) return log(event, "ignored, family not found");
    if (group.planSource === "FOUNDER") return log(event, "ignored, founder family");
    if (group.asaasSubscriptionId && group.asaasSubscriptionId !== subscriptionId) {
        return log(event, "not linked, the family already has another subscription (check it for a refund)");
    }

    await billingModel.linkSubscription(tx, groupId, {
        asaasSubscriptionId: subscriptionId, asaasCustomerId: customerId ?? group.asaasCustomerId, billingCycle: cycle
    });
}

// The checkout event has no subscription id (Asaas docs), only the customer: keep it for support. Marking the
// checkout paid blocks a new checkout until the subscription is linked (no second payment meanwhile).
const onCheckoutPaid = async (tx: Tx, event: AsaasWebhookEvent) => {
    const checkoutId = event.checkout?.id;
    const checkout = checkoutId ? await billingModel.findCheckout(tx, checkoutId) : null;
    if (!checkoutId || !checkout) return log(event, "ignored, unknown checkout");

    await lockGroup(tx, checkout.groupId);
    const group = await billingModel.getGroupBilling(checkout.groupId, tx);
    await billingModel.markCheckoutPaid(tx, checkoutId, Boolean(group?.asaasSubscriptionId));
    if (event.checkout?.customer) await billingModel.setCustomer(tx, checkout.groupId, event.checkout.customer);
}

// CHECKOUT_CANCELED / CHECKOUT_EXPIRED: the page is dead, so a new click opens a new one.
const onCheckoutClosed = async (tx: Tx, event: AsaasWebhookEvent) => {
    if (!event.checkout?.id) return log(event, "ignored, no checkout id");
    if (await billingModel.closeCheckout(tx, event.checkout.id) === 0) log(event, "no change, unknown, paid or already closed checkout");
}

const onSubscriptionCreated = async (tx: Tx, event: AsaasWebhookEvent) => {
    const subscription = event.subscription;
    if (!subscription?.id) return log(event, "ignored, no subscription id");

    const checkout = await findCheckout(tx, subscription.checkoutSession, subscription.externalReference);
    if (!checkout) return log(event, "ignored, no checkout of ours");
    if (subscription.cycle && subscription.cycle !== checkout.cycle) return log(event, "ignored, cycle differs from the checkout");

    await linkSubscription(tx, event, checkout.groupId, subscription.id, subscription.customer, checkout.cycle);
}

// Removed or inactivated at Asaas (also after our own cancel): the family may subscribe again. Premium is kept
// until premiumUntil.
const onSubscriptionEnded = async (tx: Tx, event: AsaasWebhookEvent) => {
    if (!event.subscription?.id) return log(event, "ignored, no subscription id");
    if (await billingModel.clearSubscriptionById(tx, event.subscription.id) === 0) log(event, "no change, subscription not linked");
}

// The family a subscription payment belongs to: the linked subscription, else our checkout (a payment may arrive
// before SUBSCRIPTION_CREATED; it then links the subscription too).
const findPaymentGroup = async (tx: Tx, event: AsaasWebhookEvent) => {
    const payment = event.payment;
    if (!payment?.subscription) return null;

    const linkedGroupId = await billingModel.findGroupIdBySubscription(tx, payment.subscription);
    if (linkedGroupId) return { groupId: linkedGroupId, checkoutCycle: null };

    const checkout = await findCheckout(tx, payment.checkoutSession, payment.externalReference);
    if (!checkout) return null;

    await linkSubscription(tx, event, checkout.groupId, payment.subscription, payment.customer, checkout.cycle);
    return { groupId: checkout.groupId, checkoutCycle: checkout.cycle };
}

// PAYMENT_CONFIRMED / PAYMENT_RECEIVED. Each payment extends Premium once (both events come for card payments).
const onPaymentPaid = async (tx: Tx, event: AsaasWebhookEvent) => {
    const payment = event.payment;
    if (!payment?.id || !payment.subscription) return log(event, "ignored, not a subscription payment");

    const target = await findPaymentGroup(tx, event);
    if (!target) return log(event, "ignored, unknown subscription");

    await lockGroup(tx, target.groupId);
    const group = await billingModel.getGroupBilling(target.groupId, tx);
    if (!group) return log(event, "ignored, family not found");
    if (group.planSource === "FOUNDER") return log(event, "ignored, founder family");

    // The cycle we sold: from the linked subscription, or from the checkout when it is a second subscription.
    const cycle = group.asaasSubscriptionId === payment.subscription ? group.billingCycle : target.checkoutCycle;
    if (!cycle) return log(event, "ignored, unknown cycle");
    if (!amountMatchesPrice(payment.value, PLAN_PRICES[cycle])) return log(event, "ignored, value does not match the price");

    const dueDate = parseIsoDate(payment.dueDate);
    if (!dueDate) return log(event, "ignored, no valid due date");

    if (await billingModel.isPaymentApplied(tx, payment.id)) return; // Same payment, second event: already counted

    const current = group.planSource === "PAID" ? group.premiumUntil : null;
    const premiumUntil = paidPremiumUntil(current, dueDate, cycle);
    if (current && premiumUntil.getTime() === current.getTime()) {
        return log(event, "no change, this period is already paid (possible second subscription: check it for a refund)");
    }

    await billingModel.setPaidUntil(tx, target.groupId, premiumUntil);
    await billingModel.markPaymentApplied(tx, payment.id, target.groupId);
}

// PAYMENT_REFUNDED / PAYMENT_CHARGEBACK_REQUESTED: Premium ends at once (last day = yesterday in Brazil, so the
// plan is FREE today). Only for a payment that extended Premium; no data is deleted.
const onPaymentReversed = async (tx: Tx, event: AsaasWebhookEvent) => {
    if (!event.payment?.id) return log(event, "ignored, no payment id");

    const groupId = await billingModel.takePaymentMark(tx, event.payment.id);
    if (!groupId) return log(event, "ignored, payment did not extend Premium");

    await lockGroup(tx, groupId);
    const group = await billingModel.getGroupBilling(groupId, tx);
    if (!group || group.plan !== "PREMIUM" || group.planSource !== "PAID" || !group.premiumUntil) return log(event, "no change, family is not on a paid plan");

    const yesterday = addDays(todayInBrazil(), -1);
    if (group.premiumUntil.getTime() > yesterday.getTime()) await billingModel.setPaidUntil(tx, groupId, yesterday);
}

const handlers: Record<string, (tx: Tx, event: AsaasWebhookEvent) => Promise<void>> = {
    CHECKOUT_PAID: onCheckoutPaid,
    CHECKOUT_CANCELED: onCheckoutClosed,
    CHECKOUT_EXPIRED: onCheckoutClosed,
    SUBSCRIPTION_CREATED: onSubscriptionCreated,
    SUBSCRIPTION_DELETED: onSubscriptionEnded,
    SUBSCRIPTION_INACTIVATED: onSubscriptionEnded,
    PAYMENT_CONFIRMED: onPaymentPaid,
    PAYMENT_RECEIVED: onPaymentPaid,
    PAYMENT_REFUNDED: onPaymentReversed,
    PAYMENT_CHARGEBACK_REQUESTED: onPaymentReversed
};

// One transaction per event: the event id is saved with its changes, so a duplicate delivery does nothing and a
// failure saves nothing (Asaas retries). Other events (PAYMENT_OVERDUE...) change nothing.
const handleWebhook = async (event: AsaasWebhookEvent) => {
    return await billingModel.transaction(async tx => {
        if (!await billingModel.recordEvent(tx, event.id, event.event)) return "DUPLICATE";

        const handler = Object.hasOwn(handlers, event.event) ? handlers[event.event] : undefined;
        if (handler) await handler(tx, event);

        return "DONE";
    });
}

export default { createCheckout, cancel, handleWebhook };
