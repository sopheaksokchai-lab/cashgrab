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
    id: "file_backup_worker",
    label: "File Backup Worker",
    description: "Python worker 1: watch/wait for new files in the Filedump folder and immediately copy a protected backup plus editable working copy into filedumpworkingdirectory.",
    parameters: objectSchema({
      sourceFolder: { type: "string", description: "Folder to listen to for new files. Defaults to C:\\Users\\raych\\OneDrive\\Documents\\filedump." },
      workingDirectory: { type: "string", description: "Where backup batches are written. Defaults to C:\\Users\\raych\\OneDrive\\Documents\\filedumpworkingdirectory." },
      batchId: { type: "string", description: "Optional batch ID. Defaults to timestamp plus source signature." },
      stableSeconds: { type: "number", description: "How briefly the folder must stop changing before copying." },
      timeoutSeconds: { type: "number", description: "Maximum wait time for new files." },
      pollSeconds: { type: "number", description: "Folder polling interval." },
      force: { type: "boolean", description: "Back up current folder contents even if signature was already seen." },
      pythonCommand: { type: "string", description: "Optional Python executable name/path. Defaults to python." },
    }),
  },
  {
    id: "file_list_generator_worker",
    label: "File List Generator Worker",
    description: "Python worker 2: scan a backed-up working copy, including subfolders, and create file IDs, file types, backup paths, working paths, and processing statuses.",
    parameters: objectSchema({
      workingDirectory: { type: "string", description: "Root filedumpworkingdirectory." },
      batchRoot: { type: "string", description: "Specific backup batch folder. Defaults to latest backup batch." },
      maxFiles: { type: "number", description: "Maximum files to list." },
      pythonCommand: { type: "string", description: "Optional Python executable name/path. Defaults to python." },
    }),
  },
  {
    id: "file_feeder_worker",
    label: "File Feeder Worker",
    description: "Python worker 3: Boardroom-visible loop coordinator. It emits the next file payload, then later consumes the File Processor result, updates the list, and emits the next file.",
    parameters: objectSchema({
      workingDirectory: { type: "string", description: "Root filedumpworkingdirectory." },
      listPath: { type: "string", description: "Specific file_list.json path. Defaults to latest list." },
      includeNonOffice: { type: "boolean", description: "Also send non-Office files to the agent." },
      pythonCommand: { type: "string", description: "Optional Python executable name/path. Defaults to python." },
    }),
  },
  {
    id: "file_migration_intake_worker",
    label: "File Migration Intake Worker",
    description: "Run the Python intake worker for a completed upload folder: wait for stability, back up originals, create a working copy, generate file IDs/types, and produce a dispatch queue for File Processor agents.",
    parameters: objectSchema({
      uploadPath: { type: "string", description: "Local or mounted path where the user's uploaded files/folders are visible." },
      userId: { type: "string", description: "Stable user/customer identifier." },
      storageRoot: { type: "string", description: "Where batch original/working/output folders should be stored." },
      batchId: { type: "string", description: "Optional batch ID. Defaults to the current workflow session ID." },
      worklistId: { type: "string", description: "Optional worklist ID. Defaults to userId + batchId." },
      storageUriPrefix: { type: "string", description: "Optional online storage URI prefix for hosted file references." },
      stableSeconds: { type: "number", description: "How long the upload folder must stop changing before backup begins." },
      timeoutSeconds: { type: "number", description: "Maximum time to wait for upload stability." },
      maxPreviewBytes: { type: "number", description: "Preview bytes to include for text-like files." },
      pythonCommand: { type: "string", description: "Optional Python executable name/path. Defaults to python." },
    }, ["uploadPath", "userId"]),
  },
  {
    id: "footbmac_assets_collector_worker",
    label: "FootbMac Assets Collector",
    description: "Run the headless Lineup Viewer Extract +++ flow for a football fixture: find the fixture, export full-squad icons, layouts, background, tactical board preview, and result metadata.",
    parameters: objectSchema({
      Fixture: { type: "string", description: "Fixture text from the previous agent, e.g. England vs Sweden." },
      matchfixture: { type: "string", description: "Fixture text alias." },
      fixture: { type: "string", description: "Fixture text alias." },
      homeTeam: { type: "string", description: "Optional home team name." },
      awayTeam: { type: "string", description: "Optional away team name." },
      homePrimaryColor: { type: "string", description: "Home primary/player fill color, e.g. #e63946." },
      homeSecondaryColor: { type: "string", description: "Home secondary/outline color, e.g. #ffffff." },
      awayPrimaryColor: { type: "string", description: "Away primary/player fill color, e.g. #457b9d." },
      awaySecondaryColor: { type: "string", description: "Away secondary/outline color, e.g. #ffffff." },
      fixtureId: { type: "string", description: "Optional Sportmonks fixture id if already known." },
      outputFolder: { type: "string", description: "Optional output folder. Blank uses FootbMac Working Dir\\session_<session id>." },
      boardBackground: { type: "string", description: "Tactical board background file or folder." },
      cleanOutput: { type: "boolean", description: "Remove known generated files in the output folder before export." },
      pythonCommand: { type: "string", description: "Optional Python executable name/path. Defaults to python." },
    }),
  },
  {
    id: "footbmac_afterfx_import_worker",
    label: "FootbMac AfterFX Importer",
    description: "Launch After Effects and run a generated JSX importer for FootbMac session assets: background.png, player/sub icons, and layout.json.",
    parameters: objectSchema({
      workingDirectory: { type: "string", description: "FootbMac asset folder. Blank uses the previous FootbMac output folder or FootbMac Working Dir\\session_<session id>." },
      layout: { type: "string", description: "Optional explicit layout JSON path." },
      afterEffectsExe: { type: "string", description: "Optional AfterFX.exe path. Defaults to auto-detect under C:\\Program Files\\Adobe or AFTERFX_EXE." },
      jsxOutput: { type: "string", description: "Optional generated JSX path. Defaults inside the FootbMac session folder." },
      projectOutput: { type: "string", description: "Optional .aep save path. Defaults to footbmac_afterfx_import.aep inside the FootbMac session folder." },
      resultOutput: { type: "string", description: "Optional AE-side result JSON path. Defaults inside the FootbMac session folder." },
      showAlert: { type: "boolean", description: "Show an After Effects alert when import completes." },
      wait: { type: "boolean", description: "Wait briefly for After Effects process. Defaults false so the worker returns after launch." },
      dryRun: { type: "boolean", description: "Generate JSX and validate assets without launching After Effects." },
      timeoutSeconds: { type: "number", description: "Wait timeout when wait is true." },
      pythonCommand: { type: "string", description: "Optional Python executable name/path. Defaults to python." },
    }),
  },
  {
    id: "footbmac_movement_prompt_writer",
    label: "FootbMac Movement Prompt Writer",
    description: "Interactive FootbMac tool node: opens a small prompt box and emits the human movement command into the visible workflow graph.",
    parameters: objectSchema({
      promptBoxDescription: { type: "string", description: "Optional short instruction shown inside the floating prompt box." },
    }),
  },
  {
    id: "footbmac_move_prompt_2",
    label: "FootbMac Move Prompt 2",
    description: "Second FootbMac live prompt tool node. Uses the same floating prompt surface, while leaving the original Movement Prompt Writer untouched.",
    parameters: objectSchema({
      promptBoxDescription: { type: "string", description: "Optional short instruction shown inside the floating prompt box." },
      autoAcknowledgeAeCompatibility: { type: "boolean", description: "Allow connected AE workers to auto-click the Adobe compatibility warning when present." },
      aeReadyProbe: { type: "boolean", description: "Prefer a real JSX readiness probe before AE import/apply work continues." },
    }),
  },
  {
    id: "footbmac_afterfx_movement_applier",
    label: "FootbMac AfterFX Movement Applier",
    description: "Launch After Effects and apply a FootbMac movement JSON file to the active/imported tactical board comp.",
    parameters: objectSchema({
      movementJsonPath: { type: "string", description: "Movement JSON path. Usually received from FootbMac Movement Prompt Writer." },
      workingDirectory: { type: "string", description: "FootbMac working folder. Blank uses the previous FootbMac output folder or FootbMac Working Dir\\session_<session id>." },
      projectPath: { type: "string", description: "Optional .aep project to open before applying movement. Defaults to footbmac_afterfx_import.aep inside the FootbMac session folder." },
      afterEffectsExe: { type: "string", description: "Optional AfterFX.exe path. Defaults to auto-detect under C:\\Program Files\\Adobe or AFTERFX_EXE." },
      jsxOutput: { type: "string", description: "Optional generated JSX path. Defaults inside the FootbMac session folder." },
      resultOutput: { type: "string", description: "Optional AE-side result JSON path. Defaults inside the FootbMac session folder." },
      wait: { type: "boolean", description: "Wait for After Effects process to exit. Defaults false." },
      dryRun: { type: "boolean", description: "Generate JSX and validate the movement JSON without launching After Effects." },
      timeoutSeconds: { type: "number", description: "Wait timeout when wait is true." },
      pythonCommand: { type: "string", description: "Optional Python executable name/path. Defaults to python." },
    }),
  },
  {
    id: "footbmac_animation_json_writer",
    label: "FootbMac Animation JSON Writer",
    description: "Write Animation JSON Maker output as footbmac_movement.json inside the current FootbMac working folder.",
    parameters: objectSchema({
      workingDirectory: { type: "string", description: "FootbMac working folder. Blank uses FootbMac Working Dir\\session_<session id>." },
      outputFolder: { type: "string", description: "FootbMac working folder alias." },
      fileName: { type: "string", description: "Movement JSON file name. Defaults to footbmac_movement.json." },
      pythonCommand: { type: "string", description: "Optional Python executable name/path. Defaults to python." },
    }),
  },
  {
    id: "footbmac_scene_prompt_feeder",
    label: "FootbMac Scene Prompt Feeder",
    description: "Split loose Anthropic scene-planner output into one explicit per-scene prompt for Animation JSON Maker, preserving scenes with no movement.",
    parameters: objectSchema({
      workingDirectory: { type: "string", description: "FootbMac working folder. Blank uses FootbMac Working Dir\\session_<session id>." },
      outputFolder: { type: "string", description: "FootbMac working folder alias." },
      mode: { type: "string", enum: ["prompt", "scene_objects"], description: "prompt creates old per-scene text prompts; scene_objects passes only scene_title, description, starting_position, ending_position JSON objects." },
      coordinateContext: { type: "string", description: "Optional coordinate and slot-mapping context to include in every per-scene prompt." },
      pythonCommand: { type: "string", description: "Optional Python executable name/path. Defaults to python." },
    }),
  },
  {
    id: "footbmac_scene_prompt_feeder_ball",
      label: "FootbMac Scene Prompt Feeder Ball",
      description: "Create ball-only scene prompts after layout/movement JSON exists, or merge all-scene marker-based ball JSON into scene movement files.",
      parameters: objectSchema({
        workingDirectory: { type: "string", description: "FootbMac working folder. Blank uses FootbMac Working Dir\\session_<session id>." },
        outputFolder: { type: "string", description: "FootbMac working folder alias." },
        mode: { type: "string", enum: ["plan", "prompt", "prompt_all", "apply"], description: "plan creates the all-scene ball-planner prompt; prompt/prompt_all are legacy per-scene prompt modes; apply merges all-scene ballMarkers into movement JSON." },
        pythonCommand: { type: "string", description: "Optional Python executable name/path. Defaults to python." },
      }),
    },
  {
    id: "footbmac_scene_pair_splitter",
    label: "FootbMac Scene Pair Splitter",
    description: "Split Animation JSON Maker scene/base-position output into one layout JSON and one movement JSON per base position, preserving empty movement files so scene indexes never drift.",
    parameters: objectSchema({
      workingDirectory: { type: "string", description: "FootbMac working folder. Blank uses FootbMac Working Dir\\session_<session id>." },
      outputFolder: { type: "string", description: "FootbMac working folder alias." },
      mode: { type: "string", enum: ["base_positions", "start_end"], description: "base_positions uses old base_positions/movements input; start_end writes starting_position as layout and middle-motion JSON as movement." },
      movementDuration: { type: "number", description: "Default duration for each per-scene movement JSON. Defaults to 2.5 seconds." },
      pythonCommand: { type: "string", description: "Optional Python executable name/path. Defaults to python." },
    }),
  },
  {
    id: "footbmac_mp4_batch_renderer",
    label: "FootbMac MP4 Batch Renderer",
    description: "Render completed FootBMac scene layout/movement pairs directly to one MP4 per scene without After Effects.",
    parameters: objectSchema({
      workingDirectory: { type: "string", description: "FootbMac working folder containing background.png, player icons, and scene_pairs." },
      outputFolder: { type: "string", description: "FootbMac working folder alias." },
      outputDirectory: { type: "string", description: "Where scene MP4 files are written. Defaults to scene_pairs\\renders." },
      expectedSceneCount: { type: "number", description: "Expected number of scene layouts. Defaults from scene_prompt_feeder_manifest.json." },
      waitTimeoutSeconds: { type: "number", description: "How long to wait for all layout files. Defaults 1800." },
      fps: { type: "number", description: "Frames per second. Defaults 30." },
      crf: { type: "number", description: "H.264 quality value. Lower is better. Defaults 18." },
      preset: { type: "string", description: "ffmpeg x264 preset. Defaults medium." },
      sceneDurationSeconds: { type: "number", description: "Static scene duration. Defaults 4." },
      holdLastFrameSeconds: { type: "number", description: "Extra hold after movement. Defaults 0.5." },
      supersampling: { type: "number", description: "Internal render scale before downsampling. Defaults 2." },
      ffmpegPath: { type: "string", description: "Optional ffmpeg executable path. Defaults PATH or C:\\ffmpeg\\bin\\ffmpeg.exe." },
      pythonCommand: { type: "string", description: "Optional Python executable name/path. Defaults to python." },
    }),
  },
  {
    id: "folder_inventory_parser",
    label: "Folder Inventory Parser",
    description: "Scan a folder tree and create a compact manifest of new folders, files, file types, sizes, dates, hashes, and small text previews for LLM delegation planning.",
    parameters: objectSchema({
      action: { type: "string", enum: ["scan", "claim_next", "mark_processed", "mark_failed", "status", "reset"], description: "scan creates/updates the queue; claim_next returns one unprocessed file; mark_processed/mark_failed updates that file." },
      worklistId: { type: "string", description: "Stable ID for this folder-processing queue." },
      rootPath: { type: "string", description: "Absolute folder path to scan." },
      rootPaths: { type: "array", items: { type: "string" }, description: "Multiple absolute folder paths to scan." },
      fileId: { type: "string", description: "File ID returned by claim_next, used by mark_processed or mark_failed." },
      outputPath: { type: "string", description: "Edited output file path to record when marking processed." },
      outputSummary: { type: "string", description: "Short processing/edit summary to record when marking processed." },
      error: { type: "string", description: "Failure reason to record when marking failed." },
      newSince: { type: "string", description: "Optional ISO date. Files/folders modified after this are marked new." },
      maxDepth: { type: "number" },
      maxFiles: { type: "number" },
      maxFolders: { type: "number" },
      maxPreviewBytes: { type: "number" },
      maxPreviewFiles: { type: "number" },
      hashMode: { type: "string", enum: ["none", "small", "all"] },
      includeHidden: { type: "boolean" },
      includeExtensions: { type: "array", items: { type: "string" } },
      excludeExtensions: { type: "array", items: { type: "string" } },
      excludeNames: { type: "array", items: { type: "string" } },
    }),
  },
  {
    id: "read_docx_text",
    label: "Read Word Text",
    description: "Open a DOCX file and return indexed paragraphs so an agent can decide exact paragraph-level edits.",
    parameters: objectSchema({
      filePath: { type: "string", description: "Absolute path to the .docx file to read." },
    }, ["filePath"]),
  },
  {
    id: "read_docx_metadata",
    label: "Read Word Metadata",
    description: "Open a DOCX file and return document metadata such as creation date, modified date, creator, and last modified by.",
    parameters: objectSchema({
      filePath: { type: "string", description: "Absolute path to the .docx file to inspect." },
    }, ["filePath"]),
  },
  {
    id: "read_file_metadata",
    label: "Read File Metadata",
    description: "Read universal file metadata for any file: filesystem created/modified dates, plus internal Office metadata for DOCX, XLSX, and PPTX when available.",
    parameters: objectSchema({
      filePath: { type: "string", description: "Absolute path to the file to inspect." },
    }, ["filePath"]),
  },
  {
    id: "edit_docx_paragraphs",
    label: "Edit Word Paragraphs",
    description: "Edit a DOCX file by indexed paragraphs from read_docx_text, optionally prepend/append text, and save in place by default.",
    parameters: objectSchema({
      filePath: { type: "string", description: "Absolute path to the .docx file to edit." },
      outputPath: { type: "string", description: "Optional output path only when saveInPlace is false. By default, saves over filePath." },
      saveInPlace: { type: "boolean", description: "Overwrite filePath. Defaults to true for this tool." },
      appendCreatedDateToFilename: { type: "boolean", description: "Rename final file by appending the DOCX created date as ddmmyy before .docx, removing the old working file." },
      paragraphEdits: {
        type: "array",
        items: {
          type: "object",
          properties: {
            index: { type: "number" },
            text: { type: "string" },
          },
          required: ["index", "text"],
          additionalProperties: false,
        },
      },
      prependText: { type: "string", description: "Optional paragraph to insert at the top of the document." },
      appendText: { type: "string", description: "Optional paragraph to append near the end of the document." },
      replacements: {
        type: "array",
        items: {
          type: "object",
          properties: {
            find: { type: "string" },
            replace: { type: "string" },
          },
          required: ["find", "replace"],
          additionalProperties: false,
        },
      },
    }, ["filePath"]),
  },
  {
    id: "verify_docx_changed",
    label: "Verify Word Changed",
    description: "Compare original/backup DOCX against edited DOCX and report whether file bytes and extracted text changed.",
    parameters: objectSchema({
      originalPath: { type: "string", description: "Original or backup .docx path." },
      beforePath: { type: "string", description: "Alias for originalPath." },
      outputPath: { type: "string", description: "Edited .docx path." },
      afterPath: { type: "string", description: "Alias for outputPath." },
      filePath: { type: "string", description: "Edited file path if outputPath is omitted." },
    }),
  },
  {
    id: "read_xlsx_text",
    label: "Read Excel Text",
    description: "Open an XLSX file and return indexed text items from shared strings and worksheets.",
    parameters: objectSchema({
      filePath: { type: "string", description: "Absolute path to the .xlsx file to read." },
    }, ["filePath"]),
  },
  {
    id: "edit_xlsx_text",
    label: "Edit Excel Text",
    description: "Edit XLSX indexed text items from read_xlsx_text, apply replacements/sheet renames, and save in place by default.",
    parameters: objectSchema({
      filePath: { type: "string", description: "Absolute path to the .xlsx file to edit." },
      outputPath: { type: "string", description: "Optional output path. If omitted, saves over filePath." },
      saveInPlace: { type: "boolean", description: "Overwrite filePath. Defaults to true for this tool." },
      textEdits: {
        type: "array",
        items: {
          type: "object",
          properties: {
            index: { type: "number" },
            text: { type: "string" },
          },
          required: ["index", "text"],
          additionalProperties: false,
        },
      },
      replacements: {
        type: "array",
        items: {
          type: "object",
          properties: {
            find: { type: "string" },
            replace: { type: "string" },
          },
          required: ["find", "replace"],
          additionalProperties: false,
        },
      },
      sheetRenames: { type: "object", additionalProperties: { type: "string" } },
    }, ["filePath"]),
  },
  {
    id: "verify_xlsx_changed",
    label: "Verify Excel Changed",
    description: "Compare original/backup XLSX against edited XLSX and report whether file bytes and extracted text changed.",
    parameters: objectSchema({
      originalPath: { type: "string" },
      beforePath: { type: "string" },
      outputPath: { type: "string" },
      afterPath: { type: "string" },
      filePath: { type: "string" },
    }),
  },
  {
    id: "read_pptx_text",
    label: "Read PowerPoint Text",
    description: "Open a PPTX file and return indexed slide/notes text items.",
    parameters: objectSchema({
      filePath: { type: "string", description: "Absolute path to the .pptx file to read." },
    }, ["filePath"]),
  },
  {
    id: "edit_pptx_text",
    label: "Edit PowerPoint Text",
    description: "Edit PPTX indexed text items from read_pptx_text, apply replacements, and save in place by default.",
    parameters: objectSchema({
      filePath: { type: "string", description: "Absolute path to the .pptx file to edit." },
      outputPath: { type: "string", description: "Optional output path. If omitted, saves over filePath." },
      saveInPlace: { type: "boolean", description: "Overwrite filePath. Defaults to true for this tool." },
      textEdits: {
        type: "array",
        items: {
          type: "object",
          properties: {
            index: { type: "number" },
            text: { type: "string" },
          },
          required: ["index", "text"],
          additionalProperties: false,
        },
      },
      replacements: {
        type: "array",
        items: {
          type: "object",
          properties: {
            find: { type: "string" },
            replace: { type: "string" },
          },
          required: ["find", "replace"],
          additionalProperties: false,
        },
      },
    }, ["filePath"]),
  },
  {
    id: "verify_pptx_changed",
    label: "Verify PowerPoint Changed",
    description: "Compare original/backup PPTX against edited PPTX and report whether file bytes and extracted text changed.",
    parameters: objectSchema({
      originalPath: { type: "string" },
      beforePath: { type: "string" },
      outputPath: { type: "string" },
      afterPath: { type: "string" },
      filePath: { type: "string" },
    }),
  },
  {
    id: "read_plain_file",
    label: "Read Plain File",
    description: "Read editable plain-text style files such as TXT, Markdown, JSON, CSV, HTML, XML, and RTF.",
    parameters: objectSchema({
      filePath: { type: "string", description: "Absolute path to the file to read." },
      maxBytes: { type: "number", description: "Maximum bytes to return in the tool payload. Defaults to 200000." },
    }, ["filePath"]),
  },
  {
    id: "write_plain_file",
    label: "Write Plain File",
    description: "Create or overwrite TXT, Markdown, JSON, CSV, HTML, XML, or RTF files at an absolute path.",
    parameters: objectSchema({
      filePath: { type: "string", description: "Absolute path where the file should be written." },
      text: { type: "string", description: "Full text content to write." },
      createParentDirectories: { type: "boolean", description: "Create missing parent folders. Defaults to true." },
    }, ["filePath", "text"]),
  },
  {
    id: "edit_plain_file",
    label: "Edit Plain File",
    description: "Edit TXT, Markdown, JSON, CSV, HTML, XML, or RTF files by replacing full text, explicit replacements, prepend/append text, and save in place by default.",
    parameters: objectSchema({
      filePath: { type: "string", description: "Absolute path to the file to edit." },
      outputPath: { type: "string", description: "Optional output path only when saveInPlace is false. By default, saves over filePath." },
      saveInPlace: { type: "boolean", description: "Overwrite filePath. Defaults to true." },
      text: { type: "string", description: "Optional full replacement text for the file." },
      prependText: { type: "string", description: "Optional text to insert at the top." },
      appendText: { type: "string", description: "Optional text to append at the end." },
      renameTo: { type: "string", description: "Optional new filename when saving in place. Directory is kept the same." },
      replacements: {
        type: "array",
        items: {
          type: "object",
          properties: {
            find: { type: "string" },
            replace: { type: "string" },
          },
          required: ["find", "replace"],
          additionalProperties: false,
        },
      },
    }, ["filePath"]),
  },
  {
    id: "verify_plain_file_changed",
    label: "Verify Plain File Changed",
    description: "Compare original/backup plain file against edited plain file and report whether file bytes changed.",
    parameters: objectSchema({
      originalPath: { type: "string", description: "Original or backup file path." },
      beforePath: { type: "string", description: "Alias for originalPath." },
      outputPath: { type: "string", description: "Edited file path." },
      afterPath: { type: "string", description: "Alias for outputPath." },
      filePath: { type: "string", description: "Edited file path if outputPath is omitted." },
    }),
  },
  {
    id: "edit_docx_file",
    label: "Edit Word File",
    description: "Open an existing DOCX file, apply explicit literal text replacements, paragraph edits, optional prepend/append text, then write an edited file.",
    parameters: objectSchema({
      filePath: { type: "string", description: "Absolute path to the .docx file to edit." },
      outputPath: { type: "string", description: "Optional output path only when saveInPlace is false. By default, saves over filePath." },
      title: { type: "string", description: "Optional artifact title." },
      saveInPlace: { type: "boolean", description: "Overwrite filePath instead of writing filename.edited.docx." },
      appendCreatedDateToFilename: { type: "boolean", description: "Rename final file by appending the DOCX created date as ddmmyy before .docx, removing the old working file." },
      prependText: { type: "string", description: "Optional paragraph to insert at the top of the document." },
      paragraphEdits: {
        type: "array",
        items: {
          type: "object",
          properties: {
            index: { type: "number" },
            text: { type: "string" },
          },
          required: ["index", "text"],
          additionalProperties: false,
        },
      },
      replacements: {
        type: "array",
        items: {
          type: "object",
          properties: {
            find: { type: "string" },
            replace: { type: "string" },
          },
          required: ["find", "replace"],
          additionalProperties: false,
        },
      },
      appendText: { type: "string", description: "Optional paragraph to append near the end of the document body." },
    }, ["filePath"]),
  },
  {
    id: "edit_xlsx_file",
    label: "Edit Excel File",
    description: "Open an existing XLSX file, apply indexed text edits, explicit text replacements, and optional sheet renames, then write an edited file.",
    parameters: objectSchema({
      filePath: { type: "string", description: "Absolute path to the .xlsx file to edit." },
      outputPath: { type: "string", description: "Optional output path only when saveInPlace is false. By default, saves over filePath." },
      title: { type: "string", description: "Optional artifact title." },
      saveInPlace: { type: "boolean", description: "Overwrite filePath instead of writing filename.edited.xlsx." },
      textEdits: {
        type: "array",
        items: {
          type: "object",
          properties: {
            index: { type: "number" },
            text: { type: "string" },
          },
          required: ["index", "text"],
          additionalProperties: false,
        },
      },
      replacements: {
        type: "array",
        items: {
          type: "object",
          properties: {
            find: { type: "string" },
            replace: { type: "string" },
          },
          required: ["find", "replace"],
          additionalProperties: false,
        },
      },
      sheetRenames: {
        type: "object",
        additionalProperties: { type: "string" },
        description: "Map of existing sheet name to replacement sheet name.",
      },
    }, ["filePath"]),
  },
  {
    id: "edit_pptx_file",
    label: "Edit PowerPoint File",
    description: "Open an existing PPTX file, apply indexed text edits or literal replacements in slides/notes, then write an edited file.",
    parameters: objectSchema({
      filePath: { type: "string", description: "Absolute path to the .pptx file to edit." },
      outputPath: { type: "string", description: "Optional output path only when saveInPlace is false. By default, saves over filePath." },
      title: { type: "string", description: "Optional artifact title." },
      saveInPlace: { type: "boolean", description: "Overwrite filePath instead of writing filename.edited.pptx." },
      textEdits: {
        type: "array",
        items: {
          type: "object",
          properties: {
            index: { type: "number" },
            text: { type: "string" },
          },
          required: ["index", "text"],
          additionalProperties: false,
        },
      },
      replacements: {
        type: "array",
        items: {
          type: "object",
          properties: {
            find: { type: "string" },
            replace: { type: "string" },
          },
          required: ["find", "replace"],
          additionalProperties: false,
        },
      },
    }, ["filePath"]),
  },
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
