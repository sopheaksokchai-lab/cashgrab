import "dotenv/config";
import express from "express";
import { fileURLToPath } from "node:url";
import { commandCentreRouter } from "./routes/command-centre";
import { sessionsRouter } from "./routes/sessions";
import { overviewRouter } from "./routes/overview";
import { adminRouter } from "./routes/admin";
import { providerAccountsRouter } from "./routes/provider-accounts";
import { triggersRouter, runDueRandomTriggers, runUploadCompleteTriggers } from "./routes/triggers";
import { factoryStatusRouter } from "./routes/factory-status";
import { localModelsRouter } from "./routes/local-models";
import { dataHubRouter, runDueDataHubSchedules } from "./routes/data-hub";
import { APP_RUN_ID, logAppEvent, startIntervalScheduler } from "@repo/core";

const app = express();
app.use(express.json({ limit: "5mb" }));

app.use((req, res, next) => {
  const started = Date.now();
  res.on("finish", () => {
    logAppEvent("HTTP_REQUEST", {
      method: req.method,
      path: req.originalUrl,
      statusCode: res.statusCode,
      durationMs: Date.now() - started,
    });
  });
  next();
});

const publicDir = fileURLToPath(new URL("../public", import.meta.url));
const productShellDir = fileURLToPath(new URL("../../product-shell/src", import.meta.url));
app.use(express.static(publicDir));
app.use("/product", express.static(productShellDir));


app.use("/api/godmode", commandCentreRouter);
app.use("/api/admin", adminRouter);
app.use("/api/provider-accounts", providerAccountsRouter);
app.use("/api/triggers", triggersRouter);
app.use("/api/factory-status", factoryStatusRouter);
app.use("/api/local-models", localModelsRouter);
app.use("/api/data-hub", dataHubRouter);
app.use("/api/sessions", sessionsRouter);
app.use("/api", overviewRouter);

app.get("/health", (_req, res) => res.json({ ok: true }));

const port = Number(process.env.PORT ?? 3001);
app.listen(port, () => {
  console.log(`[Boardroom] Command Centre listening on http://localhost:${port}`);
  console.log(`[Boardroom] App run log id: ${APP_RUN_ID}`);
  logAppEvent("APP_STARTED", { port, url: `http://localhost:${port}` });
  startIntervalScheduler(runDueRandomTriggers, Number(process.env.BOARDROOM_TRIGGER_POLL_MS ?? 30_000));
  startIntervalScheduler(runUploadCompleteTriggers, Number(process.env.BOARDROOM_UPLOAD_TRIGGER_POLL_MS ?? 5_000));
  startIntervalScheduler(runDueDataHubSchedules, Number(process.env.BOARDROOM_DATAHUB_POLL_MS ?? 60_000));
});
