import { COMMON_FLAGS } from './shared-flags.js';
import type { CommandDefinition } from './types.js';
export const COMMAND_REGISTRY: CommandDefinition[] = [
  {
    name: 'init',
    description: 'Initialize OpenSpec in your project',
    acceptsPositional: true,
    positionalType: 'path',
    positionals: [{ name: 'path', type: 'path', optional: true }],
    flags: [
      {
        name: 'tools',
        description: 'Configure AI tools non-interactively (e.g., "all", "none", or comma-separated tool IDs)',
        takesValue: true,
      },
      {
        name: 'language',
        description: 'Write new OpenSpec artifacts in this language',
        takesValue: true,
      },
      {
        name: 'force',
        description: 'Auto-cleanup legacy files without prompting',
      },
      {
        name: 'profile',
        description: 'Override global config profile (core or custom)',
        takesValue: true,
        values: ['core', 'custom'],
      },
      {
        name: 'no-animation',
        description: 'Show a static welcome screen instead of the animated one',
      },
      {
        name: 'copilot-cloud',
        description: 'Generate GitHub Copilot cloud coding-agent files (opt-in; default: prompt)',
      },
      {
        name: 'no-copilot-cloud',
        description: 'Skip generating GitHub Copilot cloud coding-agent files',
      },
    ],
  },
  {
    name: 'update',
    description: 'Update OpenSpec instruction files',
    acceptsPositional: true,
    positionalType: 'path',
    positionals: [{ name: 'path', type: 'path', optional: true }],
    flags: [
      {
        name: 'force',
        description: 'Force update even when tools are up to date',
      },
      {
        name: 'dry-run',
        description: 'Report what the update would change without writing anything',
      },
      {
        name: 'json',
        description: 'With --dry-run, print the planned changes as JSON',
      },
    ],
  },
  {
    name: 'install',
    description: 'Install the standalone openspec, which runs without Node.js (latest release unless [version] is given)',
    acceptsPositional: true,
    positionals: [{ name: 'version', optional: true }],
    flags: [],
  },
  {
    name: 'version',
    description: 'Report the installed OpenSpec version and update availability',
    flags: [
      COMMON_FLAGS.json,
      {
        name: 'check',
        description: 'Check the registry for a newer version',
      },
    ],
  },
  {
    name: 'list',
    description: 'List items (changes by default, or specs with --specs)',
    flags: [
      {
        name: 'specs',
        description: 'List specs instead of changes',
      },
      {
        name: 'changes',
        description: 'List changes explicitly (default)',
      },
      {
        name: 'archived',
        description: 'Show only archived changes',
      },
      {
        name: 'all',
        description: 'Show both active and archived changes',
      },
      {
        name: 'sort',
        description: 'Sort order: "recent" (default) or "name"',
        takesValue: true,
        values: ['recent', 'name'],
      },
      COMMON_FLAGS.json,
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'view',
    description: 'Display an interactive dashboard of specs and changes',
    flags: [
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'validate',
    description: 'Validate changes and specs',
    acceptsPositional: true,
    positionalType: 'change-or-spec-id',
    positionals: [{ name: 'item-name', type: 'change-or-spec-id', optional: true }],
    flags: [
      {
        name: 'all',
        description: 'Validate all changes and specs',
      },
      {
        name: 'changes',
        description: 'Validate all changes',
      },
      {
        name: 'specs',
        description: 'Validate all specs',
      },
      {
        name: 'archived',
        description: 'Validate that archived changes have all tasks completed (for pre-commit linting)',
      },
      {
        name: 'report',
        description: 'Select bulk report content',
        takesValue: true,
        values: ['full', 'findings'],
      },
      COMMON_FLAGS.type,
      COMMON_FLAGS.strict,
      COMMON_FLAGS.jsonValidation,
      {
        name: 'concurrency',
        description: 'Max concurrent validations (defaults to env OPENSPEC_CONCURRENCY or 6)',
        takesValue: true,
      },
      COMMON_FLAGS.noInteractive,
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'show',
    description: 'Show a change or spec',
    acceptsPositional: true,
    positionalType: 'change-or-spec-id',
    positionals: [{ name: 'item-name', type: 'change-or-spec-id', optional: true }],
    flags: [
      COMMON_FLAGS.json,
      COMMON_FLAGS.type,
      COMMON_FLAGS.noInteractive,
      {
        name: 'deltas-only',
        description: 'Show only deltas (JSON only, change-specific)',
      },
      {
        name: 'requirements-only',
        description: 'Alias for --deltas-only (deprecated, change-specific)',
      },
      {
        name: 'diff',
        description: 'Show per-requirement diffs for delta specs (change-specific)',
      },
      {
        name: 'requirements',
        description: 'Show only requirements, exclude scenarios (JSON only, spec-specific)',
      },
      {
        name: 'no-scenarios',
        description: 'Exclude scenario content (JSON only, spec-specific)',
      },
      {
        name: 'requirement',
        short: 'r',
        description: 'Show specific requirement by ID (JSON only, spec-specific)',
        takesValue: true,
      },
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'archive',
    description: 'Archive a completed change and update main specs',
    acceptsPositional: true,
    positionalType: 'change-id',
    positionals: [{ name: 'change-name', type: 'change-id', optional: true }],
    flags: [
      {
        name: 'yes',
        short: 'y',
        description: 'Skip confirmation prompts',
      },
      {
        name: 'skip-specs',
        description: 'Skip spec update operations',
      },
      {
        name: 'no-validate',
        description: 'Skip validation (not recommended)',
      },
      {
        name: 'json',
        description: 'Output as JSON (non-interactive)',
      },
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'status',
    description: 'Display artifact completion status for a change',
    flags: [
      {
        name: 'change',
        description: 'Change name to show status for',
        takesValue: true,
      },
      {
        name: 'all',
        description: 'Show status for all active changes',
      },
      {
        name: 'schema',
        description: 'Schema override',
        takesValue: true,
      },
      COMMON_FLAGS.json,
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'instructions',
    description: 'Output enriched instructions for artifacts, apply, or archive',
    acceptsPositional: true,
    positionals: [{ name: 'artifact', optional: true }],
    flags: [
      {
        name: 'change',
        description: 'Change name',
        takesValue: true,
      },
      {
        name: 'schema',
        description: 'Schema override',
        takesValue: true,
      },
      COMMON_FLAGS.json,
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'templates',
    description: 'Show resolved template paths for all artifacts in a schema',
    flags: [
      {
        name: 'schema',
        description: 'Schema to use',
        takesValue: true,
      },
      COMMON_FLAGS.json,
    ],
  },
  {
    name: 'schemas',
    description: 'List available workflow schemas with descriptions',
    flags: [
      COMMON_FLAGS.json,
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'new',
    description: 'Create new items',
    flags: [],
    subcommands: [
      {
        name: 'change',
        description: 'Create a new change directory',
        acceptsPositional: true,
        positionals: [{ name: 'name' }],
        flags: [
          {
            name: 'description',
            description: 'Description to add to README.md',
            takesValue: true,
          },
          {
            name: 'goal',
            description: 'Optional goal metadata to store with the change',
            takesValue: true,
          },
          {
            name: 'schema',
            description: 'Workflow schema to use',
            takesValue: true,
          },
          COMMON_FLAGS.json,
          COMMON_FLAGS.store,
        ],
      },
    ],
  },
  {
    name: 'store',
    description:
      'Create and manage stores - standalone OpenSpec repos you register on this machine',
    flags: [],
    subcommands: [
      {
        name: 'setup',
        description: 'Create or register a local store',
        acceptsPositional: true,
        positionals: [{ name: 'id', optional: true }],
        flags: [
          {
            name: 'path',
            description: 'Directory to use for the store',
            takesValue: true,
            completionType: 'path',
          },
          {
            name: 'init-git',
            description: 'Initialize a Git repository in the store',
          },
          {
            name: 'no-init-git',
            description: 'Skip Git repository initialization',
          },
          {
            name: 'remote',
            description: 'Canonical clone source recorded in store.yaml',
            takesValue: true,
          },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'register',
        description: 'Register an existing store directory',
        acceptsPositional: true,
        positionals: [{ name: 'path', type: 'path', optional: true }],
        flags: [
          {
            name: 'id',
            description: 'Store id',
            takesValue: true,
          },
          {
            name: 'yes',
            description: 'Confirm creating store identity metadata',
          },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'unregister',
        description: 'Forget a local store registration without deleting files',
        acceptsPositional: true,
        positionals: [{ name: 'id' }],
        flags: [
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'remove',
        description: 'Forget a local store registration and delete its local folder',
        acceptsPositional: true,
        positionals: [{ name: 'id' }],
        flags: [
          {
            name: 'yes',
            description: 'Confirm local store folder deletion',
          },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'list',
        description: 'List registered stores',
        flags: [
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'ls',
        description: 'List registered stores',
        flags: [
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'doctor',
        description: 'Check local store registration and metadata',
        acceptsPositional: true,
        positionals: [{ name: 'id', optional: true }],
        flags: [
          COMMON_FLAGS.json,
        ],
      },
    ],
  },
  {
    name: 'context',
    description: 'Print the working context for the resolved OpenSpec root',
    flags: [
      COMMON_FLAGS.json,
      COMMON_FLAGS.store,
      {
        name: 'code-workspace',
        description: 'Also write a VS Code workspace file for the set',
        takesValue: true,
        completionType: 'path',
      },
      {
        name: 'force',
        description: 'Overwrite an existing --code-workspace file',
      },
    ],
  },
  {
    name: 'doctor',
    description: 'Report relationship health for the resolved OpenSpec root',
    flags: [
      COMMON_FLAGS.json,
      COMMON_FLAGS.store,
    ],
  },
  {
    name: 'workset',
    description: 'Compose, keep, and open personal working views (purely local)',
    flags: [],
    subcommands: [
      {
        name: 'create',
        description: 'Compose and save a named working view of folders you choose',
        acceptsPositional: true,
        positionals: [{ name: 'name', optional: true }],
        flags: [
          {
            name: 'member',
            description:
              'Member folder as <path> or <name>=<path>; repeatable, first is the primary',
            takesValue: true,
            completionType: 'path',
          },
          {
            name: 'tool',
            description: 'Preferred tool to open this workset with',
            takesValue: true,
          },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'list',
        description: 'Show saved worksets with their members',
        flags: [COMMON_FLAGS.json],
      },
      {
        name: 'ls',
        description: 'Show saved worksets with their members',
        flags: [COMMON_FLAGS.json],
      },
      {
        name: 'open',
        description:
          'Open a saved workset in your tool (editor window or agent session)',
        acceptsPositional: true,
        positionals: [{ name: 'name' }],
        flags: [
          {
            name: 'tool',
            description: 'Open with this tool just this once',
            takesValue: true,
          },
        ],
      },
      {
        name: 'remove',
        description: 'Delete a saved workset (member folders are never touched)',
        acceptsPositional: true,
        positionals: [{ name: 'name' }],
        flags: [
          {
            name: 'yes',
            description: 'Confirm removal non-interactively',
          },
          COMMON_FLAGS.json,
        ],
      },
    ],
  },
  {
    name: 'feedback',
    description: 'Submit feedback about OpenSpec',
    acceptsPositional: true,
    positionals: [{ name: 'message' }],
    flags: [
      {
        name: 'body',
        description: 'Detailed description for the feedback',
        takesValue: true,
      },
    ],
  },
  {
    name: 'change',
    description: 'Manage OpenSpec change proposals (deprecated)',
    flags: [],
    subcommands: [
      {
        name: 'show',
        description: 'Show a change proposal',
        acceptsPositional: true,
        positionalType: 'change-id',
        positionals: [{ name: 'change-name', type: 'change-id', optional: true }],
        flags: [
          COMMON_FLAGS.json,
          {
            name: 'deltas-only',
            description: 'Show only deltas (JSON only)',
          },
          {
            name: 'requirements-only',
            description: 'Alias for --deltas-only (deprecated)',
          },
          {
            name: 'diff',
            description: 'Show per-requirement diffs for delta specs',
          },
          COMMON_FLAGS.noInteractive,
        ],
      },
      {
        name: 'list',
        description: 'List all active changes (deprecated)',
        flags: [
          COMMON_FLAGS.json,
          {
            name: 'long',
            description: 'Show id and title with counts',
          },
        ],
      },
      {
        name: 'validate',
        description: 'Validate a change proposal',
        acceptsPositional: true,
        positionalType: 'change-id',
        positionals: [{ name: 'change-name', type: 'change-id', optional: true }],
        flags: [
          COMMON_FLAGS.strict,
          COMMON_FLAGS.jsonValidation,
          COMMON_FLAGS.noInteractive,
        ],
      },
    ],
  },
  {
    name: 'spec',
    description: 'Manage OpenSpec specifications',
    flags: [],
    subcommands: [
      {
        name: 'show',
        description: 'Show a specification',
        acceptsPositional: true,
        positionalType: 'spec-id',
        positionals: [{ name: 'spec-id', type: 'spec-id', optional: true }],
        flags: [
          COMMON_FLAGS.json,
          {
            name: 'requirements',
            description: 'Show only requirements, exclude scenarios (JSON only)',
          },
          {
            name: 'no-scenarios',
            description: 'Exclude scenario content (JSON only)',
          },
          {
            name: 'requirement',
            short: 'r',
            description: 'Show specific requirement by ID (JSON only)',
            takesValue: true,
          },
          COMMON_FLAGS.noInteractive,
        ],
      },
      {
        name: 'list',
        description: 'List all specifications',
        flags: [
          COMMON_FLAGS.json,
          {
            name: 'long',
            description: 'Show id and title with counts',
          },
        ],
      },
      {
        name: 'validate',
        description: 'Validate a specification',
        acceptsPositional: true,
        positionalType: 'spec-id',
        positionals: [{ name: 'spec-id', type: 'spec-id', optional: true }],
        flags: [
          COMMON_FLAGS.strict,
          COMMON_FLAGS.jsonValidation,
          COMMON_FLAGS.noInteractive,
        ],
      },
    ],
  },
  {
    name: 'completion',
    description: 'Manage shell completions for OpenSpec CLI',
    flags: [],
    subcommands: [
      {
        name: 'generate',
        description: 'Generate completion script for a shell (outputs to stdout)',
        acceptsPositional: true,
        positionalType: 'shell',
        positionals: [{ name: 'shell', type: 'shell', optional: true }],
        flags: [],
      },
      {
        name: 'install',
        description: 'Install completion script for a shell',
        acceptsPositional: true,
        positionalType: 'shell',
        positionals: [{ name: 'shell', type: 'shell', optional: true }],
        flags: [
          {
            name: 'verbose',
            description: 'Show detailed installation output',
          },
        ],
      },
      {
        name: 'uninstall',
        description: 'Uninstall completion script for a shell',
        acceptsPositional: true,
        positionalType: 'shell',
        positionals: [{ name: 'shell', type: 'shell', optional: true }],
        flags: [
          {
            name: 'yes',
            short: 'y',
            description: 'Skip confirmation prompts',
          },
        ],
      },
    ],
  },
  {
    name: 'config',
    description: 'View and modify global OpenSpec configuration',
    flags: [
      {
        name: 'scope',
        description: 'Config scope (only "global" supported currently)',
        takesValue: true,
        values: ['global'],
      },
    ],
    subcommands: [
      {
        name: 'path',
        description: 'Show config file location',
        flags: [],
      },
      {
        name: 'list',
        description: 'Show all current settings',
        flags: [
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'get',
        description: 'Get a specific value (raw, scriptable)',
        acceptsPositional: true,
        positionals: [{ name: 'key' }],
        flags: [],
      },
      {
        name: 'set',
        description: 'Set a value (auto-coerce types)',
        acceptsPositional: true,
        positionals: [{ name: 'key' }, { name: 'value' }],
        flags: [
          {
            name: 'string',
            description: 'Force value to be stored as string',
          },
          {
            name: 'allow-unknown',
            description: 'Allow setting unknown keys',
          },
        ],
      },
      {
        name: 'unset',
        description: 'Remove a key (revert to default)',
        acceptsPositional: true,
        positionals: [{ name: 'key' }],
        flags: [],
      },
      {
        name: 'reset',
        description: 'Reset configuration to defaults',
        flags: [
          {
            name: 'all',
            description: 'Reset all configuration (required)',
          },
          {
            name: 'yes',
            short: 'y',
            description: 'Skip confirmation prompts',
          },
        ],
      },
      {
        name: 'edit',
        description: 'Open config in $EDITOR',
        flags: [],
      },
      {
        name: 'profile',
        description: 'Configure workflow profile (interactive picker or preset shortcut)',
        acceptsPositional: true,
        positionals: [{ name: 'preset', optional: true }],
        flags: [],
      },
    ],
  },
  {
    name: 'schema',
    description: 'Manage workflow schemas',
    flags: [],
    subcommands: [
      {
        name: 'which',
        description: 'Show where a schema resolves from',
        acceptsPositional: true,
        positionalType: 'schema-name',
        positionals: [{ name: 'name', type: 'schema-name', optional: true }],
        flags: [
          COMMON_FLAGS.json,
          {
            name: 'all',
            description: 'List all schemas with their resolution sources',
          },
        ],
      },
      {
        name: 'validate',
        description: 'Validate a schema structure and templates',
        acceptsPositional: true,
        positionalType: 'schema-name',
        positionals: [{ name: 'name', type: 'schema-name', optional: true }],
        flags: [
          COMMON_FLAGS.json,
          {
            name: 'verbose',
            description: 'Show detailed validation steps',
          },
        ],
      },
      {
        name: 'fork',
        description: 'Copy an existing schema to project for customization',
        acceptsPositional: true,
        positionalType: 'schema-name',
        positionals: [
          { name: 'source', type: 'schema-name' },
          { name: 'name', optional: true },
        ],
        flags: [
          COMMON_FLAGS.json,
          {
            name: 'force',
            description: 'Overwrite existing destination',
          },
        ],
      },
      {
        name: 'init',
        description: 'Create a new project-local schema',
        acceptsPositional: true,
        positionals: [{ name: 'name' }],
        flags: [
          COMMON_FLAGS.json,
          {
            name: 'description',
            description: 'Schema description',
            takesValue: true,
          },
          {
            name: 'artifacts',
            description: 'Comma-separated artifact IDs',
            takesValue: true,
          },
          {
            name: 'default',
            description: 'Set as project default schema',
          },
          {
            name: 'no-default',
            description: 'Do not prompt to set as default',
          },
          {
            name: 'force',
            description: 'Overwrite existing schema',
          },
        ],
      },
    ],
  },
  {
    name: 'parse-doc',
    description:
      'Extract structured Markdown/text from a requirement document (.pdf, .docx, .xlsx, .csv, .md, .txt)',
    acceptsPositional: true,
    positionals: [{ name: 'file' }],
    flags: [COMMON_FLAGS.json],
  },
  {
    name: 'propose-all',
    description: 'Batch preparation, writing, validation, and recovery helpers for /opsx:propose-all',
    flags: [],
    subcommands: [
      {
        name: 'prepare',
        description: 'Prepare changes, cache schema instructions, and build batches',
        flags: [
          {
            name: 'changes',
            description: 'Comma-separated list of kebab-case change IDs',
            takesValue: true,
          },
          {
            name: 'schema',
            description: 'Workflow schema override',
            takesValue: true,
          },
          {
            name: 'batch-size',
            description: 'Number of changes per batch (default: 3)',
            takesValue: true,
          },
          {
            name: 'allow-existing',
            description: 'Reuse existing change directories instead of failing',
          },
          {
            name: 'checkpoint',
            description: 'Create a persistent Phase 2 checkpoint for this run',
          },
          {
            name: 'run-id',
            description: 'Explicit run ID for checkpointing',
            takesValue: true,
          },
          {
            name: 'max-retries',
            description: 'Maximum retry attempts per artifact (default: 2)',
            takesValue: true,
          },
          {
            name: 'root',
            description: 'Explicit OpenSpec root path',
            takesValue: true,
            completionType: 'path',
          },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'write',
        description: 'Validate and write a generated batch of artifacts to disk',
        flags: [
          {
            name: 'batch',
            description: 'Path to GeneratedBatch JSON file, or "-" for stdin',
            takesValue: true,
            completionType: 'path',
          },
          {
            name: 'schema',
            description: 'Workflow schema override',
            takesValue: true,
          },
          {
            name: 'overwrite',
            description: 'Allow overwriting existing non-empty files',
          },
          {
            name: 'run-id',
            description: 'Run ID to stage artifacts and update checkpoint',
            takesValue: true,
          },
          {
            name: 'input-tokens',
            description: 'Actual input tokens reported for this batch',
            takesValue: true,
          },
          {
            name: 'output-tokens',
            description: 'Actual output tokens reported for this batch',
            takesValue: true,
          },
          {
            name: 'usage-source',
            description: 'Measurement source: estimated, exact_local, runtime_reported, or provider_reported',
            takesValue: true,
          },
          {
            name: 'root',
            description: 'Explicit OpenSpec root path',
            takesValue: true,
            completionType: 'path',
          },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'validate',
        description: 'Validate generated changes in batch',
        flags: [
          {
            name: 'changes',
            description: 'Comma-separated list of change IDs to validate',
            takesValue: true,
          },
          {
            name: 'strict',
            description: 'Treat warnings as validation errors',
          },
          {
            name: 'run-id',
            description: 'Run ID to mark validated artifacts and complete run',
            takesValue: true,
          },
          {
            name: 'root',
            description: 'Explicit OpenSpec root path',
            takesValue: true,
            completionType: 'path',
          },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'status',
        description: 'Show checkpoint execution status for a propose-all run',
        flags: [
          {
            name: 'run-id',
            description: 'Run ID (defaults to active run)',
            takesValue: true,
          },
          {
            name: 'root',
            description: 'Explicit OpenSpec root path',
            takesValue: true,
            completionType: 'path',
          },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'resume',
        description: 'Reconcile filesystem and return remaining batches for an interrupted run',
        flags: [
          {
            name: 'run-id',
            description: 'Run ID (defaults to active run)',
            takesValue: true,
          },
          {
            name: 'schema',
            description: 'Expected schema name for compatibility check',
            takesValue: true,
          },
          {
            name: 'root',
            description: 'Explicit OpenSpec root path',
            takesValue: true,
            completionType: 'path',
          },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'retry',
        description: 'Prepare targeted retry for failed artifacts, changes, or batches',
        flags: [
          {
            name: 'run-id',
            description: 'Run ID (defaults to active run)',
            takesValue: true,
          },
          {
            name: 'batch',
            description: 'Retry only failed items in this batch',
            takesValue: true,
          },
          {
            name: 'change',
            description: 'Retry only failed items in this change',
            takesValue: true,
          },
          {
            name: 'artifact',
            description: 'Retry specific artifact (<artifactType> or <changeId>:<artifactType>)',
            takesValue: true,
          },
          {
            name: 'max-retries',
            description: 'Override maximum retry limit',
            takesValue: true,
          },
          {
            name: 'force-retry',
            description: 'Retry even if maxRetries was reached',
          },
          {
            name: 'root',
            description: 'Explicit OpenSpec root path',
            takesValue: true,
            completionType: 'path',
          },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'reset',
        description: 'Reset checkpoint and staging data without deleting OpenSpec changes',
        flags: [
          {
            name: 'run-id',
            description: 'Run ID (defaults to active run)',
            takesValue: true,
          },
          {
            name: 'yes',
            description: 'Confirm reset of checkpoint metadata',
          },
          {
            name: 'force-unlock',
            description: 'Remove a stale checkpoint lock during reset',
          },
          {
            name: 'root',
            description: 'Explicit OpenSpec root path',
            takesValue: true,
            completionType: 'path',
          },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'analyze',
        description: 'Analyze specification dependencies, complexity, and requirement coverage',
        flags: [
          {
            name: 'doc',
            description: 'Path to planning document',
            takesValue: true,
            completionType: 'path',
          },
          {
            name: 'root',
            description: 'Explicit OpenSpec root path',
            takesValue: true,
            completionType: 'path',
          },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'plan',
        description: 'Build semantic groups and an adaptive, fixed, or token-aware execution plan',
        flags: [
          {
            name: 'doc',
            description: 'Path to planning document',
            takesValue: true,
            completionType: 'path',
          },
          {
            name: 'strategy',
            description: 'Batching strategy: fixed, adaptive, or token-aware',
            takesValue: true,
          },
          {
            name: 'batch-size',
            description: 'Fixed batch size override',
            takesValue: true,
          },
          {
            name: 'min-batch-size',
            description: 'Minimum adaptive batch size',
            takesValue: true,
          },
          {
            name: 'max-batch-size',
            description: 'Maximum adaptive batch size',
            takesValue: true,
          },
          {
            name: 'context-budget',
            description: 'Optional host context budget hint',
            takesValue: true,
          },
          {
            name: 'model',
            description: 'Target model identifier for context budgeting',
            takesValue: true,
          },
          {
            name: 'tokenizer',
            description: 'Tokenizer identifier override',
            takesValue: true,
          },
          {
            name: 'context-window',
            description: 'Model context window limit in tokens',
            takesValue: true,
          },
          {
            name: 'max-input-tokens',
            description: 'Explicit max input tokens limit',
            takesValue: true,
          },
          {
            name: 'max-output-tokens',
            description: 'Explicit max output tokens limit',
            takesValue: true,
          },
          {
            name: 'output-reserve',
            description: 'Reserved output tokens per batch',
            takesValue: true,
          },
          {
            name: 'estimation-mode',
            description: 'Token estimation mode: heuristic, exact_local, or auto',
            takesValue: true,
          },
          {
            name: 'schema',
            description: 'Workflow schema override',
            takesValue: true,
          },
          {
            name: 'run-id',
            description: 'Persist plan onto an existing checkpoint run',
            takesValue: true,
          },
          {
            name: 'root',
            description: 'Explicit OpenSpec root path',
            takesValue: true,
            completionType: 'path',
          },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'estimate',
        description: 'Estimate token budget and token-aware batches for a planning document',
        flags: [
          {
            name: 'doc',
            description: 'Path to planning document',
            takesValue: true,
            completionType: 'path',
          },
          {
            name: 'batch-size',
            description: 'Maximum specifications per batch override',
            takesValue: true,
          },
          {
            name: 'max-batch-size',
            description: 'Maximum specifications per batch',
            takesValue: true,
          },
          {
            name: 'model',
            description: 'Target model identifier for context budgeting',
            takesValue: true,
          },
          {
            name: 'tokenizer',
            description: 'Tokenizer identifier override',
            takesValue: true,
          },
          {
            name: 'context-window',
            description: 'Model context window limit in tokens',
            takesValue: true,
          },
          {
            name: 'max-input-tokens',
            description: 'Explicit max input tokens limit',
            takesValue: true,
          },
          {
            name: 'max-output-tokens',
            description: 'Explicit max output tokens limit',
            takesValue: true,
          },
          {
            name: 'output-reserve',
            description: 'Reserved output tokens per batch',
            takesValue: true,
          },
          {
            name: 'estimation-mode',
            description: 'Token estimation mode: heuristic, exact_local, or auto',
            takesValue: true,
          },
          {
            name: 'schema',
            description: 'Workflow schema override',
            takesValue: true,
          },
          {
            name: 'run-id',
            description: 'Persist token budget and estimates onto an existing checkpoint run',
            takesValue: true,
          },
          {
            name: 'root',
            description: 'Explicit OpenSpec root path',
            takesValue: true,
            completionType: 'path',
          },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'token-report',
        description: 'Display estimated and reported token usage for a propose-all run',
        flags: [
          {
            name: 'run-id',
            description: 'Checkpoint run ID (defaults to latest)',
            takesValue: true,
          },
          {
            name: 'root',
            description: 'Explicit OpenSpec root path',
            takesValue: true,
            completionType: 'path',
          },
          COMMON_FLAGS.json,
        ],
      },
      {
        name: 'review',
        description: 'Run cross-specification consistency review and requirement traceability checks',
        flags: [
          {
            name: 'changes',
            description: 'Comma-separated list of change IDs to review',
            takesValue: true,
          },
          {
            name: 'doc',
            description: 'Path to planning document',
            takesValue: true,
            completionType: 'path',
          },
          {
            name: 'run-id',
            description: 'Persist review findings onto an existing checkpoint run',
            takesValue: true,
          },
          {
            name: 'root',
            description: 'Explicit OpenSpec root path',
            takesValue: true,
            completionType: 'path',
          },
          COMMON_FLAGS.json,
        ],
      },
    ],
  },
];
