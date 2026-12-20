import express from 'express';
import cors from 'cors';
import UserRouter from './routers/user.router.js';
import GroupRouter from './routers/group.router.js';
import CategoryRouter from './routers/category.router.js';
import ExpenseRouter from './routers/expense.router.js';
import IncomeRouter from './routers/income.router.js';
import RecurrenceRouter from './routers/recurrence.router.js';
import CardRouter from './routers/card.router.js';
import WhatsappRouter from './routers/whatsapp.router.js';
import TelegramRouter from './routers/telegram.router.js';
import BotsRouter from './routers/bots.router.js';
import FeedbackRouter from './routers/feedback.router.js';
import BillingRouter from './routers/billing.router.js';
import HealthRouter from './routers/health.router.js';
import { registerTelegramWebhook } from './services/chatbot/telegram.channel.js';
import authMiddleware from './middlewares/auth.middleware.js';
import groupMiddleware from './middlewares/group.middleware.js';

const port = 3000;

const app = express();

// Public and first: no login, no body needed.
app.use("/health", HealthRouter);

// WhatsApp webhook: keep the raw body to check Meta's signature. Must come before express.json(),
// which then skips this request (its body is already read).
app.use("/whatsapp/webhook", express.raw({ type: "application/json", limit: "1mb" }));
// JSON bodies up to 100 kB. "Conferir fatura" is skipped here: it parses its own bigger body (the invoice file)
// in card.router.ts, only after the login check, so anonymous requests can never send 15 MB.
const jsonParser = express.json();
const INVOICE_CHECK_PATH = /^\/card\/[^/]+\/invoice-check\/?$/;
app.use((req, res, next) => INVOICE_CHECK_PATH.test(req.path) ? next() : jsonParser(req, res, next));
app.use(cors());

app.use("/auth", UserRouter);
app.use("/group", GroupRouter);
// Family data: only for users who belong to a family (403 NO_GROUP otherwise).
// The routers still call authMiddleware per route; running it twice is harmless.
app.use("/category", authMiddleware, groupMiddleware, CategoryRouter);
app.use("/expense", authMiddleware, groupMiddleware, ExpenseRouter);
app.use("/income", authMiddleware, groupMiddleware, IncomeRouter);
app.use("/recurrence", authMiddleware, groupMiddleware, RecurrenceRouter);
app.use("/card", authMiddleware, groupMiddleware, CardRouter);
app.use("/whatsapp", WhatsappRouter);
app.use("/telegram", TelegramRouter);
app.use("/bots", BotsRouter);
app.use("/feedback", FeedbackRouter); // "Reportar problema": login only, no family needed
app.use("/billing", BillingRouter); // Premium payment (Asaas). The webhook is public and checks its own token

app.listen(port, () => {
    console.log(`Server running on port ${port}`);
    void registerTelegramWebhook(); // Only when the Telegram settings exist
});