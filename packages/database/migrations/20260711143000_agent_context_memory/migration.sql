ALTER TABLE "AgentConfig"
  ADD COLUMN "contextMode" TEXT,
  ADD COLUMN "contextMaxMessages" INTEGER,
  ADD COLUMN "contextMaxWords" INTEGER;
