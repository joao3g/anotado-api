import express from 'express';
import billingController from '../controllers/billing.controller.js';
import authMiddleware from '../middlewares/auth.middleware.js';
import groupMiddleware from '../middlewares/group.middleware.js';
import adminMiddleware from '../middlewares/admin.middleware.js';
import asaasTokenMiddleware from '../middlewares/asaas-token.middleware.js';

const router = express.Router();

// Family admin only: paying and canceling change the whole family's plan.
router.post("/checkout", authMiddleware, groupMiddleware, adminMiddleware, billingController.checkout);
router.post("/cancel", authMiddleware, groupMiddleware, adminMiddleware, billingController.cancel);

// Called by Asaas, not by the app: no JWT. Must carry the asaas-access-token header (ASAAS_WEBHOOK_TOKEN).
router.post("/asaas/webhook", asaasTokenMiddleware, billingController.webhook);

export default router;
