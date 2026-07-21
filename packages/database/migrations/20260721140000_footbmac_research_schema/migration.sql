-- CreateTable
CREATE TABLE "FootbMacResearchRun" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT,
    "workflowId" TEXT,
    "taskId" TEXT,
    "agentId" TEXT,
    "fixturePrompt" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'created',
    "modelName" TEXT,
    "allowedTools" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "toolConfig" JSONB,
    "inputPayload" JSONB,
    "outputPayload" JSONB,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FootbMacResearchRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacFixture" (
    "id" TEXT NOT NULL,
    "fixtureKey" TEXT NOT NULL,
    "fixturePrompt" TEXT,
    "homeTeam" TEXT NOT NULL,
    "awayTeam" TEXT NOT NULL,
    "competition" TEXT NOT NULL,
    "year" TEXT NOT NULL,
    "matchDate" TIMESTAMP(3),
    "stage" TEXT,
    "venue" TEXT,
    "finalScore" TEXT,
    "homeScore" INTEGER,
    "awayScore" INTEGER,
    "neutralVenue" BOOLEAN,
    "canonicalState" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FootbMacFixture_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacSource" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "platform" TEXT NOT NULL DEFAULT 'Web',
    "baseUrl" TEXT NOT NULL,
    "sourceGroup" TEXT NOT NULL DEFAULT 'general',
    "priority" INTEGER NOT NULL DEFAULT 0,
    "notes" TEXT NOT NULL DEFAULT '',
    "searchTemplates" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FootbMacSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacPhase" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,

    CONSTRAINT "FootbMacPhase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacAnalysisType" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,

    CONSTRAINT "FootbMacAnalysisType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacEventType" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,

    CONSTRAINT "FootbMacEventType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacAssignmentStatus" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,

    CONSTRAINT "FootbMacAssignmentStatus_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacRecordType" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,

    CONSTRAINT "FootbMacRecordType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacPageType" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,

    CONSTRAINT "FootbMacPageType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacAccessStatus" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,

    CONSTRAINT "FootbMacAccessStatus_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacSourceIssueType" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,

    CONSTRAINT "FootbMacSourceIssueType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacArtifactType" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,

    CONSTRAINT "FootbMacArtifactType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacExtractionMethod" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,

    CONSTRAINT "FootbMacExtractionMethod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacSourceSearchAttempt" (
    "id" TEXT NOT NULL,
    "runId" TEXT,
    "fixtureId" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "query" TEXT NOT NULL,
    "toolUsed" TEXT NOT NULL,
    "searchEngine" TEXT,
    "statusId" TEXT NOT NULL DEFAULT 'found',
    "resultCount" INTEGER NOT NULL DEFAULT 0,
    "selectedUrl" TEXT,
    "rejectionReason" TEXT,
    "rawResults" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FootbMacSourceSearchAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacSourcePage" (
    "id" TEXT NOT NULL,
    "fixtureId" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "searchAttemptId" TEXT,
    "url" TEXT NOT NULL,
    "canonicalUrl" TEXT,
    "title" TEXT,
    "author" TEXT,
    "publishedAt" TIMESTAMP(3),
    "pageTypeId" TEXT NOT NULL DEFAULT 'unknown',
    "accessStatusId" TEXT NOT NULL DEFAULT 'found',
    "exactFixtureMatch" BOOLEAN NOT NULL DEFAULT false,
    "sourceMatchConfidence" DOUBLE PRECISION,
    "sourceMetadata" JSONB,
    "fetchedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FootbMacSourcePage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacRawSourceArtifact" (
    "id" TEXT NOT NULL,
    "sourcePageId" TEXT NOT NULL,
    "artifactTypeId" TEXT NOT NULL,
    "storagePath" TEXT,
    "contentHash" TEXT,
    "byteLength" INTEGER,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FootbMacRawSourceArtifact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacRawSourceText" (
    "id" TEXT NOT NULL,
    "sourcePageId" TEXT NOT NULL,
    "extractionMethodId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "textHash" TEXT,
    "charCount" INTEGER,
    "language" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FootbMacRawSourceText_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacSourceFragment" (
    "id" TEXT NOT NULL,
    "sourcePageId" TEXT NOT NULL,
    "rawSourceTextId" TEXT,
    "fragmentIndex" INTEGER NOT NULL,
    "sectionTitle" TEXT,
    "fragmentText" TEXT NOT NULL,
    "fragmentHash" TEXT,
    "assignmentStatusId" TEXT NOT NULL DEFAULT 'unassigned',
    "primaryRecordTypeId" TEXT,
    "confidence" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FootbMacSourceFragment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacMatchMetadataBlock" (
    "id" TEXT NOT NULL,
    "fixtureId" TEXT NOT NULL,
    "sourcePageId" TEXT,
    "sourceFragmentId" TEXT,
    "homeTeam" TEXT,
    "awayTeam" TEXT,
    "competition" TEXT,
    "year" TEXT,
    "stage" TEXT,
    "matchDate" TIMESTAMP(3),
    "venue" TEXT,
    "score" TEXT,
    "quoteText" TEXT,
    "sourceUrl" TEXT,
    "confidence" DOUBLE PRECISION,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FootbMacMatchMetadataBlock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacMatchEvent" (
    "id" TEXT NOT NULL,
    "fixtureId" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "eventTypeId" TEXT NOT NULL,
    "minute" TEXT,
    "phaseId" TEXT,
    "team" TEXT,
    "player" TEXT,
    "eventSummary" TEXT NOT NULL,
    "sourcePageId" TEXT,
    "sourceFragmentId" TEXT,
    "quoteText" TEXT,
    "sourceUrl" TEXT,
    "confidence" DOUBLE PRECISION,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FootbMacMatchEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacAnalysisBlock" (
    "id" TEXT NOT NULL,
    "fixtureId" TEXT NOT NULL,
    "sourcePageId" TEXT,
    "sourceFragmentId" TEXT,
    "analysisTypeId" TEXT NOT NULL,
    "phaseId" TEXT NOT NULL,
    "timeAnchor" TEXT,
    "eventId" TEXT,
    "eventLink" TEXT,
    "team" TEXT,
    "claim" TEXT NOT NULL,
    "evidenceSummary" TEXT,
    "quoteText" TEXT,
    "sourceUrl" TEXT,
    "confidence" DOUBLE PRECISION,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FootbMacAnalysisBlock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacTeamSheet" (
    "id" TEXT NOT NULL,
    "fixtureId" TEXT NOT NULL,
    "sourcePageId" TEXT,
    "sourceFragmentId" TEXT,
    "teamName" TEXT NOT NULL,
    "side" TEXT,
    "formation" TEXT,
    "defenders" INTEGER,
    "midfielders" INTEGER,
    "forwards" INTEGER,
    "baseShape" TEXT,
    "lineup" JSONB,
    "quoteText" TEXT,
    "sourceUrl" TEXT,
    "confidence" DOUBLE PRECISION,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FootbMacTeamSheet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacStatsBlock" (
    "id" TEXT NOT NULL,
    "fixtureId" TEXT NOT NULL,
    "sourcePageId" TEXT,
    "sourceFragmentId" TEXT,
    "phaseId" TEXT,
    "timeAnchor" TEXT,
    "teamName" TEXT,
    "statName" TEXT NOT NULL,
    "statValue" TEXT NOT NULL,
    "numericValue" DOUBLE PRECISION,
    "statUnit" TEXT,
    "quoteText" TEXT,
    "sourceUrl" TEXT,
    "confidence" DOUBLE PRECISION,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FootbMacStatsBlock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacVisualEvidence" (
    "id" TEXT NOT NULL,
    "fixtureId" TEXT NOT NULL,
    "sourcePageId" TEXT,
    "sourceFragmentId" TEXT,
    "artifactId" TEXT,
    "phaseId" TEXT,
    "eventId" TEXT,
    "evidenceType" TEXT NOT NULL,
    "caption" TEXT,
    "description" TEXT,
    "sourceUrl" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FootbMacVisualEvidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacSourceAudit" (
    "id" TEXT NOT NULL,
    "runId" TEXT,
    "fixtureId" TEXT,
    "sourceId" TEXT,
    "sourcePageId" TEXT,
    "accessStatusId" TEXT NOT NULL,
    "issueTypeId" TEXT,
    "message" TEXT NOT NULL,
    "details" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FootbMacSourceAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FootbMacScriptWriterPacket" (
    "id" TEXT NOT NULL,
    "fixtureId" TEXT NOT NULL,
    "runId" TEXT,
    "packetType" TEXT NOT NULL DEFAULT 'script_writer_input',
    "status" TEXT NOT NULL DEFAULT 'created',
    "payload" JSONB NOT NULL,
    "storagePath" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FootbMacScriptWriterPacket_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FootbMacResearchRun_sessionId_idx" ON "FootbMacResearchRun"("sessionId");

-- CreateIndex
CREATE INDEX "FootbMacResearchRun_workflowId_idx" ON "FootbMacResearchRun"("workflowId");

-- CreateIndex
CREATE INDEX "FootbMacResearchRun_taskId_idx" ON "FootbMacResearchRun"("taskId");

-- CreateIndex
CREATE INDEX "FootbMacResearchRun_agentId_idx" ON "FootbMacResearchRun"("agentId");

-- CreateIndex
CREATE INDEX "FootbMacResearchRun_status_idx" ON "FootbMacResearchRun"("status");

-- CreateIndex
CREATE INDEX "FootbMacResearchRun_startedAt_idx" ON "FootbMacResearchRun"("startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FootbMacFixture_fixtureKey_key" ON "FootbMacFixture"("fixtureKey");

-- CreateIndex
CREATE INDEX "FootbMacFixture_homeTeam_idx" ON "FootbMacFixture"("homeTeam");

-- CreateIndex
CREATE INDEX "FootbMacFixture_awayTeam_idx" ON "FootbMacFixture"("awayTeam");

-- CreateIndex
CREATE INDEX "FootbMacFixture_competition_idx" ON "FootbMacFixture"("competition");

-- CreateIndex
CREATE INDEX "FootbMacFixture_year_idx" ON "FootbMacFixture"("year");

-- CreateIndex
CREATE INDEX "FootbMacFixture_matchDate_idx" ON "FootbMacFixture"("matchDate");

-- CreateIndex
CREATE UNIQUE INDEX "FootbMacSource_name_key" ON "FootbMacSource"("name");

-- CreateIndex
CREATE INDEX "FootbMacSource_sourceGroup_idx" ON "FootbMacSource"("sourceGroup");

-- CreateIndex
CREATE INDEX "FootbMacSource_priority_idx" ON "FootbMacSource"("priority");

-- CreateIndex
CREATE INDEX "FootbMacSource_isActive_idx" ON "FootbMacSource"("isActive");

-- CreateIndex
CREATE INDEX "FootbMacPhase_sortOrder_idx" ON "FootbMacPhase"("sortOrder");

-- CreateIndex
CREATE INDEX "FootbMacAnalysisType_sortOrder_idx" ON "FootbMacAnalysisType"("sortOrder");

-- CreateIndex
CREATE INDEX "FootbMacEventType_sortOrder_idx" ON "FootbMacEventType"("sortOrder");

-- CreateIndex
CREATE INDEX "FootbMacAssignmentStatus_sortOrder_idx" ON "FootbMacAssignmentStatus"("sortOrder");

-- CreateIndex
CREATE INDEX "FootbMacRecordType_sortOrder_idx" ON "FootbMacRecordType"("sortOrder");

-- CreateIndex
CREATE INDEX "FootbMacPageType_sortOrder_idx" ON "FootbMacPageType"("sortOrder");

-- CreateIndex
CREATE INDEX "FootbMacAccessStatus_sortOrder_idx" ON "FootbMacAccessStatus"("sortOrder");

-- CreateIndex
CREATE INDEX "FootbMacSourceIssueType_sortOrder_idx" ON "FootbMacSourceIssueType"("sortOrder");

-- CreateIndex
CREATE INDEX "FootbMacArtifactType_sortOrder_idx" ON "FootbMacArtifactType"("sortOrder");

-- CreateIndex
CREATE INDEX "FootbMacExtractionMethod_sortOrder_idx" ON "FootbMacExtractionMethod"("sortOrder");

-- CreateIndex
CREATE INDEX "FootbMacSourceSearchAttempt_runId_idx" ON "FootbMacSourceSearchAttempt"("runId");

-- CreateIndex
CREATE INDEX "FootbMacSourceSearchAttempt_fixtureId_idx" ON "FootbMacSourceSearchAttempt"("fixtureId");

-- CreateIndex
CREATE INDEX "FootbMacSourceSearchAttempt_sourceId_idx" ON "FootbMacSourceSearchAttempt"("sourceId");

-- CreateIndex
CREATE INDEX "FootbMacSourceSearchAttempt_statusId_idx" ON "FootbMacSourceSearchAttempt"("statusId");

-- CreateIndex
CREATE INDEX "FootbMacSourceSearchAttempt_createdAt_idx" ON "FootbMacSourceSearchAttempt"("createdAt");

-- CreateIndex
CREATE INDEX "FootbMacSourcePage_sourceId_idx" ON "FootbMacSourcePage"("sourceId");

-- CreateIndex
CREATE INDEX "FootbMacSourcePage_searchAttemptId_idx" ON "FootbMacSourcePage"("searchAttemptId");

-- CreateIndex
CREATE INDEX "FootbMacSourcePage_pageTypeId_idx" ON "FootbMacSourcePage"("pageTypeId");

-- CreateIndex
CREATE INDEX "FootbMacSourcePage_accessStatusId_idx" ON "FootbMacSourcePage"("accessStatusId");

-- CreateIndex
CREATE INDEX "FootbMacSourcePage_exactFixtureMatch_idx" ON "FootbMacSourcePage"("exactFixtureMatch");

-- CreateIndex
CREATE INDEX "FootbMacSourcePage_publishedAt_idx" ON "FootbMacSourcePage"("publishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FootbMacSourcePage_fixtureId_url_key" ON "FootbMacSourcePage"("fixtureId", "url");

-- CreateIndex
CREATE INDEX "FootbMacRawSourceArtifact_sourcePageId_idx" ON "FootbMacRawSourceArtifact"("sourcePageId");

-- CreateIndex
CREATE INDEX "FootbMacRawSourceArtifact_artifactTypeId_idx" ON "FootbMacRawSourceArtifact"("artifactTypeId");

-- CreateIndex
CREATE INDEX "FootbMacRawSourceArtifact_contentHash_idx" ON "FootbMacRawSourceArtifact"("contentHash");

-- CreateIndex
CREATE INDEX "FootbMacRawSourceText_sourcePageId_idx" ON "FootbMacRawSourceText"("sourcePageId");

-- CreateIndex
CREATE INDEX "FootbMacRawSourceText_extractionMethodId_idx" ON "FootbMacRawSourceText"("extractionMethodId");

-- CreateIndex
CREATE INDEX "FootbMacRawSourceText_textHash_idx" ON "FootbMacRawSourceText"("textHash");

-- CreateIndex
CREATE INDEX "FootbMacSourceFragment_sourcePageId_idx" ON "FootbMacSourceFragment"("sourcePageId");

-- CreateIndex
CREATE INDEX "FootbMacSourceFragment_rawSourceTextId_idx" ON "FootbMacSourceFragment"("rawSourceTextId");

-- CreateIndex
CREATE INDEX "FootbMacSourceFragment_assignmentStatusId_idx" ON "FootbMacSourceFragment"("assignmentStatusId");

-- CreateIndex
CREATE INDEX "FootbMacSourceFragment_primaryRecordTypeId_idx" ON "FootbMacSourceFragment"("primaryRecordTypeId");

-- CreateIndex
CREATE INDEX "FootbMacSourceFragment_fragmentHash_idx" ON "FootbMacSourceFragment"("fragmentHash");

-- CreateIndex
CREATE UNIQUE INDEX "FootbMacSourceFragment_sourcePageId_fragmentIndex_key" ON "FootbMacSourceFragment"("sourcePageId", "fragmentIndex");

-- CreateIndex
CREATE INDEX "FootbMacMatchMetadataBlock_fixtureId_idx" ON "FootbMacMatchMetadataBlock"("fixtureId");

-- CreateIndex
CREATE INDEX "FootbMacMatchMetadataBlock_sourcePageId_idx" ON "FootbMacMatchMetadataBlock"("sourcePageId");

-- CreateIndex
CREATE INDEX "FootbMacMatchMetadataBlock_sourceFragmentId_idx" ON "FootbMacMatchMetadataBlock"("sourceFragmentId");

-- CreateIndex
CREATE INDEX "FootbMacMatchMetadataBlock_matchDate_idx" ON "FootbMacMatchMetadataBlock"("matchDate");

-- CreateIndex
CREATE INDEX "FootbMacMatchEvent_fixtureId_idx" ON "FootbMacMatchEvent"("fixtureId");

-- CreateIndex
CREATE INDEX "FootbMacMatchEvent_eventTypeId_idx" ON "FootbMacMatchEvent"("eventTypeId");

-- CreateIndex
CREATE INDEX "FootbMacMatchEvent_phaseId_idx" ON "FootbMacMatchEvent"("phaseId");

-- CreateIndex
CREATE INDEX "FootbMacMatchEvent_minute_idx" ON "FootbMacMatchEvent"("minute");

-- CreateIndex
CREATE INDEX "FootbMacMatchEvent_team_idx" ON "FootbMacMatchEvent"("team");

-- CreateIndex
CREATE INDEX "FootbMacMatchEvent_player_idx" ON "FootbMacMatchEvent"("player");

-- CreateIndex
CREATE INDEX "FootbMacMatchEvent_sourcePageId_idx" ON "FootbMacMatchEvent"("sourcePageId");

-- CreateIndex
CREATE INDEX "FootbMacMatchEvent_sourceFragmentId_idx" ON "FootbMacMatchEvent"("sourceFragmentId");

-- CreateIndex
CREATE UNIQUE INDEX "FootbMacMatchEvent_fixtureId_eventKey_key" ON "FootbMacMatchEvent"("fixtureId", "eventKey");

-- CreateIndex
CREATE INDEX "FootbMacAnalysisBlock_fixtureId_idx" ON "FootbMacAnalysisBlock"("fixtureId");

-- CreateIndex
CREATE INDEX "FootbMacAnalysisBlock_sourcePageId_idx" ON "FootbMacAnalysisBlock"("sourcePageId");

-- CreateIndex
CREATE INDEX "FootbMacAnalysisBlock_sourceFragmentId_idx" ON "FootbMacAnalysisBlock"("sourceFragmentId");

-- CreateIndex
CREATE INDEX "FootbMacAnalysisBlock_analysisTypeId_idx" ON "FootbMacAnalysisBlock"("analysisTypeId");

-- CreateIndex
CREATE INDEX "FootbMacAnalysisBlock_phaseId_idx" ON "FootbMacAnalysisBlock"("phaseId");

-- CreateIndex
CREATE INDEX "FootbMacAnalysisBlock_timeAnchor_idx" ON "FootbMacAnalysisBlock"("timeAnchor");

-- CreateIndex
CREATE INDEX "FootbMacAnalysisBlock_eventId_idx" ON "FootbMacAnalysisBlock"("eventId");

-- CreateIndex
CREATE INDEX "FootbMacAnalysisBlock_eventLink_idx" ON "FootbMacAnalysisBlock"("eventLink");

-- CreateIndex
CREATE INDEX "FootbMacAnalysisBlock_team_idx" ON "FootbMacAnalysisBlock"("team");

-- CreateIndex
CREATE INDEX "FootbMacTeamSheet_fixtureId_idx" ON "FootbMacTeamSheet"("fixtureId");

-- CreateIndex
CREATE INDEX "FootbMacTeamSheet_sourcePageId_idx" ON "FootbMacTeamSheet"("sourcePageId");

-- CreateIndex
CREATE INDEX "FootbMacTeamSheet_sourceFragmentId_idx" ON "FootbMacTeamSheet"("sourceFragmentId");

-- CreateIndex
CREATE INDEX "FootbMacTeamSheet_teamName_idx" ON "FootbMacTeamSheet"("teamName");

-- CreateIndex
CREATE INDEX "FootbMacTeamSheet_formation_idx" ON "FootbMacTeamSheet"("formation");

-- CreateIndex
CREATE INDEX "FootbMacStatsBlock_fixtureId_idx" ON "FootbMacStatsBlock"("fixtureId");

-- CreateIndex
CREATE INDEX "FootbMacStatsBlock_sourcePageId_idx" ON "FootbMacStatsBlock"("sourcePageId");

-- CreateIndex
CREATE INDEX "FootbMacStatsBlock_sourceFragmentId_idx" ON "FootbMacStatsBlock"("sourceFragmentId");

-- CreateIndex
CREATE INDEX "FootbMacStatsBlock_phaseId_idx" ON "FootbMacStatsBlock"("phaseId");

-- CreateIndex
CREATE INDEX "FootbMacStatsBlock_teamName_idx" ON "FootbMacStatsBlock"("teamName");

-- CreateIndex
CREATE INDEX "FootbMacStatsBlock_statName_idx" ON "FootbMacStatsBlock"("statName");

-- CreateIndex
CREATE INDEX "FootbMacVisualEvidence_fixtureId_idx" ON "FootbMacVisualEvidence"("fixtureId");

-- CreateIndex
CREATE INDEX "FootbMacVisualEvidence_sourcePageId_idx" ON "FootbMacVisualEvidence"("sourcePageId");

-- CreateIndex
CREATE INDEX "FootbMacVisualEvidence_sourceFragmentId_idx" ON "FootbMacVisualEvidence"("sourceFragmentId");

-- CreateIndex
CREATE INDEX "FootbMacVisualEvidence_artifactId_idx" ON "FootbMacVisualEvidence"("artifactId");

-- CreateIndex
CREATE INDEX "FootbMacVisualEvidence_phaseId_idx" ON "FootbMacVisualEvidence"("phaseId");

-- CreateIndex
CREATE INDEX "FootbMacVisualEvidence_eventId_idx" ON "FootbMacVisualEvidence"("eventId");

-- CreateIndex
CREATE INDEX "FootbMacVisualEvidence_evidenceType_idx" ON "FootbMacVisualEvidence"("evidenceType");

-- CreateIndex
CREATE INDEX "FootbMacSourceAudit_runId_idx" ON "FootbMacSourceAudit"("runId");

-- CreateIndex
CREATE INDEX "FootbMacSourceAudit_fixtureId_idx" ON "FootbMacSourceAudit"("fixtureId");

-- CreateIndex
CREATE INDEX "FootbMacSourceAudit_sourceId_idx" ON "FootbMacSourceAudit"("sourceId");

-- CreateIndex
CREATE INDEX "FootbMacSourceAudit_sourcePageId_idx" ON "FootbMacSourceAudit"("sourcePageId");

-- CreateIndex
CREATE INDEX "FootbMacSourceAudit_accessStatusId_idx" ON "FootbMacSourceAudit"("accessStatusId");

-- CreateIndex
CREATE INDEX "FootbMacSourceAudit_issueTypeId_idx" ON "FootbMacSourceAudit"("issueTypeId");

-- CreateIndex
CREATE INDEX "FootbMacSourceAudit_createdAt_idx" ON "FootbMacSourceAudit"("createdAt");

-- CreateIndex
CREATE INDEX "FootbMacScriptWriterPacket_fixtureId_idx" ON "FootbMacScriptWriterPacket"("fixtureId");

-- CreateIndex
CREATE INDEX "FootbMacScriptWriterPacket_runId_idx" ON "FootbMacScriptWriterPacket"("runId");

-- CreateIndex
CREATE INDEX "FootbMacScriptWriterPacket_packetType_idx" ON "FootbMacScriptWriterPacket"("packetType");

-- CreateIndex
CREATE INDEX "FootbMacScriptWriterPacket_status_idx" ON "FootbMacScriptWriterPacket"("status");

-- AddForeignKey
ALTER TABLE "FootbMacSourceSearchAttempt" ADD CONSTRAINT "FootbMacSourceSearchAttempt_runId_fkey" FOREIGN KEY ("runId") REFERENCES "FootbMacResearchRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacSourceSearchAttempt" ADD CONSTRAINT "FootbMacSourceSearchAttempt_fixtureId_fkey" FOREIGN KEY ("fixtureId") REFERENCES "FootbMacFixture"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacSourceSearchAttempt" ADD CONSTRAINT "FootbMacSourceSearchAttempt_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "FootbMacSource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacSourceSearchAttempt" ADD CONSTRAINT "FootbMacSourceSearchAttempt_statusId_fkey" FOREIGN KEY ("statusId") REFERENCES "FootbMacAccessStatus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacSourcePage" ADD CONSTRAINT "FootbMacSourcePage_fixtureId_fkey" FOREIGN KEY ("fixtureId") REFERENCES "FootbMacFixture"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacSourcePage" ADD CONSTRAINT "FootbMacSourcePage_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "FootbMacSource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacSourcePage" ADD CONSTRAINT "FootbMacSourcePage_searchAttemptId_fkey" FOREIGN KEY ("searchAttemptId") REFERENCES "FootbMacSourceSearchAttempt"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacSourcePage" ADD CONSTRAINT "FootbMacSourcePage_pageTypeId_fkey" FOREIGN KEY ("pageTypeId") REFERENCES "FootbMacPageType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacSourcePage" ADD CONSTRAINT "FootbMacSourcePage_accessStatusId_fkey" FOREIGN KEY ("accessStatusId") REFERENCES "FootbMacAccessStatus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacRawSourceArtifact" ADD CONSTRAINT "FootbMacRawSourceArtifact_sourcePageId_fkey" FOREIGN KEY ("sourcePageId") REFERENCES "FootbMacSourcePage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacRawSourceArtifact" ADD CONSTRAINT "FootbMacRawSourceArtifact_artifactTypeId_fkey" FOREIGN KEY ("artifactTypeId") REFERENCES "FootbMacArtifactType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacRawSourceText" ADD CONSTRAINT "FootbMacRawSourceText_sourcePageId_fkey" FOREIGN KEY ("sourcePageId") REFERENCES "FootbMacSourcePage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacRawSourceText" ADD CONSTRAINT "FootbMacRawSourceText_extractionMethodId_fkey" FOREIGN KEY ("extractionMethodId") REFERENCES "FootbMacExtractionMethod"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacSourceFragment" ADD CONSTRAINT "FootbMacSourceFragment_sourcePageId_fkey" FOREIGN KEY ("sourcePageId") REFERENCES "FootbMacSourcePage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacSourceFragment" ADD CONSTRAINT "FootbMacSourceFragment_rawSourceTextId_fkey" FOREIGN KEY ("rawSourceTextId") REFERENCES "FootbMacRawSourceText"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacSourceFragment" ADD CONSTRAINT "FootbMacSourceFragment_assignmentStatusId_fkey" FOREIGN KEY ("assignmentStatusId") REFERENCES "FootbMacAssignmentStatus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacSourceFragment" ADD CONSTRAINT "FootbMacSourceFragment_primaryRecordTypeId_fkey" FOREIGN KEY ("primaryRecordTypeId") REFERENCES "FootbMacRecordType"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacMatchMetadataBlock" ADD CONSTRAINT "FootbMacMatchMetadataBlock_fixtureId_fkey" FOREIGN KEY ("fixtureId") REFERENCES "FootbMacFixture"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacMatchMetadataBlock" ADD CONSTRAINT "FootbMacMatchMetadataBlock_sourcePageId_fkey" FOREIGN KEY ("sourcePageId") REFERENCES "FootbMacSourcePage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacMatchMetadataBlock" ADD CONSTRAINT "FootbMacMatchMetadataBlock_sourceFragmentId_fkey" FOREIGN KEY ("sourceFragmentId") REFERENCES "FootbMacSourceFragment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacMatchEvent" ADD CONSTRAINT "FootbMacMatchEvent_fixtureId_fkey" FOREIGN KEY ("fixtureId") REFERENCES "FootbMacFixture"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacMatchEvent" ADD CONSTRAINT "FootbMacMatchEvent_eventTypeId_fkey" FOREIGN KEY ("eventTypeId") REFERENCES "FootbMacEventType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacMatchEvent" ADD CONSTRAINT "FootbMacMatchEvent_phaseId_fkey" FOREIGN KEY ("phaseId") REFERENCES "FootbMacPhase"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacMatchEvent" ADD CONSTRAINT "FootbMacMatchEvent_sourcePageId_fkey" FOREIGN KEY ("sourcePageId") REFERENCES "FootbMacSourcePage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacMatchEvent" ADD CONSTRAINT "FootbMacMatchEvent_sourceFragmentId_fkey" FOREIGN KEY ("sourceFragmentId") REFERENCES "FootbMacSourceFragment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacAnalysisBlock" ADD CONSTRAINT "FootbMacAnalysisBlock_fixtureId_fkey" FOREIGN KEY ("fixtureId") REFERENCES "FootbMacFixture"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacAnalysisBlock" ADD CONSTRAINT "FootbMacAnalysisBlock_sourcePageId_fkey" FOREIGN KEY ("sourcePageId") REFERENCES "FootbMacSourcePage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacAnalysisBlock" ADD CONSTRAINT "FootbMacAnalysisBlock_sourceFragmentId_fkey" FOREIGN KEY ("sourceFragmentId") REFERENCES "FootbMacSourceFragment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacAnalysisBlock" ADD CONSTRAINT "FootbMacAnalysisBlock_analysisTypeId_fkey" FOREIGN KEY ("analysisTypeId") REFERENCES "FootbMacAnalysisType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacAnalysisBlock" ADD CONSTRAINT "FootbMacAnalysisBlock_phaseId_fkey" FOREIGN KEY ("phaseId") REFERENCES "FootbMacPhase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacAnalysisBlock" ADD CONSTRAINT "FootbMacAnalysisBlock_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "FootbMacMatchEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacTeamSheet" ADD CONSTRAINT "FootbMacTeamSheet_fixtureId_fkey" FOREIGN KEY ("fixtureId") REFERENCES "FootbMacFixture"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacTeamSheet" ADD CONSTRAINT "FootbMacTeamSheet_sourcePageId_fkey" FOREIGN KEY ("sourcePageId") REFERENCES "FootbMacSourcePage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacTeamSheet" ADD CONSTRAINT "FootbMacTeamSheet_sourceFragmentId_fkey" FOREIGN KEY ("sourceFragmentId") REFERENCES "FootbMacSourceFragment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacStatsBlock" ADD CONSTRAINT "FootbMacStatsBlock_fixtureId_fkey" FOREIGN KEY ("fixtureId") REFERENCES "FootbMacFixture"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacStatsBlock" ADD CONSTRAINT "FootbMacStatsBlock_sourcePageId_fkey" FOREIGN KEY ("sourcePageId") REFERENCES "FootbMacSourcePage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacStatsBlock" ADD CONSTRAINT "FootbMacStatsBlock_sourceFragmentId_fkey" FOREIGN KEY ("sourceFragmentId") REFERENCES "FootbMacSourceFragment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacStatsBlock" ADD CONSTRAINT "FootbMacStatsBlock_phaseId_fkey" FOREIGN KEY ("phaseId") REFERENCES "FootbMacPhase"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacVisualEvidence" ADD CONSTRAINT "FootbMacVisualEvidence_fixtureId_fkey" FOREIGN KEY ("fixtureId") REFERENCES "FootbMacFixture"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacVisualEvidence" ADD CONSTRAINT "FootbMacVisualEvidence_sourcePageId_fkey" FOREIGN KEY ("sourcePageId") REFERENCES "FootbMacSourcePage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacVisualEvidence" ADD CONSTRAINT "FootbMacVisualEvidence_sourceFragmentId_fkey" FOREIGN KEY ("sourceFragmentId") REFERENCES "FootbMacSourceFragment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacVisualEvidence" ADD CONSTRAINT "FootbMacVisualEvidence_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "FootbMacRawSourceArtifact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacVisualEvidence" ADD CONSTRAINT "FootbMacVisualEvidence_phaseId_fkey" FOREIGN KEY ("phaseId") REFERENCES "FootbMacPhase"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacVisualEvidence" ADD CONSTRAINT "FootbMacVisualEvidence_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "FootbMacMatchEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacSourceAudit" ADD CONSTRAINT "FootbMacSourceAudit_runId_fkey" FOREIGN KEY ("runId") REFERENCES "FootbMacResearchRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacSourceAudit" ADD CONSTRAINT "FootbMacSourceAudit_fixtureId_fkey" FOREIGN KEY ("fixtureId") REFERENCES "FootbMacFixture"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacSourceAudit" ADD CONSTRAINT "FootbMacSourceAudit_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "FootbMacSource"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacSourceAudit" ADD CONSTRAINT "FootbMacSourceAudit_sourcePageId_fkey" FOREIGN KEY ("sourcePageId") REFERENCES "FootbMacSourcePage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacSourceAudit" ADD CONSTRAINT "FootbMacSourceAudit_accessStatusId_fkey" FOREIGN KEY ("accessStatusId") REFERENCES "FootbMacAccessStatus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacSourceAudit" ADD CONSTRAINT "FootbMacSourceAudit_issueTypeId_fkey" FOREIGN KEY ("issueTypeId") REFERENCES "FootbMacSourceIssueType"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacScriptWriterPacket" ADD CONSTRAINT "FootbMacScriptWriterPacket_fixtureId_fkey" FOREIGN KEY ("fixtureId") REFERENCES "FootbMacFixture"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FootbMacScriptWriterPacket" ADD CONSTRAINT "FootbMacScriptWriterPacket_runId_fkey" FOREIGN KEY ("runId") REFERENCES "FootbMacResearchRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- FootbMac data contract seed values.
-- These rows are intentionally stored as normal SQL data, not only prompt text,
-- so agents and UI can read the same controlled vocabulary.
INSERT INTO "FootbMacPhase" ("id", "label", "description", "sortOrder") VALUES
('pre_match', 'Pre-match', 'Formations, lineups, planned structure, and setup before kickoff.', 10),
('opening', 'Opening', 'Initial tactical pattern after kickoff.', 20),
('first_half', 'First half', 'Repeated first-half pattern or first-half event explanation.', 30),
('halftime', 'Half-time', 'Half-time state, break, or adjustment.', 40),
('second_half', 'Second half', 'Repeated second-half pattern or second-half event explanation.', 50),
('closing', 'Closing', 'Late normal-time state, usually the final stretch of regulation.', 60),
('extra_time_1', 'Extra time 1', 'First half of extra time.', 70),
('extra_time_halftime', 'Extra-time half-time', 'Break between extra-time halves.', 80),
('extra_time_2', 'Extra time 2', 'Second half of extra time.', 90),
('penalty_shootout', 'Penalty shootout', 'Shootout events or shootout analysis.', 100),
('full_match', 'Full match', 'Whole-match framing, statistical context, or tactical arc.', 110),
('post_match', 'Post-match', 'Conclusion, takeaway, or final interpretation after full time.', 120)
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "FootbMacAnalysisType" ("id", "label", "description", "sortOrder") VALUES
('context_stats', 'Context and stats', 'Score, xG, possession, shots, or whole-match statistical framing.', 10),
('formation_structure', 'Formation and structure', 'Starting shape, lineups, role setup, and in/out-of-possession structure.', 20),
('buildup', 'Buildup', 'How a team progresses from defence or midfield into attack.', 30),
('pressing_defensive_shape', 'Pressing and defensive shape', 'How a team defends without the ball: press, block, marking, compactness, line height, and cover shadows.', 40),
('transition', 'Transition', 'Immediate actions after winning or losing the ball.', 50),
('chance_creation', 'Chance creation', 'How shots, chances, penalties, or goals are created.', 60),
('set_piece', 'Set piece', 'Corners, free kicks, penalties, throw-ins, and rehearsed routines.', 70),
('substitution_adjustment', 'Substitution adjustment', 'Tactical impact of substitutions, injuries, or role changes.', 80),
('tactical_takeaway', 'Tactical takeaway', 'Writer conclusion, lesson, or whole-match interpretation.', 90)
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "FootbMacEventType" ("id", "label", "description", "sortOrder") VALUES
('kickoff', 'Kickoff', 'Match or period kickoff.', 10),
('shot', 'Shot', 'A shot attempt.', 20),
('goal', 'Goal', 'A goal scored in open play or from a set piece.', 30),
('chance', 'Chance', 'A notable chance or dangerous attack.', 40),
('save', 'Save', 'A goalkeeper save.', 50),
('foul', 'Foul', 'A foul.', 60),
('yellow_card', 'Yellow card', 'A yellow-card caution.', 70),
('red_card', 'Red card', 'A red-card dismissal.', 80),
('offside', 'Offside', 'An offside event.', 90),
('substitution', 'Substitution', 'A player substitution.', 100),
('corner', 'Corner', 'A corner kick.', 110),
('free_kick', 'Free kick', 'A free kick.', 120),
('penalty', 'Penalty', 'A penalty award or penalty kick in normal/extra time.', 130),
('var', 'VAR', 'A VAR check or decision.', 140),
('halftime', 'Half-time', 'Half-time whistle.', 150),
('fulltime', 'Full-time', 'Full-time whistle.', 160),
('extra_time_start', 'Extra-time start', 'Start of extra time.', 170),
('extra_time_halftime', 'Extra-time half-time', 'Break between extra-time halves.', 180),
('penalty_shootout_start', 'Penalty shootout start', 'Start of shootout.', 190),
('penalty_scored', 'Penalty scored', 'Shootout penalty scored.', 200),
('penalty_missed', 'Penalty missed', 'Shootout penalty missed off target or against woodwork.', 210),
('penalty_saved', 'Penalty saved', 'Shootout penalty saved.', 220),
('other', 'Other', 'Other meaningful timeline event.', 990)
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "FootbMacAssignmentStatus" ("id", "label", "description", "sortOrder") VALUES
('assigned', 'Assigned', 'Fragment has been assigned to one or more structured records.', 10),
('unassigned', 'Unassigned', 'Fragment is readable and retained but not yet classified.', 20),
('duplicate', 'Duplicate', 'Fragment repeats evidence already captured elsewhere.', 30),
('irrelevant', 'Irrelevant', 'Fragment is unrelated to the fixture research task.', 40),
('low_confidence', 'Low confidence', 'Fragment may be useful but classification is uncertain.', 50),
('blocked', 'Blocked', 'Fragment could not be read or processed because of access/tool limits.', 60)
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "FootbMacRecordType" ("id", "label", "description", "sortOrder") VALUES
('source_metadata', 'Source metadata', 'Article title, author, published date, and page-level source facts.', 10),
('match_metadata', 'Match metadata', 'Fixture, score, competition, stage, venue, and match date.', 20),
('raw_source_text', 'Raw source text', 'Full readable text extracted from a source page.', 30),
('team_sheet', 'Team sheet', 'Starting XI, formation, base shape, or lineup detail.', 40),
('stats_block', 'Stats block', 'Possession, xG, shots, pass stats, and other statistics.', 50),
('match_event', 'Match event', 'Timeline event from play-by-play or match-centre sources.', 60),
('analysis_block', 'Analysis block', 'Tactical or statistical claim from prose analysis.', 70),
('visual_evidence', 'Visual evidence', 'Diagram, image, video, caption, or screenshot evidence.', 80),
('source_audit', 'Source audit', 'Blocked page, wrong fixture, no exact page, paywall, or tool issue.', 90)
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "FootbMacPageType" ("id", "label", "description", "sortOrder") VALUES
('match_centre', 'Match centre', 'Structured match centre with score, timeline, lineups, or stats.', 10),
('live_blog', 'Live blog', 'Chronological live commentary or as-it-happened page.', 20),
('play_by_play', 'Play-by-play', 'Minute-by-minute event timeline.', 30),
('match_report', 'Match report', 'Post-match written report or recap.', 40),
('tactical_analysis', 'Tactical analysis', 'Tactical article, coach analysis, or analysis essay.', 50),
('stats_page', 'Stats page', 'Dedicated statistics page.', 60),
('lineups_page', 'Lineups page', 'Dedicated lineups or formation page.', 70),
('reddit_thread', 'Reddit thread', 'Match thread, post-match thread, or high-volume social source.', 80),
('prediction', 'Prediction', 'Preview, prediction, or betting page.', 90),
('tag_page', 'Tag page', 'Category, tag, hub, or archive page.', 100),
('wrong_fixture', 'Wrong fixture', 'Page is about a different fixture.', 900),
('unknown', 'Unknown', 'Page type has not yet been classified.', 990)
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "FootbMacAccessStatus" ("id", "label", "description", "sortOrder") VALUES
('found', 'Found', 'URL or result was found but not necessarily read.', 10),
('read', 'Read', 'Page was opened and readable through normal fetch.', 20),
('chrome_read', 'Chrome read', 'Page required rendered Chrome/DOM extraction.', 30),
('ocr_read', 'OCR read', 'Page required screenshot and OCR extraction.', 40),
('partial_read', 'Partial read', 'Only part of the page was readable.', 50),
('blocked', 'Blocked', 'Access blocked by bot protection, challenge, or similar.', 60),
('paywall', 'Paywall', 'Page content is gated by subscription or login.', 70),
('wrong_fixture', 'Wrong fixture', 'Page is about a different match.', 80),
('no_exact_page', 'No exact page', 'Source did not appear to cover the exact fixture.', 90),
('date_out_of_range', 'Date out of range', 'Page date is outside the accepted range.', 100),
('search_failed', 'Search failed', 'Search could not locate a useful candidate.', 110),
('api_failed', 'API failed', 'Normal API fetch failed.', 120),
('parse_failed', 'Parse failed', 'Page was fetched but could not be parsed reliably.', 130)
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "FootbMacSourceIssueType" ("id", "label", "description", "sortOrder") VALUES
('coverage_gap', 'Coverage gap', 'Source did not publish a page for the exact fixture.', 10),
('access_limited', 'Access limited', 'Readable text was incomplete or limited.', 20),
('paywall', 'Paywall', 'Useful content exists but is gated.', 30),
('blocked', 'Blocked', 'Bot protection or challenge blocked access.', 40),
('wrong_fixture', 'Wrong fixture', 'Located page was for the wrong fixture.', 50),
('date_out_of_range', 'Date out of range', 'Located page was too old or outside the requested date range.', 60),
('no_exact_page', 'No exact page', 'No exact page was found for this source and fixture.', 70),
('search_failed', 'Search failed', 'Search failed to locate candidates.', 80),
('parse_failed', 'Parse failed', 'Fetched page could not be parsed into useful text.', 90),
('duplicate_source', 'Duplicate source', 'Page duplicated another source or same-source article.', 100)
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "FootbMacArtifactType" ("id", "label", "description", "sortOrder") VALUES
('raw_html', 'Raw HTML', 'Original HTML or API response body.', 10),
('rendered_dom', 'Rendered DOM', 'Chrome-rendered DOM text or HTML.', 20),
('readable_text', 'Readable text', 'Clean extracted page text.', 30),
('screenshot', 'Screenshot', 'Rendered screenshot of page or page region.', 40),
('ocr_text', 'OCR text', 'Text extracted from screenshot OCR.', 50),
('api_response', 'API response', 'Structured response from source/API/tool.', 60),
('exported_json', 'Exported JSON', 'Exported packet or intermediate JSON artifact.', 70)
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "FootbMacExtractionMethod" ("id", "label", "description", "sortOrder") VALUES
('api_fetch', 'API fetch', 'Normal fetch/readability extraction.', 10),
('chrome_rendered_dom', 'Chrome rendered DOM', 'Rendered browser DOM extraction.', 20),
('screenshot_ocr', 'Screenshot OCR', 'Screenshot-based OCR extraction.', 30),
('manual_import', 'Manual import', 'Human-provided or manually pasted source text.', 40),
('cached_artifact', 'Cached artifact', 'Text extracted from cached artifact.', 50)
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "FootbMacSource" ("id", "name", "platform", "baseUrl", "sourceGroup", "priority", "notes", "searchTemplates", "updatedAt") VALUES
('google_sports_match_centre', 'Google Sports Match Centre', 'Web', 'https://google.com/search', 'timeline_events', 10, 'Structured score, timeline, lineups, and stats when sports module is available.', ARRAY['{HomeTeam} {AwayTeam} {Competition} {Year}', '{HomeTeam} vs {AwayTeam} {Competition} {Year} play by play'], CURRENT_TIMESTAMP),
('fotmob', 'FotMob', 'Web', 'https://fotmob.com', 'timeline_events', 9, 'Structured score, events, lineups, stats, and player ratings.', ARRAY['site:fotmob.com {HomeTeam} {AwayTeam} {Competition} {Year} match', 'site:fotmob.com {HomeTeam} {AwayTeam} lineups stats'], CURRENT_TIMESTAMP),
('sofascore', 'Sofascore', 'Web', 'https://sofascore.com', 'timeline_events', 8, 'Structured score, event feed, lineups, stats, and ratings.', ARRAY['site:sofascore.com {HomeTeam} {AwayTeam} {Competition} {Year}', 'site:sofascore.com {HomeTeam} {AwayTeam} lineups formation statistics'], CURRENT_TIMESTAMP),
('flashscore', 'Flashscore', 'Web', 'https://flashscore.com', 'timeline_events', 7, 'Structured match summary, events, lineups, and stats when accessible.', ARRAY['site:flashscore.com {HomeTeam} {AwayTeam} {Competition} {Year} summary', 'site:flashscore.com {HomeTeam} {AwayTeam} lineups stats'], CURRENT_TIMESTAMP),
('bbc_sport', 'BBC Sport', 'Web', 'https://bbc.co.uk/sport/football', 'timeline_events', 6, 'Live text, match reports, selected analysis, and event commentary.', ARRAY['site:bbc.co.uk/sport/football {HomeTeam} {AwayTeam} {Competition} {Year} live', 'site:bbc.co.uk/sport/football {HomeTeam} {AwayTeam} {Competition} {Year} report'], CURRENT_TIMESTAMP),
('espn_gamecast', 'ESPN Gamecast', 'Web', 'https://espn.co.uk/football', 'timeline_events', 6, 'Gamecast, lineups, stats, and match reports.', ARRAY['site:espn.co.uk/football {HomeTeam} {AwayTeam} {Competition} {Year} gamecast lineups', 'site:espn.co.uk/football {HomeTeam} {AwayTeam} {Competition} {Year} report recap'], CURRENT_TIMESTAMP),
('yahoo_sports', 'Yahoo Sports', 'Web', 'https://yahoo.com/sports', 'timeline_events', 5, 'Live updates and recap/report coverage for selected matches.', ARRAY['site:yahoo.com/sports {HomeTeam} {AwayTeam} {Competition} {Year} live updates soccer', 'site:yahoo.com/sports {HomeTeam} {AwayTeam} {Competition} {Year} recap report soccer'], CURRENT_TIMESTAMP),
('aljazeera_liveblog', 'Al Jazeera Live Blog', 'Web', 'https://aljazeera.com/sports', 'timeline_events', 5, 'Full text liveblog stream for selected major fixtures.', ARRAY['site:aljazeera.com/sports/liveblog {HomeTeam} {AwayTeam} {Competition} {Year} live', 'site:aljazeera.com/sports {HomeTeam} {AwayTeam} {Competition} {Year} match report'], CURRENT_TIMESTAMP),
('reddit_soccer', 'Reddit r/soccer', 'Reddit', 'https://reddit.com/r/soccer', 'timeline_events_fallback', 3, 'High-volume match threads and post-match threads; variable reliability and fallback only.', ARRAY['site:reddit.com/r/soccer {HomeTeam} {AwayTeam} {Competition} {Year} match thread', 'site:reddit.com/r/soccer {HomeTeam} {AwayTeam} {Competition} {Year} post match thread'], CURRENT_TIMESTAMP),
('tactical_football_analysis', 'Tactical Football Analysis', 'Web', 'https://tacticalfootballanalysis.com', 'tactical_analysis', 10, 'Post-match tactical analysis articles, often rich but sometimes partially gated.', ARRAY['site:tacticalfootballanalysis.com {HomeTeam} {AwayTeam} {Competition} {Year} tactical analysis', 'site:tacticalfootballanalysis.com "{HomeTeam} Vs {AwayTeam}" "{Competition}" "{Year}" "Tactical Analysis"'], CURRENT_TIMESTAMP),
('between_the_posts', 'Between the Posts', 'Web', 'https://betweentheposts.net', 'tactical_analysis', 9, 'Named analyst tactical match reports with formations, phases, and takeaways.', ARRAY['site:betweentheposts.net {HomeTeam} {AwayTeam} {Competition} {Year}', 'site:betweentheposts.net "{HomeTeam}" "{AwayTeam}" "{Competition}" "{Year}"'], CURRENT_TIMESTAMP),
('total_football_analysis', 'Total Football Analysis', 'Web', 'https://totalfootballanalysis.com/category/match-analysis', 'tactical_analysis', 6, 'Tactical hub and predictions; exact post-match tactical reports vary by fixture.', ARRAY['site:totalfootballanalysis.com/match-analysis {HomeTeam} {AwayTeam} {Competition} {Year}', 'site:totalfootballanalysis.com {HomeTeam} {AwayTeam} {Competition} {Year} tactical analysis'], CURRENT_TIMESTAMP),
('coaches_voice', 'Coaches Voice', 'Web', 'https://learning.coachesvoice.com', 'tactical_analysis', 7, 'Coach-led tactical match analysis for marquee fixtures.', ARRAY['site:learning.coachesvoice.com {HomeTeam} {AwayTeam} {Competition} {Year} tactical analysis', 'site:learning.coachesvoice.com/cv {HomeTeam} {AwayTeam} {Competition} {Year}'], CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO UPDATE SET
  "name" = EXCLUDED."name",
  "platform" = EXCLUDED."platform",
  "baseUrl" = EXCLUDED."baseUrl",
  "sourceGroup" = EXCLUDED."sourceGroup",
  "priority" = EXCLUDED."priority",
  "notes" = EXCLUDED."notes",
  "searchTemplates" = EXCLUDED."searchTemplates",
  "updatedAt" = CURRENT_TIMESTAMP;

-- EventLink is optional, but when present it must be formatted like the MatchEvent eventKey.
ALTER TABLE "FootbMacMatchEvent" ADD CONSTRAINT "FootbMacMatchEvent_eventKey_format_chk"
CHECK ("eventKey" ~ '^[a-z0-9]+(_[a-z0-9]+)*$');

ALTER TABLE "FootbMacAnalysisBlock" ADD CONSTRAINT "FootbMacAnalysisBlock_eventLink_format_chk"
CHECK ("eventLink" IS NULL OR "eventLink" ~ '^[a-z0-9]+(_[a-z0-9]+)*$');

CREATE VIEW "FootbMacUnassignedFragments" AS
SELECT
  f."id",
  f."sourcePageId",
  p."fixtureId",
  p."sourceId",
  f."fragmentIndex",
  f."sectionTitle",
  f."fragmentText",
  f."confidence",
  f."createdAt",
  f."updatedAt"
FROM "FootbMacSourceFragment" f
JOIN "FootbMacSourcePage" p ON p."id" = f."sourcePageId"
WHERE f."assignmentStatusId" = 'unassigned';

CREATE VIEW "FootbMacBrokenEventLinks" AS
SELECT
  a."id" AS "analysisBlockId",
  a."fixtureId",
  a."eventLink",
  a."analysisTypeId",
  a."phaseId",
  a."claim",
  a."sourceUrl"
FROM "FootbMacAnalysisBlock" a
LEFT JOIN "FootbMacMatchEvent" e
  ON e."fixtureId" = a."fixtureId"
 AND e."eventKey" = a."eventLink"
WHERE a."eventLink" IS NOT NULL
  AND e."id" IS NULL;
