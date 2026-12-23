import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@/generated/prisma/client';

const database = globalThis as typeof globalThis & { assessmentDb?: PrismaClient };

export function db() {
  if (!database.assessmentDb) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error('DATABASE_URL is required');
    database.assessmentDb = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  }
  return database.assessmentDb;
}
