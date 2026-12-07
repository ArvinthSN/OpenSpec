---
name: openspec-propose-all
description: Generate multiple OpenSpec proposals from a requirement analysis and planning document in one batch with review and approval. Use when the user has a planning or requirement document and wants to create multiple proposals at once, or says "opsx propose-all", "openspec propose-all", or "propose all".
allowed-tools: Bash(openspec:*)
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
---

Propose multiple changes in batch from a requirement analysis and planning document.

**Planning boundary**: This workflow creates planning artifacts only. The user request that selected or triggered this workflow authorizes planning only, even if it asks to build or fix something. Do not edit project code. After all proposal artifacts are complete, stop. Do not start implementation in the same response, even if the initial request asks for it. Wait for a new user request after the artifacts are presented; then start the apply workflow.

I'll analyze your requirement-analysis document, extract all proposed specifications, present a consolidated proposal plan with dependencies, enforce a mandatory review and approval gate, and use OpenSpec's TypeScript batch engine to prepare, generate (in bounded batches), write, and validate each approved change.

With the default spec-driven schema, each generated change includes:
- `proposal.md` (what & why)
- `specs/<capability-path>/spec.md` (what the system must do - delta spec)
- `design.md` (how)
- `tasks.md` (implementation steps)

---

**Store selection:** If the user names a store (a store is a standalone OpenSpec repo registered on this machine) or the work lives in one, run `openspec store list --json` to discover registered store ids, then pass `--store <id>` on the commands that read or write specs and changes (`new change`, `status`, `instructions`, `list`, `show`, `validate`, `archive`, `doctor`, `context`, `schemas`, `view`). Once selected, treat `--store <id>` as sticky for the rest of the workflow. Every unscoped example of those commands below is shorthand: before running it, append the flag. For example, run `openspec status --change "<name>" --json --store "<id>"`, not the unscoped form shown below. Other commands do not take the flag. Hints printed by commands already carry the flag; keep it on follow-ups. Without a store, commands act on the nearest local `openspec/` root.

**Project check:** These steps expect a project that already uses OpenSpec. Before the first step that writes anything (`new change`, `archive`, `sync specs`, or authoring an artifact file), confirm the project has a root: run `openspec list --json` (with `--store <id>` when a store is selected, since the store is then the root) and read `root`. A root object means the project is set up. `"root": null` means it is not - there is no `openspec/` directory here, and a write such as `openspec new change` would create one as a side effect. The command also exits non-zero, which is that answer rather than a broken CLI, so read the JSON instead of retrying or working around it.

One `"root": null` is not about setup: when a `status` error message starts with `Declared in` or `Invalid store declaration in` and names this project's `openspec/config.yaml` (or `config.yml`), the project does use OpenSpec through a store it declares, which this machine cannot resolve (the store is not registered, or the `store:` line is malformed). Do not treat it as uninitialized and skip the branches below: stop before writing and show the user that error's `message` and `fix`.

Otherwise, with no root, what happens next depends on how this workflow was reached:

- **Auto-selected**: you chose this workflow yourself, without the user naming OpenSpec, naming this skill, or running its slash command. Stop using OpenSpec and answer the request normally, as you would with no OpenSpec installed. Do not ask them to set anything up and do not mention OpenSpec setup.
- **Explicit OpenSpec request**: the user named OpenSpec, named this skill, or ran its slash command. Stop before writing and ask how to proceed: set this project up (`openspec init`), target a store they already have (`--store <id>`), or continue without OpenSpec for this request. Wait for their answer.

In both branches, never create the root as a side effect: do not run `openspec init` until the user asks for it, do not hand-create `openspec/` files, and do not let a command create it.

**Input**: An optional file path to a requirement-analysis or planning document (e.g., `path/to/requirements.md`). If omitted, the default file `openspec/planning.md` is used.

**Steps**

1. **Locate and load the requirement document**

   a. Check if the user explicitly provided a document path in their command or prompt (e.g., `/opsx-propose-all path/to/doc.md`). If provided, verify that the file exists and is readable.
   b. If no path was provided, look for the default file:
      `openspec/planning.md`
   c. If the default file is not found, check for fallback planning files in the project root:
      - `OpenSpec_Requirement_Analysis_and_Planning.md`
      - `planning.md`
   d. If none of these files can be found, ask the user:
      > "Could not find `openspec/planning.md`. Please provide the path to your requirement-analysis or planning document:"
      Wait for their response and do not proceed without a valid document.
   e. Verify that the document is non-empty. Read and understand the **complete document**. Do not merely extract top-level headings or read only the first section. Read all requirement sections, architecture details, constraints, proposed specifications, and embedded proposal prompts.

2. **Load project context and existing changes**

   a. Run `openspec context --json` from the current working directory (or `openspec context --json --store "<store-id>"` when a registered store was explicitly selected). Use the returned `root.path` as the authoritative OpenSpec root. If context reports `no_openspec_root`, stop without creating or changing any files and follow the **Project check** above.
   b. Read `<root.path>/openspec/config.yaml` (or `config.yml` if `config.yaml` does not exist). If the file parses and contains a `context` string (up to 51,200 bytes in UTF-8), apply it as constraints across all proposals.
   c. Run `openspec list --json` to inspect existing active and archived changes in the project. Note existing change names to prevent accidental naming collisions.
   d. Determine the workflow schema: Use the configured default schema unless the user explicitly requested a specific schema via `--schema <schema-name>`.

3. **Full requirement analysis**

   Thoroughly analyze the complete document to understand:
   - **Project Goals & Scope**: The core problem, business objectives, and functional/non-functional scope.
   - **Architecture & Technical Constraints**: System design, technologies, frameworks, external integrations, and constraints.
   - **Specification Extraction**: Dynamically identify every proposed specification or change described in the document (whether 2, 5, 10, 20, or more). Do NOT hardcode or omit any specifications simply because the document is long.
   - For each identified specification, extract:
     - **Identifier / #**: Sequential number and reference ID.
     - **Change Name**: Valid kebab-case name (e.g., `identity-and-access`, `quote-pricing`).
     - **Purpose & Scope**: What the capability does and its boundaries.
     - **Requirements Covered**: List of specific functional and non-functional requirements mapped from the document.
     - **Expected Deliverables**: Specs, delta capabilities, designs, and tasks.
     - **Proposal Prompt**: The exact proposal prompt text provided in the document for generating this change. Preserve the original prompt text accurately.
     - **Dependencies**: Which other specifications this specification depends on (e.g., Auth must precede User Profile).
     - **Implementation Order**: Derive a topological order respecting all dependencies.
     - **Potential Overlaps**: Note any shared data models, interfaces, or scope boundaries.

4. **Build a consolidated proposal plan**

   Before creating any proposals or modifying any files, prepare a comprehensive proposal plan containing:

   **A. Project Summary**
   A concise summary of the overall project, architecture, and technology stack as understood from the document and project context.

   **B. Specification Inventory**
   Present all identified specifications in a structured Markdown table:
   | # | Specification | Purpose | Requirements Covered | Dependencies |
   |---|---|---|---|---|

   **C. Proposal Prompt Inventory**
   List each specification with the exact proposal prompt that will be used to generate it:
   - **# - <Specification Name>**: `<extracted proposal prompt>`

   **D. Dependency Analysis & Execution Sequence**
   - **Independent specifications**: Can be created first with no prerequisites.
   - **Dependent specifications**: Listed in their strict topological sequence.
   - **Dependency check**: Confirm there are no circular dependencies or unclear orderings.

   **E. Validation & Coverage Check**
   - Confirm that every major requirement from the input document is covered by at least one specification.
   - Confirm that every specification has a concrete proposal prompt.
   - Confirm specification boundaries are well-sized (not overly broad or duplicated).

5. **MANDATORY User Review and Approval Gate**

   **CRITICAL RULE**: You must NEVER create proposals or modify files immediately after analyzing the document. You must present the complete proposal plan to the user and request explicit confirmation.

   Present the proposal plan and provide these four options:

   - **Option 1 — Approve All**: The user approves the entire proposal plan. Proceed to create all approved proposals in the established dependency order.
   - **Option 2 — Modify**: The user requests adjustments to specification names, scope, prompts, dependencies, or ordering. Apply the modifications, display the updated plan, and require re-approval before proceeding.
   - **Option 3 — Exclude Specifications**: The user selects one or more specifications to exclude from this run. Remove them, re-evaluate dependency impacts on remaining specifications, explain any consequences, and obtain confirmation.
   - **Option 4 — Cancel**: Abort the batch workflow. Do not create any changes or modify any files.

   **Approval Rules**:
   - Explicit confirmation is mandatory. Do not infer approval from silence or ambiguity.
   - Do not create any changes prior to approval.
   - If the user cancels, stop safely.

6. **TypeScript-Orchestrated Batch Proposal Generation (Checkpointed & Resumable)**

   Once explicit approval is received, let OpenSpec's TypeScript orchestration handle preparation, instruction caching, batching, checkpointing, safe file writing, targeted retries, and validation—do NOT repeatedly call `openspec new change`, `openspec status`, or `openspec instructions` per artifact in a loop, and NEVER assume a batch succeeded unless the CLI write/checkpoint call succeeded.

   a. **Check for an existing unfinished run (Resume Gate)**:
      Run:
      ```bash
      openspec propose-all status --json
      ```
      - If a compatible unfinished run exists (`status` is not `completed`), report its progress to the user and ask whether to **Resume** (`openspec propose-all resume --json`) or **Start a fresh run** (or `openspec propose-all reset --yes`).
      - On resume, process only `remainingBatches` from `openspec propose-all resume --json` (using any `stagedArtifacts` directly without regenerating). If `needsValidationOnly` is true, skip directly to step 6d.

   b. **Analyze dependencies, estimate token budget, and prepare token-aware batches**:
      Run:
      ```bash
      openspec propose-all analyze --doc "<path-to-planning-doc>" --json
      openspec propose-all estimate --doc "<path-to-planning-doc>" --json
      openspec propose-all plan --doc "<path-to-planning-doc>" --strategy token-aware --json
      ```
      (If you know the active model or host context limits, pass `--model "<model>"` / `--context-window <n>` / `--max-output-tokens <n>` to `estimate` and `plan`, or configure `proposeAll.context` in `openspec/config.yaml`.)
      Follow the validated topological `executionOrder` and `batchPlan.batches` from `plan` (do not rearrange specifications arbitrarily). Then initialize preparation and checkpointing in one CLI call:
      ```bash
      openspec propose-all prepare --changes "<c1>,<c2>,..." --checkpoint --json
      ```
      (Add `--schema "<schema-name>"` if a non-default schema was requested, `--batch-size <n>` if a fixed batch size was requested, `--root "<root.path>"` when targeting a store-resolved root, and `--allow-existing` only after confirming with the user if any change already exists).

      This returns `runId`, cached `instructionPack`, `preparedChanges`, `batches`, and `preparationFailures`.

   c. **Generate, write, and checkpoint each batch**:
      Process `batches` sequentially in dependency order:
      - For every change in the current batch, generate the content for each required artifact in `instructionPack.buildOrder` using the cached `instructionPack.artifacts[artifactId]` (`instruction`, `template`, `rules`) and the change's requirements/prompt.
      - Choose the output path before creating anything. If `resolvedOutputPath` (or `outputPathPattern`) is a glob, follow `instruction` to choose a concrete path inside `changeRoot`, and verify it remains inside `changeRoot` after resolving symlinks, both in its parent directories and in the file itself if it already exists; if it does not, stop and tell the user. Otherwise use the prepared path from `preparedChanges[changeId].artifactPaths[artifactId]`.
      - If the `instruction` field delegates creation to a specific skill or command, invoke it only if it can write the artifact to that output path; otherwise stop and tell the user. Then verify the artifact file exists at that output path.
      - Otherwise, pass the batch's generated artifacts as a `GeneratedBatch` JSON payload (`{ batchId, artifacts: [{ changeId, artifactType, outputPath, content }] }`) and write it to that output path via:
        ```bash
        openspec propose-all write --batch - --run-id "<runId>" --json
        ```
        (When runtime/provider token counts are known for the batch, also pass `--input-tokens <n> --output-tokens <n> --usage-source runtime_reported`.)
      - If any artifact or batch fails, use targeted retry within the configured limit:
        ```bash
        openspec propose-all retry --run-id "<runId>" --batch "<batchId>" --json
        ```
        and retry only the failed `retryItems` (reusing `stagedPayload` when present). If retries are exhausted, record it as `Failed`, mark downstream dependent changes as `Skipped (blocked by dependency: <failed-spec>)`, and continue processing unaffected batches.

   d. **Validate, review cross-specification consistency, and generate token report**:
      Run:
      ```bash
      openspec propose-all validate --changes "<generated-c1>,<generated-c2>,..." --run-id "<runId>" --json
      openspec propose-all review --changes "<generated-c1>,<generated-c2>,..." --doc "<path-to-planning-doc>" --run-id "<runId>" --json
      openspec propose-all token-report --run-id "<runId>" --json
      ```
      Only mark the run as completed when `validate` reports 0 failures. If `review` reports critical cross-specification conflicts against the source requirements, present them clearly and use targeted retry (`openspec propose-all retry`) only for resolved corrections without overwriting user-modified files. Record `Validated` vs `Failed` per change from `outcomes`.

7. **Final Consolidated Execution Report**

   After all approved specifications have been processed, present a consolidated execution report distinguishing generated, validated, failed, and skipped changes:

   **OpenSpec Batch Proposal Results**
   - **Total identified**: <count>
   - **Approved**: <count>
   - **Successfully created & validated**: <count>
   - **Failed (preparation / generation / write / validation)**: <count>
   - **Skipped**: <count>

   | # | Specification | Status | Change Name | Location / Details |
   |---|---|---|---|---|
   | 1 | <Name> | Validated | `<change-name>` | `openspec/changes/<change-name>/` |
   | 2 | <Name> | Failed | `<change-name>` | <Error details> |
   | 3 | <Name> | Skipped | `<change-name>` | Blocked by dependency / Excluded |

   **Next Steps**:
   - Provide summary of validated changes.
   - Handoff note: "All approved proposal artifacts have been created. When you are ready to review or implement a change, run `/openspec-apply-change` or ask me to apply this change."

**Artifact Creation Guidelines**
- Follow the `instruction` field from `instructionPack.artifacts` for each artifact type.
- Each specification MUST become its own independent change directory under `openspec/changes/<change-name>/`. Do NOT merge multiple specifications into one change.
- Never edit project code during this workflow. Respect the planning boundary.
- Supply completed predecessor artifact content when generating dependent artifacts.
