import express from 'express';
import healthController from '../controllers/health.controller.js';

const router = express.Router();

// Public: for the uptime monitor. Answers only ok/error, nothing about the setup.
router.get("/", healthController.check);

export default router;
