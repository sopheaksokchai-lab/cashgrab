export interface BoardroomTool {
  id: string;
  label: string;
  description: string;
  parameters: Record<string, any>;
}

const objectSchema = (properties: Record<string, any>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

export const BOARDROOM_TOOLS: BoardroomTool[] = [
  {
    id: "create_chart_artifact",
    label: "Create Chart",
    description: "Create an SVG chart artifact for comparisons, trends, rankings, market share, forecasts, and financial metrics.",
    parameters: objectSchema({
      chart_type: { type: "string", enum: ["bar", "line", "pie", "donut", "scatter", "waterfall", "funnel", "heatmap", "treemap", "radar"] },
      title: { type: "string" },
      data: { type: "array", items: { type: "object" } },
      x_key: { type: "string" },
      y_key: { type: "string" },
      series_key: { type: "string" },
    }, ["chart_type", "title", "data"]),
  },
  {
    id: "create_diagram_artifact",
    label: "Create Diagram",
    description: "Create a diagram artifact from Mermaid text or structured nodes/edges for flows, org charts, workflow maps, value chains, and supply chains.",
    parameters: objectSchema({
      diagram_type: { type: "string", enum: ["mermaid", "flowchart", "org_chart", "workflow", "process_map", "value_chain", "supply_chain", "network_graph"] },
      title: { type: "string" },
      mermaid: { type: "string" },
      nodes: { type: "array", items: { type: "object" } },
      edges: { type: "array", items: { type: "object" } },
    }, ["diagram_type", "title"]),
  },
  {
    id: "create_table_artifact",
    label: "Create Table",
    description: "Create clean CSV and JSON table artifacts from structured rows.",
    parameters: objectSchema({
      title: { type: "string" },
      rows: { type: "array", items: { type: "object" } },
      columns: { type: "array", items: { type: "string" } },
      sort_by: { type: "string" },
    }, ["title", "rows"]),
  },
  {
    id: "create_map_artifact",
    label: "Create Map",
    description: "Create a map specification artifact for choropleth, pin, regional, or heat map visuals.",
    parameters: objectSchema({
      map_type: { type: "string", enum: ["choropleth", "pin_map", "region_map", "heat_map"] },
      title: { type: "string" },
      geography: { type: "string" },
      data: { type: "array", items: { type: "object" } },
    }, ["map_type", "title", "data"]),
  },
  {
    id: "create_image_artifact",
    label: "Create Image",
    description: "Create an image-generation request artifact and SVG prompt card. Use when a real visual image should be generated or designed.",
    parameters: objectSchema({
      prompt: { type: "string" },
      size: { type: "string", enum: ["1024x1024", "1536x1024", "1024x1536"] },
      format: { type: "string", enum: ["png", "jpg", "webp", "svg"] },
      style: { type: "string" },
      reference_artifact_id: { type: "string" },
    }, ["prompt"]),
  },
  {
    id: "create_photoshop_artifact",
    label: "Create Photoshop Package",
    description: "Create a Photoshop-ready layered design spec and JSX script package. Use for PSD/layered creative work.",
    parameters: objectSchema({
      title: { type: "string" },
      canvas: { type: "object" },
      layers: { type: "array", items: { type: "object" } },
      notes: { type: "string" },
    }, ["title", "layers"]),
  },
  {
    id: "create_pdf_report",
    label: "Create PDF Report",
    description: "Create a multi-page PDF report artifact from report sections, tables, charts, and narrative text.",
    parameters: objectSchema({
      title: { type: "string" },
      sections: { type: "array", items: { type: "object" } },
      summary: { type: "string" },
      style: { type: "string" },
    }, ["title", "sections"]),
  },
  {
    id: "create_docx_report",
    label: "Create Word Report",
    description: "Create an editable DOCX report with headings, paragraphs, and tables.",
    parameters: objectSchema({
      title: { type: "string" },
      sections: { type: "array", items: { type: "object" } },
      summary: { type: "string" },
    }, ["title", "sections"]),
  },
  {
    id: "create_xlsx_workbook",
    label: "Create Excel Workbook",
    description: "Create spreadsheet-ready CSV/JSON workbook artifacts with sheets, rows, and columns.",
    parameters: objectSchema({
      title: { type: "string" },
      sheets: { type: "array", items: { type: "object" } },
    }, ["title", "sheets"]),
  },
  {
    id: "create_pptx_deck",
    label: "Create Slide Deck",
    description: "Create a presentation deck specification artifact for later PPTX rendering.",
    parameters: objectSchema({
      title: { type: "string" },
      slides: { type: "array", items: { type: "object" } },
      style: { type: "string" },
    }, ["title", "slides"]),
  },
  {
    id: "create_audio_artifact",
    label: "Create Audio",
    description: "Create an audio production spec artifact for narration, voiceover, or sound design.",
    parameters: objectSchema({
      script: { type: "string" },
      voice: { type: "string" },
      format: { type: "string", enum: ["mp3", "wav", "flac"] },
      speed: { type: "number" },
    }, ["script"]),
  },
  {
    id: "create_video_artifact",
    label: "Create Video",
    description: "Create a video production spec artifact for MP4 assembly from storyboard, images, audio, captions, overlays, and timing.",
    parameters: objectSchema({
      title: { type: "string" },
      storyboard: { type: "array", items: { type: "object" } },
      assets: { type: "array", items: { type: "string" } },
      resolution: { type: "string", enum: ["1080p", "4k", "vertical_1080x1920"] },
    }, ["title", "storyboard"]),
  },
  {
    id: "create_market_visual_pack",
    label: "Create Market Visual Pack",
    description: "Create a bundle of market report visuals: KPI cards, charts, matrices, maps, source panels, and executive summary visuals.",
    parameters: objectSchema({
      title: { type: "string" },
      brief: { type: "string" },
      data: { type: "object" },
      visuals_requested: { type: "array", items: { type: "string" } },
    }, ["title", "brief"]),
  },
];

export function boardroomToolById(id: string) {
  return BOARDROOM_TOOLS.find((tool) => tool.id === id);
}

export function selectedBoardroomTools(ids: string[] = []) {
  const selected = new Set(ids);
  return BOARDROOM_TOOLS.filter((tool) => selected.has(tool.id));
}

export function toOpenAiToolSchemas(ids: string[] = []) {
  return selectedBoardroomTools(ids).map((tool) => ({
    type: "function",
    function: {
      name: tool.id,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}
