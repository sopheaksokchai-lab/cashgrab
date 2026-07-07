import { Router } from "express";

export const localModelsRouter = Router();

function ollamaBaseUrl() {
  return (process.env.OLLAMA_BASE_URL || "http://localhost:11434").replace(/\/$/, "");
}

localModelsRouter.get("/", async (_req, res) => {
  try {
    const response = await fetch(ollamaBaseUrl() + "/api/tags");
    const data: any = await response.json();
    if (!response.ok) return res.status(response.status).json({ error: data?.error || response.statusText, models: [] });
    const models = Array.isArray(data?.models)
      ? data.models.map((model: any) => ({
          name: model.name,
          size: model.size,
          modifiedAt: model.modified_at,
        })).filter((model: any) => model.name)
      : [];
    res.json({ models });
  } catch (error: any) {
    res.json({ models: [], error: error?.message ?? "Ollama is not reachable." });
  }
});
