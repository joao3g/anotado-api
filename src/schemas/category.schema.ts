import { z } from 'zod';

// 6 hex digits, no "#" (the UI adds it). z.hex() alone also accepts "".
const color = z.string().regex(/^[0-9a-fA-F]{6}$/);

const create = z.object({
    title: z.string().trim().min(1),
    color,
    description: z.string().optional()
});

const getByUserLogin = z.object({
    login: z.string().optional()
});

// Fields not sent keep their current value. Fields sent must be valid: no blank title, color must be 6 hex digits (same rule as create).
const update = z.object({
    id: z.string(),
    title: z.string().trim().min(1).optional(),
    description: z.string().optional(),
    color: color.optional()
});

const remove = z.object({
    id: z.string()
});

export default { create, getByUserLogin, update, remove };