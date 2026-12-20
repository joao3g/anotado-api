// Asaas settings (payments). All optional: without them /billing answers 503 and the app hides "Assinar".
// Never print these values.
const env = process.env;

export const billingConfig = {
    apiKey: env["ASAAS_API_KEY"] ?? "", // Sent in the access_token header. Sandbox keys start with $aact_hmlg_, production with $aact_prod_
    apiUrl: (env["ASAAS_API_URL"] ?? "https://api-sandbox.asaas.com/v3").replace(/\/+$/, ""), // Production: https://api.asaas.com/v3
    webhookToken: env["ASAAS_WEBHOOK_TOKEN"] ?? "", // The webhook's authToken in Asaas; comes back in the asaas-access-token header
    // Payment page address, the checkout id is added at the end. Used when Asaas does not send the link itself.
    checkoutUrl: env["ASAAS_CHECKOUT_URL"] ?? "https://asaas.com/checkoutSession/show?id=",
    appUrl: (env["APP_URL"] ?? "").replace(/\/+$/, "") // Frontend address, where Asaas sends the user back
};

// Asaas accepts webhook tokens of 32-255 chars. The token must not be the API key: whoever sees one must not get the other.
export const isBillingEnabled = () => {
    const { apiKey, apiUrl, webhookToken, appUrl } = billingConfig;

    return Boolean(apiKey && /^https?:\/\//.test(apiUrl) && /^https?:\/\//.test(appUrl)
        && webhookToken.length >= 32 && webhookToken.length <= 255 && webhookToken !== apiKey);
}
