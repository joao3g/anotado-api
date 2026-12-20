import { billingConfig } from '../utils/billing-config.js';
import { BillingCycle } from '../generated/prisma/enums.js';

// Asaas API v3 with plain fetch (no library). Never logs the API key or request bodies, only the status and
// Asaas error codes.

type AsaasResponse = { ok: true, status: number, data: unknown } | { ok: false, status: number };

const request = async (method: "POST" | "DELETE", path: string, body?: unknown): Promise<AsaasResponse> => {
    try {
        const response = await fetch(`${billingConfig.apiUrl}${path}`, {
            method,
            headers: {
                access_token: billingConfig.apiKey,
                "Content-Type": "application/json",
                "User-Agent": "Anotado" // Asaas requires a User-Agent; generic on purpose
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            signal: AbortSignal.timeout(15_000)
        });

        const data: unknown = await response.json().catch(() => null);

        if (!response.ok) {
            const errors = (data as { errors?: { code?: unknown }[] } | null)?.errors;
            const codes = Array.isArray(errors) ? errors.map(error => String(error?.code ?? "")).join(",").slice(0, 200) : "";
            console.error(`[asaas]: ${method} ${path.split("/")[1]} answered ${response.status}`, codes);
            return { ok: false, status: response.status };
        }

        return { ok: true, status: response.status, data };
    } catch (error) {
        console.error("[asaas]: ", error instanceof Error ? error.message : "unknown error");
        return { ok: false, status: 0 };
    }
}

export type CheckoutRequest = {
    cycle: BillingCycle
    value: string // PLAN_PRICES string, e.g. "9.90"
    nextDueDate: string // YYYY-MM-DD (Brazil today)
    description: string
    imageBase64: string | null
    externalReference: string // Our group id, so the webhook can find the family
    callback: { successUrl: string, cancelUrl: string, expiredUrl: string }
};

// Hosted payment page with a recurring card subscription. No customerData: Asaas asks for it on its own page,
// so Anotado never handles CPF, address or card data.
const createCheckout = async (checkout: CheckoutRequest) => {
    const result = await request("POST", "/checkouts", {
        billingTypes: ["CREDIT_CARD"],
        chargeTypes: ["RECURRENT"],
        minutesToExpire: 60,
        items: [{
            name: "Anotado Premium",
            description: checkout.description,
            quantity: 1,
            value: Number(checkout.value), // Asaas wants a JSON number; the string has at most 2 decimals
            ...(checkout.imageBase64 ? { imageBase64: checkout.imageBase64 } : {})
        }],
        subscription: { cycle: checkout.cycle, nextDueDate: checkout.nextDueDate },
        externalReference: checkout.externalReference,
        callback: checkout.callback
    });
    if (!result.ok) return null;

    const data = result.data as { id?: unknown, link?: unknown } | null;
    if (typeof data?.id !== "string" || !data.id) return null;

    return { id: data.id, link: typeof data.link === "string" ? data.link : null };
}

// Closes a checkout page so it can no longer be paid. "CANCELED" also when Asaas no longer has it (404).
// "PAID" when Asaas answers with the checkout already paid: the caller must not open a second page.
// Any other error is "FAILED" (we cannot tell whether it was paid, so the caller opens nothing new).
const cancelCheckout = async (checkoutId: string) => {
    const result = await request("POST", `/checkouts/${encodeURIComponent(checkoutId)}/cancel`);

    if (result.status === 404) return "CANCELED";
    if (!result.ok) return "FAILED";

    const status = (result.data as { status?: unknown } | null)?.status;
    return status === "PAID" ? "PAID" : "CANCELED";
}

// "DELETED" also when Asaas no longer has it (404), so a subscription removed in the Asaas dashboard can still be cleared here.
const deleteSubscription = async (subscriptionId: string) => {
    const result = await request("DELETE", `/subscriptions/${encodeURIComponent(subscriptionId)}`);

    if (result.ok || result.status === 404) return "DELETED";
    return "FAILED";
}

export default { createCheckout, cancelCheckout, deleteSubscription };
