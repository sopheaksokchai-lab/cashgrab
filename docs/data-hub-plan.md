# Data Hub Plan

## Product Direction

This version is a non-technical company command center for SME owners.

The core product is data extraction and control:

- AI Agents produce work.
- Human Agents produce work.
- Projects collect company output.
- The Data Hub turns messy activity into clean, readable business records.

## Terms

- AI Agent: an AI worker configured in the system.
- Human Agent: a human employee represented in the system, including their company device, app, file, and workflow activity.
- Project: the business context where work belongs.
- Data Hub: the backend layer that stores clean records and indexes work.
- Trail: a readable human-facing summary of what was sent and received.
- Audit: raw technical logs kept for debugging, compliance, and replay.

## Storage Philosophy

Do not organize primarily by file type.

Organize by:

1. Agent: who produced the work.
2. Project: what the company produced.

File type is metadata, not the main folder logic.

## Folder Structure

```text
boardroom-data/
  agents/
    ai/
      agent-name/
        profile.json
        config.json
        index.json
        work/

    human/
      human-agent-name/
        profile.json
        devices.json
        index.json
        work/

  projects/
    project-name/
      project.json
      agents/
      runs/
      deliverables/
      trails/
        daily/
        weekly/
        monthly/

  inbox/
    unassigned/
    pending-review/

  staging/
    temp/
    failed/
    quarantine/

  audit/
    model-calls/
    connector-syncs/
    human-agent-activity/
    system/

  backups/
    daily/
    weekly/
    monthly/
```

## Prompt And Activity Trails

Human-facing project folders should not contain hundreds of prompt files.

Use one readable trail file per project per day:

```text
projects/project-name/trails/daily/2026-07-07_prompt-trail.md
```

This file should include only:

- what was sent
- what was received
- agent or human agent
- time
- model/source where relevant
- files created

Raw request and response logs remain in audit.

## Retention Defaults

Recommended defaults:

- Raw technical logs: 30-90 days.
- Daily readable trails: 1 year.
- Weekly/monthly summaries: permanent.
- Final deliverables: permanent.
- Business records: permanent unless company policy says otherwise.
- Temporary extraction files: 7 days.
- Failed import quarantine: 14 days.

## Integration Targets

Microsoft Office:

- Word
- Excel
- PowerPoint
- Outlook
- Exchange

CRM:

- Salesforce
- HubSpot
- Zoho CRM
- Microsoft Dynamics
- custom SME CRMs

BI:

- Power BI
- Excel dashboards
- Tableau
- Looker Studio
- Qlik
- Zoho Analytics
- Metabase

## Migration Flow

```text
select files/folders
scan
extract metadata/text/tables
classify
clean
map to agents/projects/business objects
store
review uncertain items
```

First implementation should be read-only and non-destructive.

Recommended extractor path:

```text
Boardroom backend -> Python extractor -> JSONL records -> Data Hub
```
