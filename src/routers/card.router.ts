import express from 'express';
import authMiddleware from '../middlewares/auth.middleware.js';
import cardController from '../controllers/card.controller.js';

const router = express.Router();

router.post("/create", authMiddleware, cardController.create);
router.get("/list", authMiddleware, cardController.list);
router.patch("/update", authMiddleware, cardController.update);
router.delete("/delete/:id", authMiddleware, cardController.remove);
// The invoice file comes as base64 (PDF up to 10 MB): bigger JSON limit, parsed after authMiddleware.
router.post("/:id/invoice-check", authMiddleware, express.json({ limit: "15mb" }), cardController.invoiceCheck);

export default router;
