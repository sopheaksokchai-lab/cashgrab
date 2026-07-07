import express from "express";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const app = express();
const here = dirname(fileURLToPath(import.meta.url));
const boardroomApi = process.env.BOARDROOM_API_URL || "http://localhost:3001";
const port = Number(process.env.CHAT_MESSENGER_PORT || 3010);

app.use(express.json({ limit: "25mb" }));
app.use(express.static(join(here, "public")));

app.use("/api", async (req, res) => {
  try {
    const target = new URL(req.originalUrl, boardroomApi);
    const response = await fetch(target, {
      method: req.method,
      headers: {
        "content-type": req.headers["content-type"] || "application/json",
      },
      body: req.method === "GET" || req.method === "HEAD" ? undefined : JSON.stringify(req.body ?? {}),
    });
    const text = await response.text();
    res.status(response.status);
    res.type(response.headers.get("content-type") || "application/json");
    res.send(text);
  } catch (error) {
    res.status(502).json({
      error: "Cannot reach Boardroom server.",
      detail: error?.message || String(error),
      boardroomApi,
    });
  }
});

app.listen(port, () => {
  console.log(`[ChatMessenger] listening on http://localhost:${port}`);
  console.log(`[ChatMessenger] proxying Boardroom API at ${boardroomApi}`);
});
