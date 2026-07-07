import "dotenv/config";
import { defineConfig, env } from "prisma/config";

export default defineConfig({
  // This file is intended to live at the project root: boardroom2/prisma.config.ts
  schema: "packages/database/schema.prisma",
  migrations: {
    path: "packages/database/migrations",
    seed: "tsx seed-database.ts",
  },
  datasource: {
    url: env("DATABASE_URL"),
  },
});
