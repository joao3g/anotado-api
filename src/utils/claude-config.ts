// Claude API settings for "Conferir fatura". Optional: without the key the feature is off (the app keeps working).
// Never print this value.
const env = process.env;

export const claudeConfig = {
    apiKey: env["ANTHROPIC_API_KEY"] ?? "", // From the Claude Console. Never log it.
    invoiceModel: "claude-haiku-5-5" // Reads invoices: cheap and enough for tables of purchases
};

export const isInvoiceCheckEnabled = () => Boolean(claudeConfig.apiKey);
