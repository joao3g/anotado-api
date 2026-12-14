import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from '../generated/prisma/client.js';

const adapter = new PrismaPg({ connectionString: process.env["DATABASE_URL"] });
const prisma = new PrismaClient({ adapter });

// Cheapest possible query: only proves the database answers.
const ping = async () => {
    await prisma.$queryRaw`SELECT 1`;
}

export default { ping };
