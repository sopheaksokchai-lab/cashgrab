import { config } from "dotenv";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "../generated/client/client";
import { PrismaPg } from "@prisma/adapter-pg";

const rootEnvPath = fileURLToPath(new URL("../../../.env", import.meta.url));
config({ path: rootEnvPath });
config();

declare global {
  // Prevent multiple PrismaClient instances during local hot reloads.
  // This is safe to ignore in one-off scripts, but useful later for your UI/API routes.
  // eslint-disable-next-line no-var
  var __boardroomPrisma: PrismaClient | undefined;
}

function createPrismaClient() {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error(
      "DATABASE_URL is missing. Put it in the root .env file next to package.json."
    );
  }

  const adapter = new PrismaPg({ connectionString });
  return new PrismaClient({ adapter });
}

export const prisma = globalThis.__boardroomPrisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalThis.__boardroomPrisma = prisma;
}
