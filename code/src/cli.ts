#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, open, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { HubClient, HubError, NO_TOKEN, hubFetch, isLoopbackUrl } from './client.js';
import type { ArtifactEvent } from 'baton-protocol';
import type { ArtifactMeta } from './client.js';
import { configPath, hubConfigured, loadConfig, parseInvite, replaceFile, writeConfigFile } from './config.js';
import { fetchLocal, findLocal, listLocal, listLocalArtifacts, localDir, localLine, markSent, resumeLocal, saveLocal } from './local.js';
import { createInterface } from 'node:readline/promises';
import { AMAZONQ_RULES, CODEBUFF_CONTEXT, CODEBUFF_FALLBACK, CODEWHALE_FALLBACK, CODEWHALE_RULES, CONTINUE_RULES, CRUSH_FALLBACK, CRUSH_LOCAL, DEEPCODE_CONTEXT, DEEPCODE_FALLBACK, FREEHAND_CONTEXT, FREEHAND_FALLBACK, OMP_CONTEXT, OMP_FALLBACK, FORGE_CONTEXT, FORGE_FALLBACK, KIMI_CONTEXT, KIMI_FALLBACK, OPENHANDS_FALLBACK, OPENHANDS_SKILL, VIBE_CONTEXT, VIBE_FALLBACK, PI_APPEND, PI_FALLBACK, JCODE_CONTEXT, JCODE_FALLBACK, JANUS_APPEND, JANUS_FALLBACK, REASONIX_CONTEXT, REASONIX_FALLBACK, QODER_RULES, QODER_FALLBACK, QODERCN_RULES, QODERCN_FALLBACK, DROID_CONTEXT, DROID_FALLBACK, DEVIN_RULES, DEVIN_FALLBACK, QWEN_FALLBACK, QWEN_LOCAL, AIDER_HANDOFF, BRIEF_FORMATS, CLINE_RULES, CLINE_RULES_FALLBACK, COPILOT_INSTRUCTIONS, CURSOR_RULE, GEMINI_CONTEXT, GOOSE_FALLBACK, GOOSE_HINTS, OPENCODE_CONTEXT, ROO_FALLBACK, ROO_RULES, ZED_FALLBACK, ZED_RULES, buildBrief, formatBrief, formatFor, knownAgent, parseBrief, renderBriefSection, sessionSpan } from './brief.js';
import type { BriefFormat } from './brief.js';
import { buildDiff, renderDiff } from './diff.js';
import { renderSearch, searchAgent, searchSessions } from './search.js';
import type { SearchSession } from './search.js';
import { buildTimeline, readFolderSessions, renderTimeline } from './timeline.js';
import { buildStats, renderStats } from './stats.js';
import { DIGEST_DEFAULT_DAYS, renderDigest, renderDigestHtml, runDigest } from './digest.js';
import { STATUS_LIMITS, buildStatus, hasBatonConfig, hubStatus, localStatus, renderStatus } from './status.js';
import type { StatusInbox } from './status.js';
import { buildReport, renderReportHtml, renderReportMarkdown } from './report.js';
import { briefNextStep, captureCodeState, fallbackCommitter, handoffNote, parseHandoff, receivingAgent, renderHandoff, resumeAckNote, resumeHandoff, resumeSummary, writeAiderHandoff, writeClineRules, writeCopilotInstructions, writeCursorRule, writeGeminiContext, writeGooseHints, writeCrushContext, writeForgeContext, writeOmpContext, writeKimiContext, writeAmazonQRules, writeCodebuffContext, writeCodewhaleContext, writeFreehandContext, writeVibeContext, writeDeepCodeContext, writeOpenHandsContext, writePiContext, writeJcodeContext, writeJanusContext, writeReasonixContext, writeQoderContext, writeQoderCNContext, writeDroidContext, writeDevinContext, writeOpenCodeInstructions, writeQwenContext, writeRooRules, writeZedRules, writeContinueRules } from './handoff.js';
import type { CodeState } from './handoff.js';
import { AGENT_LABEL, findSessions, pickSession, readSession } from './session.js';
import type { SessionRecord } from './session.js';
import { briefLine, defaultHandoffTarget, sessionForHandoff } from './handoff-session.js';
import { bundleSummary, bundleToRecord, importBundle, listBundles, makeBundle, pickBundle, readBundleFile, serializeBundle } from './bundle.js';
import type { HandoffBundle } from './bundle.js';
import { renderVerify, verifyBundleFile } from './verify.js';
import { compareBundles, readCompareFile, renderCompareBundles } from './compare-bundles.js';
import { HANDOFF_DOC_KIND, HANDOFF_DOC_MARKER, HANDOFF_EXPORT_FORMAT, importHandoffExport, parseHandoffExport, readHandoffExportFile, renderExportHandoff, runExportHandoff, serializeHandoffExport } from './export-handoff.js';
import { renderHandoffHtml, renderHandoffMarkdown } from './export-readable.js';
import { inspectBundles, renderBundles } from './bundles.js';
import { importSpaceArchive, readSpaceArchiveFile, renderArchiveExport, renderArchiveImport, runSpaceArchive, serializeSpaceArchive } from './archive.js';
import { collectBundleTags, readBundleTags, renderBundleTag, renderBundleTags, renderBundleTagsOne, renderBundleUntag, tagBundle, untagBundle } from './bundle-tags.js';
import { GC_DEFAULT_DAYS, renderGc, runGc } from './gc.js';
import { renderPin, runPin } from './pins.js';
import { renderLint, runLint } from './lint.js';
import { renderBoard, runBoard } from './board.js';
import { renderActivity, runActivity } from './activity.js';
import { renderTodo, runTodo } from './todo.js';
import { renderTemplateList, requireTemplate, templateSummaries } from './templates.js';
import { renderSpaceStats, runHubSpaceStats, runLocalSpaceStats } from './space-stats.js';
import { renderDoctor, runDoctor } from './doctor.js';
import { joinSnippets, up } from './up.js';
import { onShutdown } from './shutdown.js';
import { artifactLine, humanSize, readUpload, whoLabel } from './server.js';
import { SseParser } from './sse.js';
import { dshEntryLines } from './dsh-yaml.js';
import { CLIENT_NAMES, CLINE_EDITORS, clineShownFile, configFile, continueShownFile, continueYaml, entryFor, findOnPath, gooseShownFile, isClient, nodeCommand, runConnect, zedShownFile } from './connect.js';
import { gooseEntryLines } from './goose-yaml.js';
import type { ClaudeCli, ClineEditor } from './connect.js';
import { spawnSync } from 'node:child_process';
import { parsePin } from './tls.js';
import { cliArgError, CLI_OPTIONS, commandFlagError, repeatedOptionError, withSessionDefault } from './args.js';
import { VERSION } from './version.js';

const HELP = [
  `baton ${VERSION}: pass artifacts between users, agents and machines`,
  '',
  'Usage: baton <command> [options]',
  '',
  'Setup',
  '  version                print the version of Baton (also: baton --version)',
  '  up [name]              start a hub and MCP gateway on this machine, reachable over the LAN, and print',
  '                         links others can use at once [--for NAME[,NAME...]] [--port 8787]',
  '                         [--mcp-port 8788] [--host 0.0.0.0] [--public-host ADDR] [--data DIR]',
  '                         [--tls]: HTTPS with the hub\'s own certificate; the printed line pins it',
  '                         [--local]: this machine only (loopback), for handing work between your own agents',
  '  init [name]            create a space on the hub and save it as your default',
  '  join <invite-url>      join a space someone invited you to [--pin sha256:...] for a `baton up --tls` hub',
  '  whoami                 show the space, your identity and its members',
  '  doctor                 check this Baton setup (read-only): the config file, the hub address (short',
  '                         timeout, http or pinned TLS), the certificate pin, the repository\'s .git/baton',
  '                         handoffs and who you are  [--repo DIR] [--json]',
  '  status                 one screen: who you are (user, agent, machine, space), the hub and whether it',
  '                         answers (2 s timeout; "no hub" when none is set up), handoffs waiting for you',
  '                         (count and the newest few, on the hub or in this repository), handoffs kept in',
  '                         the repository (.git/baton), bundles exported in this folder and the newest',
  '                         session of this folder (agent and time); read-only [--repo DIR] [--json]',
  '  gc                     clean up old sessions and handoffs in this repository\'s local store',
  '                         (.git/baton): handoffs and imported sessions older than N days (default 30),',
  '                         except pinned ones (baton pin). Dry-run by default: count by kind, total bytes',
  '                         and the oldest 5 with age, then the pinned records kept apart; --apply deletes',
  '                         unpinned records from this repository only (never the hub, the pins file or',
  '                         another machine); --space names the space (only the local store, "local", is',
  '                         cleaned)',
  '                         [--days N] [--space S] [--repo DIR] [--json] [--apply]',
  '                         [--json: { days, candidates: [{ kind, id, ageDays, bytes }], totals, pinned?, removed? }]',
  '  pin <bundle...>        pin handoffs and imported sessions in this repository\'s local store (.git/baton)',
  '                         so baton gc keeps them whatever their age. A bundle is a handoff id, name or',
  '                         name@N; an imported session\'s latest, agent name, id or id prefix (4+ chars);',
  '                         or a *.baton.json file already imported here. Pins live in .git/baton/pins.json',
  '                         (never committed; shared by the repository\'s worktrees); an unknown ref is an',
  '                         error and nothing is written [--space S] [--repo DIR] [--json]',
  '                         [--json: { action: "pin", items: [{ kind, id, name?, agent?, changed }], total }]',
  '  unpin <bundle...>      take pins out again so baton gc may remove those records; same refs as pin, and',
  '                         an id still clears a pin whose record is gone; already unpinned says so',
  '                         [--space S] [--repo DIR] [--json]',
  '                         [--json: { action: "unpin", items: [{ kind, id, name?, agent?, changed }], total }]',
  '  lint [file...]         is this handoff good enough for another agent to pick up? Checks the content',
  '                         of handoff files (a .md or its .json record) or, with no file, every local',
  '                         handoff in this repository\'s store (.git/baton/handoffs): a summary or goal,',
  '                         next steps, files touched or a code state, a test state or note about tests,',
  '                         prompts or context, and the record\'s required fields. Read-only; exit 0 when',
  '                         every handoff is ok (warnings and info do not fail it), 1 when any has an',
  '                         error; --space names the space (only the local store, "local", is read)',
  '                         [--space S] [--repo DIR] [--json]',
  '                         [--json: { ok, handoffs: [{ id, file, ok, findings: [{ severity, code, message, hint }] }] }]',
  '  todo                   every open next step across the handoffs still waiting in this repository\'s',
  '                         store (.git/baton/handoffs): the plan steps not completed from the session',
  '                         brief and the "Next steps:" lines of the note, grouped by handoff (id, name,',
  '                         age, state), each step with [ ] or [x] and its source (plan, note); --all',
  '                         also lists completed steps; read-only, masked as in the brief',
  '                         [--space S] [--repo DIR] [--json] [--all]',
  '                         [--json: { handoffs: [{ id, name, state, ageDays, steps: [{ text, done }] }], total, open }]',
  '  templates              list the built-in handoff-note templates (name, title, what each is for)',
  '                         [--json: { templates: [{ name, kind, title, when, sections }], total }]',
  '  template <name>        print one handoff-note template to fill in (bug-fix, review, release): a',
  '                         starter note whose [bracketed] prompts say what a good note contains, with',
  '                         Summary, Tests, Next steps and Open questions so the filled note passes',
  '                         `baton lint` and its steps show in `baton todo`; --out FILE writes it as a',
  '                         note file (creating folders; -f replaces an existing file), then:',
  '                         baton handoff FILE. Read-only without --out; no hub or repository needed',
  '                         [--out FILE] [-f, --force] [--json: { name, kind, title, when, sections, body }]',
  '  mcp-config             print the MCP client config snippet for this machine',
  '                         [--client claude-code|claude-desktop|codex|open-interpreter|cursor|vscode|gemini|opencode|copilot|cline|roo|kilo|zed|continue|goose|qwen|crush|kimi|codebuff|codewhale|freehand|forge|openhands|vibe|amazon-q|deepcode|mimocode|omp|pi|jcode|janus|reasonix|qoder|qodercn|droid|devin|dsh]',
  '                         [--agent NAME]',
  '                         [--remote https://host/mcp]',
  '                         --write: add it to that client\'s own config file (shows the change and asks;',
  '                         [-y, --yes] without asking; a backup is kept; only the baton entry changes);',
  '                         --remove: take it out again. [--global] claude-code\'s user scope (~/.claude.json),',
  '                         cursor\'s ~/.cursor/mcp.json, opencode\'s ~/.config/opencode/opencode.json (like',
  '                         cursor, opencode writes the project\'s opencode.json without --global), roo\'s',
  '                         mcp_settings.json in an editor\'s Roo storage (without --global: the project\'s',
  '                         .roo/mcp.json), kilo\'s ~/.config/kilo/kilo.json (without --global: the project\'s',
  '                         kilo.json, or the .kilo/kilo.jsonc, kilo.jsonc... it has), zed\'s settings.json (~/.config/zed,',
  '                         $XDG_CONFIG_HOME/zed, %APPDATA%\\Zed; without --global: the project\'s .zed/settings.json),',
  '                         continue\'s ~/.continue/mcpServers/baton.yaml ($CONTINUE_GLOBAL_DIR; without --global: the',
  '                         project\'s .continue/mcpServers/baton.yaml, Baton\'s own block file: --remove deletes it)',
  '                         [--vscode-file root] vscode: the project\'s .mcp.json instead of .vscode/mcp.json',
  '                         (VS Code\'s docs deprecate that one, removal February 2027); off by default',
  '                         [--editor shared|code|insiders|vscodium|cursor|windsurf] cline: which settings file',
  '                         (shared: the one Cline 4.x reads, ~/.cline/data/settings/; the others: Cline 3.x\'s file',
  '                         in that editor\'s storage); default: the shared file if it exists, else the first older',
  '                         one that exists, else the shared one. Cline does not draw the gallery: tools answer in text',
  '                         roo with --global: --editor code|insiders|vscodium|cursor|windsurf picks the editor of',
  '                         Roo\'s storage, else the first that has a file. Neither Roo Code, Kilo Code nor Zed',
  '                         draws the gallery: tools answer in text. Zed starts a project\'s server only in a trusted worktree',
  '                         goose adds the baton extension to Goose\'s config.yaml (~/.config/goose, $XDG_CONFIG_HOME/goose,',
  '                         %APPDATA%\\Block\\goose\\config, $GOOSE_PATH_ROOT/config; one file, no --global), which must',
  '                         exist: run goose configure once first. Continue\'s chat and Goose Desktop render MCP Apps views',
  '                         (read in their source, not run with Baton): the gallery should draw there; the Goose CLI answers in text',
  '                         open-interpreter writes Open Interpreter\'s ~/.openinterpreter/config.toml ($INTERPRETER_HOME/config.toml; one',
  '                         file, no --global; Open Interpreter ignores CODEX_HOME), the same [mcp_servers.baton] TOML table as Codex',
  '                         qwen writes Qwen Code\'s ~/.qwen/settings.json ($QWEN_HOME/settings.json; one file, no --global);',
  '                         it connects servers only in a folder you trust. The qwen terminal answers in text',
  '                         crush writes Crush\'s global crush.json (~/.config/crush/, $CRUSH_GLOBAL_CONFIG; one file, no --global),',
  '                         key "mcp"; a crushrc of yours still wins. Crush is a terminal: answers in text, the gallery is a link',
  '                         kimi writes Kimi CLI\'s ~/.kimi/mcp.json ($KIMI_SHARE_DIR/mcp.json; one file, no --global), key',
  '                         "mcpServers", plain JSON. Kimi CLI draws no MCP Apps views: answers in text, the gallery is a link',
  '                         vibe writes Mistral Vibe\'s ~/.vibe/config.toml ($VIBE_HOME/config.toml; one file, no --global), a',
  '                         [[mcp_servers]] entry named baton (transport "stdio"); comments and other entries kept. Vibe\'s CLI',
  '                         draws no MCP Apps views: answers in text, the gallery is a link',
  '                         codebuff writes Codebuff\'s ~/.agents/mcp.json (the user .agents folder; one file, no --global), key',
  '                         "mcpServers", plain JSON, $VAR expanded in env values only. Codebuff draws no MCP Apps views: answers in text',
  '                         codewhale writes Codewhale\'s ~/.codewhale/mcp.json ($CODEWHALE_HOME/mcp.json, $CODEWHALE_MCP_CONFIG; one',
  '                         file, no --global), key "servers" ("mcpServers" in a file that uses it), plain JSON. Codewhale Desktop',
  '                         and codewhale web render MCP Apps views; the terminal answers in text',
  '                         freehand writes Freehand\'s ~/.freehand/config.json ($FREEHAND_HOME/config.json; one file, no --global),',
  '                         key "mcp_servers", { command, args, env?, url?, headers? } as `freehand mcp add` writes entries, plain',
  '                         JSON with every other setting in the file kept. Freehand draws no MCP Apps views: answers in text, the gallery is a link',
  '                         forge writes Forge\'s ~/.forge/.mcp.json ($FORGE_CONFIG/.mcp.json, or the legacy ~/forge one; one file, no',
  '                         --global), key "mcpServers", plain JSON. Forge draws no MCP Apps views: answers in text, the gallery is a link',
  '                         openhands writes the OpenHands CLI\'s ~/.openhands/mcp.json ($OPENHANDS_PERSISTENCE_DIR/mcp.json;',
  '                         one file, no --global), key "mcpServers" { command, args }, plain JSON. OpenHands draws no MCP Apps',
  '                         views: answers in text, the gallery is a link',
  '                         amazon-q writes Amazon Q Developer CLI\'s ~/.aws/amazonq/mcp.json (one file, no --global), key',
  '                         "mcpServers", plain JSON; q mcp add writes the same. Amazon Q draws no MCP Apps views: answers in text',
  '                         deepcode writes Deep Code CLI\'s ~/.deepcode/settings.json (one file, no --global), key',
  '                         "mcpServers", plain JSON. Deep Code CLI draws no MCP Apps views: answers in text, the gallery is a link',
  '                         mimocode writes MiMo Code\'s mimocode.json (a project file: mimocode.jsonc, or .mimocode/mimocode.jsonc,',
  '                         when present; --global writes ~/.config/mimocode/mimocode.jsonc, or $MIMOCODE_HOME/config/mimocode.jsonc),',
  '                         key "mcp", entries { type: "local", command: [..], enabled: true } as OpenCode\'s. MiMo Code draws no MCP',
  '                         Apps views: answers in text, the gallery is a link',
  '                         omp writes oh-my-pi\'s ~/.omp/agent/mcp.json ($PI_CODING_AGENT_DIR/mcp.json, a profile\'s agent folder,',
  '                         $PI_CONFIG_DIR; one file, no --global), key "mcpServers", { type: "stdio", command, args }. oh-my-pi',
  '                         draws no MCP Apps views: answers in text, the gallery is a link',
  '                         pi writes .pi/mcp.json in this folder (read only in a project you trust; --global: ~/.pi/agent/mcp.json,',
  '                         $PI_CODING_AGENT_DIR/mcp.json), key "mcpServers", plain JSON. pi draws no MCP Apps views: the gallery is a link',
  '                         jcode writes .jcode/mcp.json in this folder (--global: ~/.jcode/mcp.json, $JCODE_HOME/mcp.json), key "mcpServers"',
  '                         (a file using jcode\'s own "servers" key is edited under "servers"),',
  '                         plain JSON. jcode draws no MCP Apps views: the gallery is a link',
  '                         janus writes .janus/mcp.json in this folder (read only in a project you trust; --global:',
  '                         ~/.janus/agent/mcp.json, $JANUS_HOME/agent/mcp.json, $JANUS_CODING_AGENT_DIR/mcp.json), key',
  '                         "mcpServers", plain JSON. Janus draws no MCP Apps views: the gallery is a link',
  '                         reasonix writes .mcp.json at the top of this repository (Claude Code\'s file too; Reasonix starts it',
  '                         once you approve it with `reasonix mcp enable baton`; --global: ~/.reasonix/config.toml,',
  '                         $REASONIX_HOME/config.toml, a [[plugins]] entry), other plugins and comments kept. Reasonix draws no',
  '                         MCP Apps views: the gallery is a link',
  '                         qoder writes .qoder/settings.local.json in this folder (the default scope of `qoder mcp add`, read',
  '                         in a trusted folder; --global: ~/.qoder/settings.json, $QODER_CONFIG_DIR/settings.json), key',
  '                         "mcpServers", plain JSON, other settings and entry keys kept. Qoder CLI draws no MCP Apps views: the',
  '                         gallery is a link',
  '                         qodercn writes Qoder CLI CN\'s .qoder/settings.local.json in this folder (the same project file as qoder,',
  '                         read in a trusted folder), key "mcpServers", plain JSON, other settings and entry keys kept;',
  '                         qodercn --global: ~/.qoder-cn/settings.json, $QODERCN_CONFIG_DIR/settings.json. Qoder CLI CN draws',
  '                         no MCP Apps views: the gallery is a link',
  '                         droid writes .factory/mcp.json in this folder (read when droid runs here; a .factory/mcp.json in',
  '                         a folder above it is read too), key "mcpServers", { command, args }, JSONC (comments and trailing',
  '                         commas kept, other settings and entry keys kept); droid --global: ~/.factory/mcp.json',
  '                         ($FACTORY_HOME_OVERRIDE/mcp.json). Factory Droid CLI draws no MCP Apps views: the gallery is a link',
  '                         devin writes .devin/mcp_config.local.json in this folder (gitignored; the default scope of `devin mcp add`;',
  '                         a project .devin/mcp_config.json of the same name is loaded instead), key "mcpServers", { command, args },',
  '                         JSONC (comments and trailing commas kept, other settings and entry keys kept); devin --global:',
  '                         ~/.config/devin/mcp_config.json (%APPDATA%\\devin\\mcp_config.json on Windows). Devin CLI draws no',
  '                         MCP Apps views: the gallery is a link',
  '                         dsh writes DeepSeek Harness\'s home patch layer, $DSH_HOME/cordis.patch.yml (~/.dsh/cordis.patch.yml; one',
  '                         file for every profile, no --global), an inserted @deepseek-ai/dsh-mcp-client row (serverName baton,',
  '                         transport stdio); comments and other rows kept. Core dsh draws no MCP Apps views: the gallery is a link',
  '',
  'Handoffs that carry code',
  '  With no hub set up (or with --local), a handoff stays in the repository, in .git/baton/: never',
  '  committed, seen from every worktree of it, no daemon. With a hub, it goes to the space.',
  '  handoff [note-file]    hand off with this checkout\'s code state: unpushed commits and uncommitted',
  '                         changes as patches  [--to WHO] [-m NOTE] [--name N] [--repo DIR] [--local]',
  '                         --from-session [latest|ID|claude-code|codex|open-interpreter|cursor|gemini|opencode|copilot|cline|aider|roo|kilo|zed|vscode|goose|continue|qwen|crush|kimi|codebuff|codewhale|freehand|forge|openhands|vibe|amazon-q|deepcode|mimocode|omp|pi|jcode|janus|reasonix|qoder|qodercn|droid|devin|FILE]: add',
  '                         a brief of your Claude Code, Codex, Open Interpreter, Cursor, Gemini CLI, OpenCode, Copilot CLI, Cline, Aider, Roo Code, Kilo Code, Zed, Copilot Chat in VS Code, Goose, Continue, Qwen Code, Crush, Kimi CLI, Codebuff, Codewhale, Freehand, Forge, OpenHands, Mistral Vibe, Amazon Q Developer CLI, Deep Code CLI, MiMo Code, oh-my-pi, pi, jcode, Janus, Reasonix, Qoder CLI, Qoder CLI CN, Factory Droid CLI or Devin CLI session',
  '                         (plan, files, commands, open questions; latest = the newest, an agent name = that agent\'s',
  '                         newest); then --to names the receiving agent (codex|open-interpreter|claude-code|cursor|gemini|opencode|copilot|cline|aider|roo|kilo|zed|vscode|goose|continue|qwen|crush|kimi|codebuff|codewhale|freehand|forge|openhands|vibe|amazon-q|deepcode|mimocode|omp|pi|jcode|janus|reasonix|qoder|qodercn|droid|devin)',
  '                         [--to-user bob]',
  '                         [--prompts] also send your first and latest prompt (left out by default)',
  '                         [-y, --yes] publish without asking',
  '  resume [name|id]       rebuild that code state here on a new branch and acknowledge the handoff',
  '                         [--repo DIR] [--branch NAME] [--format codex|open-interpreter|claude-code|cursor|gemini|opencode|copilot|cline|aider|roo|kilo|zed|vscode|goose|continue|qwen|crush|kimi|codebuff|codewhale|freehand|forge|openhands|vibe|amazon-q|deepcode|mimocode|omp|pi|jcode|janus|reasonix|qoder|qodercn|droid|devin]',
  '                         for the brief;',
  '                         as Cursor (--agent cursor, or a handoff --to cursor) the brief is also written',
  '                         to .cursor/rules/baton-handoff.mdc, a rule Cursor applies to every chat; as Gemini CLI',
  '                         to GEMINI.md (or, beside your own GEMINI.md, BATON-HANDOFF.md named in .gemini/settings.json);',
  '                         as OpenCode to AGENTS.md (or, beside your own AGENTS.md or CLAUDE.md, BATON-HANDOFF.md',
  '                         named in opencode.json "instructions"); as Copilot CLI or Copilot Chat in VS Code to',
  '                         .github/instructions/baton-handoff.instructions.md, read beside your own; as Cline to',
  '                         .clinerules/baton-handoff.md (beside your own rules; .cursor/rules/baton-handoff-cline.mdc when',
  '                         your .clinerules is a file); as Aider to .baton/handoff.md, with a .aider.conf.yml that reads it when',
  '                         you have none (else the /read command to type); as Roo Code to .roo/rules/baton-handoff.md',
  '                         (AGENTS.local.md when your .roorules or .clinerules file would otherwise be hidden); as Kilo Code like',
  '                         OpenCode (AGENTS.md, or BATON-HANDOFF.md named in kilo.json "instructions"); as Zed to .rules (when your repo has',
  '                         none of Zed\'s nine instructions files; else .baton/handoff.md and the steps to add it); as Continue to',
  '                         .continue/rules/baton-handoff.md (beside your own rules, an always-applied rule); as Qwen Code to',
  '                         .qwen/QWEN.local.md (its personal context file, beside your QWEN.md and AGENTS.md; .baton/handoff.md',
  '                         when you have your own QWEN.local.md); as Crush to CRUSH.local.md (its personal context file, read',
  '                         beside your AGENTS.md and CRUSH.md when Crush starts at the top of the repo; .baton/handoff.md when you have your own);',
  '                         as Kimi CLI to .kimi/AGENTS.md (read beside your AGENTS.md when a new session starts; .baton/handoff.md',
  '                         when you have your own .kimi/AGENTS.md); as Codebuff to AGENTS.md (its project instructions, read',
  '                         when a new chat starts; .baton/handoff.md when you have your own AGENTS.md or CLAUDE.md); as Codewhale to',
  '                         .codewhale/rules/baton-handoff.md (a project rule read beside your AGENTS.md and rules; .baton/handoff.md',
  '                         when you have your own); as Freehand to AGENTS.md when your repository has none of its own (read into',
  '                         the first message of a new session, in a folder you trust; .baton/handoff.md when you have one); as Forge',
  '                         to AGENTS.md (read with the git root\'s and the starting folder\'s when a session starts; .baton/handoff.md',
  '                         when your repository has its own AGENTS.md); as OpenHands to .openhands/skills/baton-handoff.md (a project',
  '                         skill read with your AGENTS.md when a conversation starts; .baton/handoff.md when you have your own);',
  '                         as Mistral Vibe to AGENTS.md (read into the system prompt when a new session starts, in a folder you trust;',
  '                         .baton/handoff.md when you have your own AGENTS.md); as Amazon Q Developer CLI to .amazonq/rules/baton-handoff.md',
  '                         (a rule read with the rules in .amazonq/rules when a session starts at the top of the repo); as Open Interpreter',
  '                         (--agent open-interpreter) the AGENTS.md block is printed (Open Interpreter reads AGENTS.md, and AGENTS.override.md',
  '                         before it, when a session starts);',
  '                         as Deep Code CLI to .deepcode/AGENTS.md (its project instructions, read instead of your AGENTS.md',
  '                         when a new session starts; .baton/handoff.md when you have your own .deepcode/AGENTS.md);',
  '                         as MiMo Code to AGENTS.md (read with your CLAUDE.md when a new',
  '                         session starts; .baton/handoff.md named in mimocode.json "instructions" when you have your own AGENTS.md);',
  '                         as oh-my-pi to',
  '                         .omp/AGENTS.md (read as project context when a session starts; .baton/handoff.md when you have your',
  '                         own .omp/AGENTS.md);',
  '                         as pi to .pi/APPEND_SYSTEM.md (appended to the system prompt',
  '                         when pi starts at the top of the repo, in a trusted project; .baton/handoff.md when you have your own);',
  '                         as jcode to .jcode/prompt-overlay.md (read into its system prompt',
  '                         when a jcode session starts at the top of the repo; .baton/handoff.md when you have your own);',
  '                         as janus to .janus/APPEND_SYSTEM.md (appended to the system prompt',
  '                         when janus starts at the top of the repo, in a trusted project; .baton/handoff.md when you have your own);',
  '                         as reasonix to REASONIX.md (loaded with AGENTS.md and CLAUDE.md',
  '                         when a Reasonix session starts at the top of the repo; .baton/handoff.md when you have your own);',
  '                         as Qoder CLI to .qoder/rules/baton-handoff.md (a project rule read with AGENTS.md when a Qoder CLI',
  '                         session starts in a trusted workspace; .baton/handoff.md when you have your own);',
  '                         as Qoder CLI CN to the same .qoder/rules/baton-handoff.md (its project rules folder too; its home is',
  '                         ~/.qoder-cn; .baton/handoff.md when you have your own);',
  '                         as Factory Droid CLI to .factory/AGENTS.md (a Factory project instruction file read with AGENTS.md',
  '                         when a session starts at the top of the repo, in a trusted folder; .baton/handoff.md when you have your own);',
  '                         as Devin CLI to .devin/rules/baton-handoff.md (a project rule with trigger: always_on, read with AGENTS.md',
  '                         when a session starts at the top of the repo; .baton/handoff.md when you have your own);',

  '                         as Goose to .goosehints (AGENTS.md, then .baton/handoff.md, when your own .goosehints / AGENTS.md is there); all kept out of git;',
  '                         in the very folder it came from: checks the files, rebuilds nothing.',
  '                         No name: the newest handoff waiting in this repository. [--local]',
  '                         [--list] the handoffs kept in this repository, waiting and picked up',
  '  diff <A> <B>           compare two agent sessions: the prompts only in one and the shared ones,',
  '                         files added, removed or changed from created to edited / deleted, commands',
  '                         only in one, how the plan differs; A and B are an id, an id prefix, a',
  '                         transcript path, an agent name or latest, across agents like --from-session',
  '                         [--repo DIR] [--json]',
  '  search <query>         search this folder\'s agent sessions (across every agent Baton reads) for',
  '                         prompts, file paths and shell commands: case-insensitive, most matches',
  '                         then newest first, masked as in the brief; never reasoning, tool output',
  '                         or file contents [--agent A] [--repo DIR] [--limit N] [--json]',
  '  timeline               this folder\'s agent sessions, oldest first (across every agent Baton reads):',
  '                         time, agent, session id, title, prompt count, files changed, commands;',
  '                         sessions with a handoff kept in the repository (.git/baton) or a bundle',
  '                         kept there (.git/baton/sessions) are marked, the handoff with its id;',
  '                         masked as in the brief, never prompt text, command lines or outputs',
  '                         [--agent A] [--repo DIR] [--days N] [--json]',
  '  stats                  per-agent totals for this folder\'s sessions (across every agent Baton',
  '                         reads): sessions, prompts, files changed inside the repository (outside',
  '                         files counted apart), commands run, first and last activity and average',
  '                         session length, with a totals row and the busiest agent; counts and',
  '                         times only, never prompt text, titles, command lines or file paths',
  '                         [--agent A] [--repo DIR] [--days N] [--json]',
  '  digest                 a digest of what happened in this folder over the last N days (default 7):',
  '                         handoffs published here with their states (waiting, picked up, sent), the',
  '                         agents active (handoffs each published or picked up, sessions started, its',
  '                         most recent handoff), the picked up count and the handoffs still waiting;',
  '                         read-only, masked as in the brief; --md FILE writes the same text as a',
  '                         Markdown file; --html FILE writes one self-contained print-friendly HTML',
  '                         page (inline CSS, no scripts, no external requests, escaped text)',
  '                         [--days N] [--space S] [--repo DIR] [--json] [--md FILE] [--html FILE]',
  '                         [--json: { days, from, to, handoffs, sessions, agents, pickedUp, open }]',
  '  board                  the handoffs in this repository\'s local store (.git/baton/handoffs) as a',
  '                         board by state: waiting, picked up, sent, newest first in each column; each',
  '                         card: short id, name, from -> to, age in days; columns side by side when',
  '                         they fit the terminal width, else stacked as sections; read-only, masked as',
  '                         in the brief; empty store prints "No handoffs." [--space S] [--repo DIR] [--json]',
  '                         [--json: { columns: [{ state, count, items: [{ id, name, from, to, ageDays,',
  '                         createdAt }] }], total }]',
  '  send [name|id]         send a handoff kept in this repository to the hub, once one is set up (a teammate',
  '                         joined): same sender, addressee and brief; recorded here as sent. No name: the',
  '                         newest waiting one. [--to WHO] to address someone else [--repo DIR] [--version N]',
  '  export-handoff [name]  one local handoff from this repository\'s store (the named one, or the newest',
  '                         with no name; name@N or --version N picks another version) as one portable',
  '                         file you can send over chat: the record, the handoff markdown content and a',
  '                         sha256 checksum (format "baton-handoff-export", version 1). Secrets and home',
  '                         folders are masked as in the brief and the report (*** and ~). No --out: the',
  '                         file JSON prints to stdout; --out FILE writes it and prints a summary with how',
  '                         to import it; --json prints the file JSON to stdout either way. --md FILE or',
  '                         --html FILE writes it as a readable document instead (Markdown, or one',
  '                         self-contained print-friendly HTML page: no scripts, no external requests,',
  '                         escaped text) carrying the same export JSON at its end, so `baton import`',
  '                         reads the .md or .html back the same way as the JSON.',
  '                         [--out FILE] [--md FILE] [--html FILE] [--version N] [--repo DIR] [--json]',
  '                         [--json: { format, version, created_at, masked, truncated, record, content, checksum }]',
  '',
  'Portable session bundles: move a session brief to a machine with no session store and no hub [--repo DIR]',
  '  export <session-id|latest|AGENT> --out FILE.baton.json',
  '                         write one versioned JSON file with everything a brief is built from (id, agent,',
  '                         folder, times, prompts, plan, file paths, commands, questions), masked, capped,',
  '                         with a sha256 checksum; never reasoning, tool outputs or file contents.',
  '                         <session-id|latest|AGENT> is picked as with --from-session.',
  '  import <FILE.baton.json>',
  '                         check the format version, checksum and fields, then register it as a local',
  '                         session of this repository (.git/baton/sessions, never committed) so',
  '                         `baton handoff --from-session <id>` finds it (then `baton resume` as usual).',
  '                         A handoff export (from `baton export-handoff`) is checked the same way and',
  '                         added to this repository\'s local handoffs (.git/baton/handoffs), so',
  '                         `baton resume <name>` picks it up. A Markdown or HTML handoff document',
  '                         (`baton export-handoff --md` / `--html`) works too: its embedded export JSON is',
  '                         read the same way.',
  '  verify <FILE.baton.json>',
  '                         check a bundle without importing or writing anything: format, version,',
  '                         checksum (recomputed as `baton export` writes it) and a masked summary of',
  '                         what it holds (session id, agent, title, time, files changed, commands,',
  '                         next steps, exported at). Exit code 1 on a missing or bad file, wrong',
  '                         format or checksum mismatch; [--json]: { ok, errors, summary }',
  '  compare-bundles <A.baton.json> <B.baton.json> [--json]',
  '                         compare two exported bundles: read and validate both the way `baton verify`',
  '                         does, then list what differs in their session records — session id, agent,',
  '                         folder, times, tool calls, plan tool, prompts (count, added, removed,',
  '                         order), files touched (added, removed, changed), plan steps (added,',
  '                         removed, status), commands (added, removed, outcome), open questions and',
  '                         commits — as only in A, only in B or changed fields; "identical content"',
  '                         when the records match (export metadata is not compared). Masked as in',
  '                         verify; [--json]: { a, b, same, differences: [{ field, a, b }] }',
  '  bundles [--repo DIR] [--json] [--tag TAG]...',
  '                         list the handoff bundles in this folder (*.baton.json at the top and one',
  '                         level down, skipping node_modules and .git), newest first, with their',
  '                         verify state: file, short session id, agent, exported at, title, tags (a',
  '                         Tags column appears when any listed bundle has tags), ok or broken with',
  '                         the checksum error; --tag (or -t) keeps only bundles that have every',
  '                         named tag; never imports or writes.',
  '                         [--json: array of { file, ok, error?, session, agent, exportedAt, title } (tags when a bundle has tags)]',
  '  tag <bundle> <tag>... [--repo DIR] [--json]',
  '                         put one or more tags on a handoff bundle (*.baton.json): local labels kept',
  '                         in the bundle\'s own JSON (a top-level tags array next to truncated,',
  '                         outside the checksum, so the bundle still verifies and imports). A tag is',
  '                         lowercase, 1-40 chars of a-z, 0-9 and ._:- (the hub\'s tag rule; e.g.',
  '                         "plan", "pr:142"), at most 20 per bundle; tags already there are kept and',
  '                         nothing is rewritten when the bundle has them all. <bundle> is the file',
  '                         path, relative to --repo (default: this folder). The bundle must verify.',
  '                         [--json: { file, tags, added }]',
  '  untag <bundle> <tag>... [--repo DIR] [--json]',
  '                         take one or more tags off a handoff bundle; a tag the bundle does not',
  '                         have is an error and nothing is changed; the last tag removed drops the',
  '                         tags field. [--json: { file, tags, removed }]',
  '  tags [<bundle>] [--repo DIR] [--json]',
  '                         without a bundle: every tag across the bundles in this folder (the same',
  '                         *.baton.json scan as `baton bundles`), count first, with the bundles that',
  '                         carry each (up to 8 shown); with a bundle: that bundle\'s own tags (read',
  '                         even when its record no longer verifies); read-only.',
  '                         [--json: { tags: [{ tag, count, bundles }], total, bundles, tagged }] or { file, tags }',
  '  brief --from-bundle <FILE.baton.json> --agent <target>',
  '                         build the brief from a bundle and print it the way <target> reads it',
  '                         (AGENTS.md block for codex, CLAUDE.md for claude-code, ...); [--prompts]',
  '                         also includes the goal and latest prompt; [--write] also writes it where',
  '                         <target> reads project instructions; [--json]',
  '  report <session-id|latest|AGENT|bundle.baton.json>',
  '                         write the session brief as a readable handoff report: goal, what was done,',
  '                         files changed, commands, next steps. Markdown to stdout by default;',
  '                         --html FILE writes one self-contained HTML file (inline CSS, no scripts,',
  '                         no external requests, escaped text, print-friendly) to open or print;',
  '                         --md FILE writes the Markdown to a file. Reads a session as handoff does,',
  '                         or a bundle written by `baton export`; masked as in the brief. The goal',
  '                         and latest prompt are included unless --no-prompt. [--repo DIR] [--json]',
  '',
  'Space archive: back up a hub space to one file and restore it into another space',
  '  archive export [--out FILE] [--json]',
  '                         read the configured space and write every live artifact version\'s metadata',
  '                         and content bytes into one versioned JSON file (format "baton-space-archive",',
  '                         version 1): each version with its name, version, kind, MIME, size, sha256,',
  '                         tags, message, addressee, parent, author, time and acknowledgements, and each',
  '                         distinct content blob once (text as UTF-8, binary as base64), with a sha256',
  '                         checksum over all of it. Content is NOT masked (it is the space\'s data).',
  '                         No --out: the archive JSON prints to stdout; --out FILE writes it and prints',
  '                         a summary; --json prints the archive JSON to stdout either way.',
  '  archive import <FILE> [--json]',
  '                         check the archive (size, format, version, checksum, every blob against its',
  '                         sha256, fields and caps), then publish each version in its original order into',
  '                         the configured space — another space on this hub or any other (switch with',
  '                         baton init, baton join, or --hub/--token): name, bytes, MIME, tags, message,',
  '                         addressee and parent references are restored; a version the space already',
  '                         holds unchanged is left alone, so importing again changes nothing. The hub',
  '                         records the import as you and now; original authors, times and',
  '                         acknowledgements stay in the archive metadata. A read-only token, or an',
  '                         archive over the hub\'s limits, is refused before anything is written.',
  '                         [--json: { space, hub, by, artifacts, totals }]',
  '',
  'Artifacts (with no hub set up, ls, space-stats and pull read the handoffs kept in this repository) [--repo DIR]',
  '  push <file>            publish a file          [--name N] [--to WHO] [-m MSG] [-t TAG]...',
  '  pull <name|id>         print an artifact, or save it with -o FILE [--version N] [-f]',
  '  ls [search]            list artifacts          [--prefix P] [-t TAG] [--to WHO] [--all-versions]',
  '  space-stats            the space\'s stats: bundle (artifact) count, total bytes, publishers, agents,',
  '                         first and last activity, top file types, top publishers and top agents;',
  '                         read-only. Through a hub (the space overview and the artifact listing) or,',
  '                         with no hub or --local, this repository\'s handoffs (as `ls` reads them);',
  '                         breakdowns cover the newest 500 versions and say so when there are more;',
  '                         masked as in the brief. --space names the space ("local" with no hub; on a',
  '                         hub it must match the token\'s space name or id)',
  '                         [--space S] [--local] [--repo DIR] [--json]',
  '                         [--json: { source, space, hub, artifacts, versions, bytes, publishers, users,',
  '                         agents, machines, first_activity, last_activity, top_publishers, top_agents,',
  '                         top_file_types, truncated, listed }]',
  '  history <name>         list the versions of an artifact',
  '  activity               the space\'s stored event log as a chronological timeline, oldest first:',
  '                         who published, acknowledged or deleted an artifact and who joined (the',
  '                         first time an identity appears in the log), with the time of each, the',
  '                         artifact name and version, addressee and note when the log has them;',
  '                         read-only, masked as in the brief; --limit N keeps the newest N events',
  '                         [--limit N] [--json]',
  '                         [--json: { space: { id, name }, events: [{ action, at, actor, name?,',
  '                         version?, to?, note? }], total }]',
  '  inbox                  open handoffs addressed to you [--wait SECONDS] (whole seconds, 0 to 30)',
  '  ack <id> [note]        acknowledge a handoff',
  '  share <id>             create a public read-only link [--revoke]',
  '  rm <id>                delete one artifact version',
  '  watch                  follow the space live: publishes, pickups and deletes [--json]',
  '',
  'Global options',
  '  --hub URL  --token T  --user U  --agent A  --machine M  --pin FINGERPRINT  --json  --version  -h, --help',
  '  (--version alone prints the version; pull, resume, send and export-handoff take --version N)',
  '',
  `Config file: ${configPath()} (override with BATON_CONFIG).`,
  'Environment: BATON_HUB, BATON_TOKEN, BATON_USER, BATON_AGENT, BATON_MACHINE, BATON_PIN.',
].join('\n');

/**
 * The brief for Cursor goes where Cursor reads project rules ({@link CURSOR_RULE}); the line that
 * says so. When it cannot be written (a tracked file of that name), the line says why: the brief is
 * printed all the same.
 */
async function cursorRule(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const { file, excluded } = await writeCursorRule(repoDir, text);
    return { file, line: `Brief written to ${CURSOR_RULE} for Cursor (a rule applied to every chat${excluded ? '; listed in .git/info/exclude, so never committed or handed on' : ''}).` };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Gemini CLI goes where it reads project context (GEMINI.md, or a file of its own
 * named in `.gemini/settings.json` beside the repository's own GEMINI.md); the line that says so.
 */
async function geminiContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeGeminiContext(repoDir, text);
    const name = path.basename(r.file);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    if (r.via === 'GEMINI.md') return { file: r.file, line: `Brief written to ${GEMINI_CONTEXT} for Gemini CLI (its context file, loaded with every prompt${kept}).` };
    const own = `This repository's own ${GEMINI_CONTEXT} is left as it is`;
    if (r.todo) return { file: r.file, line: `Brief written to ${name} for Gemini CLI${kept}. ${own}; to load the brief, ${r.todo}.` };
    return {
      file: r.file,
      line: `Brief written to ${name} for Gemini CLI${kept}. ${own}; ${r.settings ? `${name} is added to context.fileName in .gemini/settings.json` : `context.fileName already names ${name}`}, so Gemini CLI loads it too (in a folder you trust).`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for OpenCode goes where it reads instructions (AGENTS.md, or a file of its own named in
 * opencode.json `instructions` beside the repository's own AGENTS.md or CLAUDE.md); the line that says so.
 */
async function openCodeInstructions(repoDir: string, text: string, product: 'opencode' | 'kilo' | 'mimocode' = 'opencode'): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeOpenCodeInstructions(repoDir, text, product);
    const label = product === 'mimocode' ? 'MiMo Code' : product === 'kilo' ? 'Kilo Code' : 'OpenCode';
    const name = path.basename(r.file);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    if (r.via === 'AGENTS.md') return { file: r.file, line: `Brief written to ${OPENCODE_CONTEXT} for ${label} (its instructions file, ${product === 'mimocode' ? 'read when a session starts' : 'read with every message'}${kept}).` };
    const own = `This repository's own ${r.beside ?? OPENCODE_CONTEXT} is left as it is (a new AGENTS.md would be read in its place)`;
    if (r.todo) return { file: r.file, line: `Brief written to ${name} for ${label}${kept}. ${own}; to load the brief, ${r.todo}.` };
    const dot = product === 'mimocode' ? '.mimocode' : product === 'kilo' ? '.kilo' : '.opencode';
    const base = product === 'mimocode' ? 'mimocode.json' : product === 'kilo' ? 'kilo.json' : 'opencode.json';
    const where = r.config && path.basename(path.dirname(r.config)) === dot ? `${dot}/${base}` : base;
    return {
      file: r.file,
      line: `Brief written to ${name} for ${label}${kept}. ${own}; ${r.config ? `${name} is added to "instructions" in ${where}` : `"instructions" already names ${name}`}, so ${label} reads it too${r.config ? ' (once it starts again: the setting is read with its config)' : ''}.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Copilot CLI goes where it reads custom instructions ({@link COPILOT_INSTRUCTIONS},
 * read beside the repository's own instruction files); the line that says so.
 */
async function copilotInstructions(repoDir: string, text: string, label = 'Copilot CLI'): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeCopilotInstructions(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    const own = r.beside.length ? ` This repository's own ${r.beside.join(', ')} ${r.beside.length > 1 ? 'are' : 'is'} left as ${r.beside.length > 1 ? 'they are' : 'it is'}: ${label} reads them together.` : '';
    return { file: r.file, line: `Brief written to ${COPILOT_INSTRUCTIONS} for ${label} (a custom instructions file for every file, applyTo "**"${kept}).${own}` };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Cline goes where it reads its rules ({@link CLINE_RULES}, beside the repository's own
 * rules); a repository whose `.clinerules` is a file gets {@link CLINE_RULES_FALLBACK}. The line that says so.
 */
async function clineRules(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeClineRules(repoDir, text);
    const rel = r.fallback ? CLINE_RULES_FALLBACK : CLINE_RULES;
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    const why = r.fallback ? ' This repository\'s .clinerules is a file, which cannot also be a folder, so the brief is in Cursor\'s rules folder, which Cline reads too.' : '';
    const own = r.beside.length ? ` This repository's own ${r.beside.join(', ')} ${r.beside.length > 1 ? 'are' : 'is'} left as ${r.beside.length > 1 ? 'they are' : 'it is'}: Cline reads them together.` : '';
    return { file: r.file, line: `Brief written to ${rel} for Cline (a rules file that applies to every request${kept}).${why}${own}` };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Roo Code goes where it reads its rules ({@link ROO_RULES}, beside the repository's own rules and
 * AGENTS.md); a repository with a `.roorules` / `.clinerules` file and no `.roo/rules/` gets {@link ROO_FALLBACK}, so
 * that file is still read. The line that says so.
 */
async function rooRules(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeRooRules(repoDir, text);
    const rel = r.fallback ? ROO_FALLBACK : ROO_RULES;
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    const why = r.fallback ? ` This repository has a ${r.beside.filter((n) => n.startsWith('.')).join(' and ')} file and no .roo/rules/ folder: Roo Code reads a rules folder instead of such a file, so a file there would have hidden it. AGENTS.local.md is read beside it.` : '';
    const own = r.beside.length ? ` This repository's own ${r.beside.join(', ')} ${r.beside.length > 1 ? 'are' : 'is'} left as ${r.beside.length > 1 ? 'they are' : 'it is'}: Roo Code reads ${r.beside.length > 1 ? 'them' : 'it'} too.` : '';
    return { file: r.file, line: `Brief written to ${rel} for Roo Code (a rules file read with every request${kept}).${why}${own}` };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Aider goes to {@link AIDER_HANDOFF}: Aider reads no file by itself, so the line says how it gets
 * told to ({@link writeAiderHandoff}): a `.aider.conf.yml` with `read:` that Baton made, or the `/read` command.
 */
async function aiderHandoff(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeAiderHandoff(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    const how = r.conf
      ? `A new Aider started in this repository reads it: Baton made ${path.basename(r.conf)} here with "read:" naming it (also kept out of git; delete it with the brief). In an Aider already running, type:  ${r.command}`
      : `Aider reads it when told to: in a running Aider type  ${r.command}  or start it with  aider --read ${AIDER_HANDOFF}  (Baton left .aider.conf.yml alone: ${r.confSkipped}).`;
    return { file: r.file, line: `Brief written to ${AIDER_HANDOFF} for Aider (a read-only file in its chat${kept}). ${how}` };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Zed goes to `.rules` when the repository has no instructions file of its own (Zed reads only the
 * first of nine); with one, to {@link ZED_FALLBACK}, so that file is still read, and the line says how to give Zed
 * the brief.
 */
async function zedRules(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeZedRules(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    if (!r.fallback) return { file: r.file, line: `Brief written to ${ZED_RULES} for Zed (its project instructions file, read with every request${kept}).` };
    return {
      file: r.file,
      line:
        `Brief written to ${ZED_FALLBACK} for Zed${kept}. Zed reads only the first instructions file it finds (.rules, .cursorrules, .windsurfrules, .clinerules, .github/copilot-instructions.md, AGENT.md, AGENTS.md, CLAUDE.md, GEMINI.md): here ${r.reads}, so a ${ZED_RULES} file would have hidden it and Baton left it as it is. ` +
        `To give Zed the brief: open ${ZED_FALLBACK} in Zed, select all and run "agent: add selection to thread" (Zed's @ picker does not list git-ignored files), or paste the brief printed above into the thread.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Goose goes to `.goosehints`; when the repository has its own, to AGENTS.md (Goose reads both) or, with both
 * there, to {@link GOOSE_FALLBACK}, which Goose is told to read. Goose reads all of its context files, so nothing is hidden.
 */
async function gooseHints(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeGooseHints(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    if (r.via === 'goosehints') return { file: r.file, line: `Brief written to ${GOOSE_HINTS} for Goose (its project hints, put in the system prompt when a session starts in this folder${kept}).` };
    if (r.via === 'agents') return { file: r.file, line: `Brief written to AGENTS.md for Goose${kept}. This repository has its own ${GOOSE_HINTS}, which Baton left as it is: Goose reads both files by default (not when your CONTEXT_FILE_NAMES setting leaves AGENTS.md out).` };
    return {
      file: r.file,
      line: `Brief written to ${GOOSE_FALLBACK} for Goose${kept}. This repository has its own ${GOOSE_HINTS} and AGENTS.md, which Baton left as they are. To give Goose the brief, tell it "read ${GOOSE_FALLBACK}" in your first message, or paste the brief printed above.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** The brief for Continue goes to {@link CONTINUE_RULES}, a rule with `alwaysApply: true` read beside the repository's own rules. */
async function continueRules(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeContinueRules(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    const own = r.beside.length ? ` This repository's own ${r.beside.join(', ')} ${r.beside.length > 1 ? 'are' : 'is'} left as ${r.beside.length > 1 ? 'they are' : 'it is'}: Continue reads ${r.beside.length > 1 ? 'them' : 'it'} too.` : '';
    return { file: r.file, line: `Brief written to ${CONTINUE_RULES} for Continue (a rule always applied to chat, agent and edit requests, in the extensions and in cn started from this folder${kept}).${own}` };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Qwen Code goes to {@link QWEN_LOCAL}, its personal context file, read beside the repository's QWEN.md and
 * AGENTS.md; when the person has their own, to {@link QWEN_FALLBACK}, which Qwen Code is told to read.
 */
async function qwenContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeQwenContext(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    const own = r.beside.length ? ` This repository's own ${r.beside.join(' and ')} ${r.beside.length > 1 ? 'are' : 'is'} left as ${r.beside.length > 1 ? 'they are' : 'it is'}: Qwen Code reads ${r.beside.length > 1 ? 'them' : 'it'} too.` : '';
    if (r.via === 'local') return { file: r.file, line: `Brief written to ${QWEN_LOCAL} for Qwen Code (its personal context file, read into the system prompt when a session starts in this repository, in a folder you trust${kept}).${own}` };
    return {
      file: r.file,
      line: `Brief written to ${QWEN_FALLBACK} for Qwen Code${kept}. This repository has a ${QWEN_LOCAL} of your own, which Baton left as it is. To give Qwen Code the brief, tell it "read ${QWEN_FALLBACK}" in your first message, or paste the brief printed above.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Crush goes to {@link CRUSH_LOCAL}, a context file Crush reads beside the repository's AGENTS.md and CRUSH.md;
 * when the person has their own, to {@link CRUSH_FALLBACK}, which Crush is told to read.
 */
async function crushContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeCrushContext(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    const own = r.beside.length ? ` This repository's own ${r.beside.join(' and ')} ${r.beside.length > 1 ? 'are' : 'is'} left as ${r.beside.length > 1 ? 'they are' : 'it is'}: Crush reads ${r.beside.length > 1 ? 'them' : 'it'} too.` : '';
    if (r.via === 'local') return { file: r.file, line: `Brief written to ${path.basename(r.file)} for Crush (a context file Crush reads into its system prompt when it starts in this folder${kept}).${own}` };
    return {
      file: r.file,
      line: `Brief written to ${CRUSH_FALLBACK} for Crush${kept}. This repository has a ${CRUSH_LOCAL} of your own, which Baton left as it is. To give Crush the brief, tell it "read ${CRUSH_FALLBACK}" in your first message, or paste the brief printed above.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Kimi CLI goes to {@link KIMI_CONTEXT}, read with the repository's AGENTS.md when a session starts; when the
 * person has their own, to {@link KIMI_FALLBACK}, which Kimi CLI is told to read.
 */
async function kimiContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeKimiContext(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    const own = r.beside.length ? ` This repository's own ${r.beside[0]} is left as it is: Kimi CLI reads it too.` : '';
    const cut = r.cut ? ` Kimi CLI reads at most 32 KiB of AGENTS.md files and the repository's own takes a large part: the end of the brief may be cut, so tell Kimi CLI "read ${KIMI_CONTEXT}" too.` : '';
    if (r.via === 'agents') return { file: r.file, line: `Brief written to ${KIMI_CONTEXT} for Kimi CLI (read into its system prompt with the AGENTS.md files when a session starts in this repository${kept}).${own}${cut}` };
    return {
      file: r.file,
      line: `Brief written to ${KIMI_FALLBACK} for Kimi CLI${kept}. This repository has a ${KIMI_CONTEXT} of your own, which Baton left as it is. To give Kimi CLI the brief, tell it "read ${KIMI_FALLBACK}" in your first message, or paste the brief printed above.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for jcode goes to {@link JCODE_CONTEXT}, read into jcode's system prompt when a session starts at the top
 * of the repository; when the person has their own, to {@link JCODE_FALLBACK}, which jcode is told to read.
 */
async function jcodeContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeJcodeContext(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    if (r.via === 'overlay') return { file: r.file, line: `Brief written to ${JCODE_CONTEXT} for jcode (read into its system prompt when a session starts at the top of this repository${kept}).` };
    return {
      file: r.file,
      line: `Brief written to ${JCODE_FALLBACK} for jcode${kept}. This repository has a ${JCODE_CONTEXT} of your own, which Baton left as it is. To give jcode the brief, tell it "read ${JCODE_FALLBACK}" in your first message.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for pi goes to {@link PI_APPEND}, appended to pi's system prompt when a session starts at the top of the
 * repository in a trusted project; when the person has their own, to {@link PI_FALLBACK}, which pi is told to read.
 */
async function piContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writePiContext(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    if (r.via === 'append') return { file: r.file, line: `Brief written to ${PI_APPEND} for pi (appended to its system prompt when a session starts at the top of this repository, in a project you trust${kept}).` };
    return {
      file: r.file,
      line: `Brief written to ${PI_FALLBACK} for pi${kept}. This repository has a ${PI_APPEND} of your own, which Baton left as it is. To give pi the brief, tell it "read ${PI_FALLBACK}" in your first message, or run pi --append-system-prompt ${PI_FALLBACK}.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Janus goes to {@link JANUS_APPEND}, appended to Janus's system prompt when a session starts at the top of
 * the repository in a trusted project; when the person has their own, to {@link JANUS_FALLBACK}, which Janus is told to read.
 */
async function janusContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeJanusContext(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    if (r.via === 'append') return { file: r.file, line: `Brief written to ${JANUS_APPEND} for Janus (appended to its system prompt when a session starts at the top of this repository, in a project you trust${kept}).` };
    return {
      file: r.file,
      line: `Brief written to ${JANUS_FALLBACK} for Janus${kept}. This repository has a ${JANUS_APPEND} of your own, which Baton left as it is. To give Janus the brief, tell it "read ${JANUS_FALLBACK}" in your first message.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Reasonix goes to {@link REASONIX_CONTEXT}, loaded with AGENTS.md and CLAUDE.md when a session starts at
 * the top of the repository; when the person has their own, to {@link REASONIX_FALLBACK}, which Reasonix is told to read.
 */
async function reasonixContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeReasonixContext(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    if (r.via === 'instructions') return { file: r.file, line: `Brief written to ${REASONIX_CONTEXT} for Reasonix (loaded with AGENTS.md and CLAUDE.md when a session starts at the top of this repository${kept}).` };
    return {
      file: r.file,
      line: `Brief written to ${REASONIX_FALLBACK} for Reasonix${kept}. This repository has a ${REASONIX_CONTEXT} of your own, which Baton left as it is. To give Reasonix the brief, tell it "read ${REASONIX_FALLBACK}" in your first message.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Qoder CLI goes to {@link QODER_RULES}, a project rule under `.qoder/rules/` read with AGENTS.md when a
 * session starts at the top of the repository in a trusted workspace; when the person has their own, to
 * {@link QODER_FALLBACK}, which Qoder CLI is told to read.
 */
async function qoderContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeQoderContext(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    const own = r.beside.length ? ` This repository's own ${r.beside[0]} is left as it is.` : '';
    if (r.via === 'rules') return { file: r.file, line: `Brief written to ${QODER_RULES} for Qoder CLI (a project rule read with AGENTS.md when a session starts at the top of this repository, in a workspace you trust${kept}).${own}` };
    return {
      file: r.file,
      line: `Brief written to ${QODER_FALLBACK} for Qoder CLI${kept}. This repository has a ${QODER_RULES} of your own, which Baton left as it is. To give Qoder CLI the brief, tell it "read ${QODER_FALLBACK}" in your first message.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Codebuff goes to {@link CODEBUFF_CONTEXT}, the project's root AGENTS.md, read into the system prompt
 * when a chat starts (or CLAUDE.md, when that is the repository's own); when the person has one of theirs, to
 * {@link CODEBUFF_FALLBACK}, which Codebuff is told to read.
 */
async function codebuffContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeCodebuffContext(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    if (r.via === 'agents') return { file: r.file, line: `Brief written to ${CODEBUFF_CONTEXT} for Codebuff (its project instructions, read into the system prompt when a chat starts in this repository${kept}).` };
    const own = r.beside.length ? ` This repository has its own ${r.beside.join(' and ')}, which Baton left as it is` : ' This repository has a brief file of its own';
    return {
      file: r.file,
      line: `Brief written to ${CODEBUFF_FALLBACK} for Codebuff${kept}.${own}. To give Codebuff the brief, tell it "read ${CODEBUFF_FALLBACK}" in your first message, or paste the brief printed above.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Codewhale goes to {@link CODEWHALE_RULES}, a project rule at the top of the repository that Codewhale reads
 * beside the repository's AGENTS.md and rules; when the person has their own, to {@link CODEWHALE_FALLBACK}, which
 * Codewhale is told to read.
 */
async function codewhaleContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeCodewhaleContext(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    const own = r.beside.length ? ` This repository's own ${r.beside[0]} is left as it is: Codewhale reads it too.` : '';
    if (r.via === 'rules') return { file: r.file, line: `Brief written to ${CODEWHALE_RULES} for Codewhale (a project rule read beside your AGENTS.md and .codewhale/rules when Codewhale starts at the top of this repository${kept}).${own}` };
    return {
      file: r.file,
      line: `Brief written to ${CODEWHALE_FALLBACK} for Codewhale${kept}. This repository has a ${CODEWHALE_RULES} of your own (or a rules folder Codewhale will not load it from), which Baton left as it is. To give Codewhale the brief, tell it "read ${CODEWHALE_FALLBACK}" in your first message, or paste the brief printed above.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Freehand goes to {@link FREEHAND_CONTEXT} at the top of the repository when the repository has no
 * instruction file of its own; when it has one (or a fallback file such as CLAUDE.md), to {@link FREEHAND_FALLBACK}, which
 * Freehand is told to read.
 */
async function freehandContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeFreehandContext(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    const own = r.beside.length ? ` This repository's own ${r.beside.join(' and ')} ${r.beside.length > 1 ? 'are' : 'is'} left as ${r.beside.length > 1 ? 'they are' : 'it is'}: Freehand reads ${r.beside.length > 1 ? 'them' : 'it'} too.` : '';
    if (r.via === 'agents') return { file: r.file, line: `Brief written to ${path.basename(r.file)} for Freehand (read into the first message of a new session in this repository, in a folder you trust${kept}).${own}` };
    return {
      file: r.file,
      line: `Brief written to ${FREEHAND_FALLBACK} for Freehand${kept}. This repository has an instruction file of your own, which Baton left as it is. To give Freehand the brief, tell it "read ${FREEHAND_FALLBACK}" in your first message, or paste the brief printed above.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for oh-my-pi goes to {@link OMP_CONTEXT}, read as project context when a session starts; when the person has
 * their own, to {@link OMP_FALLBACK}, which oh-my-pi is told to read.
 */
async function ompContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeOmpContext(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    const own = r.beside.length ? ` This repository's own ${r.beside[0]} is left as it is: oh-my-pi reads it too.` : '';
    if (r.via === 'agents') return { file: r.file, line: `Brief written to ${OMP_CONTEXT} for oh-my-pi (read as project context with the AGENTS.md files when a session starts at the top of this repository${kept}).${own}` };
    return {
      file: r.file,
      line: `Brief written to ${OMP_FALLBACK} for oh-my-pi${kept}. This repository has a ${OMP_CONTEXT} of your own, which Baton left as it is. To give oh-my-pi the brief, tell it "read ${OMP_FALLBACK}" in your first message, or paste the brief printed above.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Forge goes to {@link FORGE_CONTEXT}, the AGENTS.md Forge reads with the git root's when a session
 * starts; when the repository has its own, to {@link FORGE_FALLBACK}, which Forge is told to read.
 */
async function forgeContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeForgeContext(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    if (r.via === 'agents') return { file: r.file, line: `Brief written to ${FORGE_CONTEXT} for Forge (read into its system prompt with the git root's AGENTS.md when a session starts in this repository${kept}).` };
    return {
      file: r.file,
      line: `Brief written to ${FORGE_FALLBACK} for Forge${kept}. This repository has an ${FORGE_CONTEXT} of its own, which Baton left as it is. To give Forge the brief, tell it "read ${FORGE_FALLBACK}" in your first message, or paste the brief printed above.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for OpenHands goes to {@link OPENHANDS_SKILL}, a project skill file OpenHands loads into its repository context
 * when a conversation starts, beside the repository's AGENTS.md files; when the person has one of their own, to
 * {@link OPENHANDS_FALLBACK}, which OpenHands is told to read.
 */
async function openhandsContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeOpenHandsContext(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    const own = r.beside.length ? ` This repository's own ${r.beside.join(', ')} ${r.beside.length > 1 ? 'are' : 'is'} left as ${r.beside.length > 1 ? 'they are' : 'it is'}: OpenHands reads ${r.beside.length > 1 ? 'them' : 'it'} too.` : '';
    if (r.via === 'skill') return { file: r.file, line: `Brief written to ${OPENHANDS_SKILL} for OpenHands (a project skill loaded into its repository context with the AGENTS.md files when a conversation starts in this repository${kept}).${own}` };
    return {
      file: r.file,
      line: `Brief written to ${OPENHANDS_FALLBACK} for OpenHands${kept}. This repository has a ${OPENHANDS_SKILL} of your own, which Baton left as it is. To give OpenHands the brief, tell it "read ${OPENHANDS_FALLBACK}" in your first message, or paste the brief printed above.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Mistral Vibe goes to {@link VIBE_CONTEXT}, read into the system prompt when a session starts; when the
 * repository has its own, to {@link VIBE_FALLBACK}, which Vibe is told to read.
 */
async function vibeContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeVibeContext(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    const own = r.beside.length ? ` This repository's own ${r.beside[0]} is left as it is: Vibe reads it too.` : '';
    if (r.via === 'agents') return { file: r.file, line: `Brief written to ${VIBE_CONTEXT} for Mistral Vibe (read into its system prompt with the AGENTS.md files when a session starts in this repository${kept}).${own}` };
    return {
      file: r.file,
      line: `Brief written to ${VIBE_FALLBACK} for Mistral Vibe${kept}. This repository has an ${VIBE_CONTEXT} of your own, which Baton left as it is. To give Vibe the brief, tell it "read ${VIBE_FALLBACK}" in your first message, or paste the brief printed above.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Amazon Q Developer CLI goes to {@link AMAZONQ_RULES}, a rule file read with the rules in `.amazonq/rules`
 * when a session starts at the top of the repository.
 */
async function amazonQContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeAmazonQRules(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    const own = r.beside.length ? ` This repository's own ${r.beside.join(', ')} ${r.beside.length > 1 ? 'are' : 'is'} left as ${r.beside.length > 1 ? 'they are' : 'it is'}: Amazon Q reads ${r.beside.length > 1 ? 'them' : 'it'} too.` : '';
    return { file: r.file, line: `Brief written to ${AMAZONQ_RULES} for Amazon Q Developer CLI (a rule read with the rules in .amazonq/rules when a session starts at the top of this repository${kept}).${own}` };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Deep Code CLI goes to {@link DEEPCODE_CONTEXT}, its project instructions, read instead of the
 * repository's AGENTS.md when a session starts; when the person has their own, to {@link DEEPCODE_FALLBACK}.
 */
async function deepcodeContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeDeepCodeContext(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    const own = r.beside.length ? ` This repository's own ${r.beside[0]} is left as it is.` : '';
    if (r.via === 'agents') return { file: r.file, line: `Brief written to ${DEEPCODE_CONTEXT} for Deep Code CLI (its project instructions, read into the system prompt when a session starts in this repository, instead of the repository's AGENTS.md${kept}).${own}` };
    return {
      file: r.file,
      line: `Brief written to ${DEEPCODE_FALLBACK} for Deep Code CLI${kept}. This repository has a ${DEEPCODE_CONTEXT} of your own, which Baton left as it is. To give Deep Code CLI the brief, tell it "read ${DEEPCODE_FALLBACK}" in your first message, or paste the brief printed above.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Qoder CLI CN goes to {@link QODERCN_RULES}, a project rule under `.qoder/rules/` (the CN build's
 * project configuration folder is `.qoder`, as Qoder CLI's is) read with AGENTS.md when a session starts at the top of
 * the repository in a trusted workspace; when the person has their own, to {@link QODERCN_FALLBACK}, which Qoder CLI
 * CN is told to read.
 */
async function qoderCNContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeQoderCNContext(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    const own = r.beside.length ? ` This repository's own ${r.beside[0]} is left as it is.` : '';
    if (r.via === 'rules') return { file: r.file, line: `Brief written to ${QODERCN_RULES} for Qoder CLI CN (a project rule read with AGENTS.md when a session starts at the top of this repository, in a workspace you trust${kept}).${own}` };
    return {
      file: r.file,
      line: `Brief written to ${QODERCN_FALLBACK} for Qoder CLI CN${kept}. This repository has a ${QODERCN_RULES} of your own, which Baton left as it is. To give Qoder CLI CN the brief, tell it "read ${QODERCN_FALLBACK}" in your first message.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Factory Droid CLI goes to {@link DROID_CONTEXT}, a Factory project instruction file under `.factory/` at
 * the top of the repository, read with AGENTS.md when a session starts there in a trusted folder; when the person has
 * one of their own, to {@link DROID_FALLBACK}, which Factory Droid CLI is told to read.
 */
async function droidContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeDroidContext(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    const own = r.beside.length ? ` This repository's own ${r.beside.join(', ')} ${r.beside.length > 1 ? 'are' : 'is'} left as ${r.beside.length > 1 ? 'they are' : 'it is'}: Factory Droid CLI reads ${r.beside.length > 1 ? 'them' : 'it'} too.` : '';
    if (r.via === 'agents') return { file: r.file, line: `Brief written to ${DROID_CONTEXT} for Factory Droid CLI (a Factory project instruction file read with AGENTS.md when a session starts at the top of this repository, in a workspace you trust${kept}).${own}` };
    return {
      file: r.file,
      line: `Brief written to ${DROID_FALLBACK} for Factory Droid CLI${kept}. This repository has a ${DROID_CONTEXT} of your own, which Baton left as it is. To give Factory Droid CLI the brief, tell it "read ${DROID_FALLBACK}" in your first message.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The brief for Devin CLI goes to {@link DEVIN_RULES}, a project rule under `.devin/rules/` (frontmatter trigger:
 * always_on) read with AGENTS.md when a session starts at the top of the repository; when the person has their own, to
 * {@link DEVIN_FALLBACK}, which Devin CLI is told to read.
 */
async function devinContext(repoDir: string, text: string): Promise<{ file?: string; line: string }> {
  try {
    const r = await writeDevinContext(repoDir, text);
    const kept = r.excluded ? '; listed in .git/info/exclude, so never committed or handed on' : '';
    const own = r.beside.length ? ` This repository's own ${r.beside[0]} is left as it is: Devin CLI reads it too.` : '';
    if (r.via === 'rules') return { file: r.file, line: `Brief written to ${DEVIN_RULES} for Devin CLI (a project rule with trigger: always_on, read with AGENTS.md when a session starts at the top of this repository${kept}).${own}` };
    return {
      file: r.file,
      line: `Brief written to ${DEVIN_FALLBACK} for Devin CLI${kept}. This repository has a ${DEVIN_RULES} of your own, which Baton left as it is. To give Devin CLI the brief, tell it "read ${DEVIN_FALLBACK}" in your first message.`,
    };
  } catch (err) {
    return { line: `warning: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** Where the brief is written for the receiving agent, by its format (Cursor, Gemini CLI, OpenCode, Copilot CLI, Cline, Aider, Roo Code, Kilo Code, Zed, Goose, Continue, Qwen Code, Crush, Kimi CLI, Codebuff, Codewhale, Freehand, Forge, OpenHands, Mistral Vibe, Open Interpreter, Amazon Q Developer CLI, Deep Code CLI, MiMo Code, oh-my-pi, pi, jcode, Janus, Reasonix, Qoder CLI, Qoder CLI CN and Factory Droid CLI read it from a file). */
const writeFor = (format: BriefFormat | undefined, repoDir: string, text: string): Promise<{ file?: string; line: string }> | undefined =>
  format === 'cursor' ? cursorRule(repoDir, text) : format === 'gemini' ? geminiContext(repoDir, text) : format === 'opencode' ? openCodeInstructions(repoDir, text) : format === 'copilot' ? copilotInstructions(repoDir, text) : format === 'vscode' ? copilotInstructions(repoDir, text, 'Copilot Chat in VS Code') : format === 'cline' ? clineRules(repoDir, text) : format === 'aider' ? aiderHandoff(repoDir, text) : format === 'roo' ? rooRules(repoDir, text) : format === 'zed' ? zedRules(repoDir, text) : format === 'goose' ? gooseHints(repoDir, text) : format === 'continue' ? continueRules(repoDir, text) : format === 'qwen' ? qwenContext(repoDir, text) : format === 'crush' ? crushContext(repoDir, text) : format === 'kimi' ? kimiContext(repoDir, text) : format === 'codebuff' ? codebuffContext(repoDir, text) : format === 'codewhale' ? codewhaleContext(repoDir, text) : format === 'freehand' ? freehandContext(repoDir, text) : format === 'forge' ? forgeContext(repoDir, text) : format === 'openhands' ? openhandsContext(repoDir, text) : format === 'vibe' ? vibeContext(repoDir, text) : format === 'amazon-q' ? amazonQContext(repoDir, text) : format === 'deepcode' ? deepcodeContext(repoDir, text) : format === 'omp' ? ompContext(repoDir, text) : format === 'pi' ? piContext(repoDir, text) : format === 'jcode' ? jcodeContext(repoDir, text) : format === 'janus' ? janusContext(repoDir, text) : format === 'reasonix' ? reasonixContext(repoDir, text) : format === 'qodercn' ? qoderCNContext(repoDir, text) : format === 'droid' ? droidContext(repoDir, text) : format === 'devin' ? devinContext(repoDir, text) : format === 'qoder' ? qoderContext(repoDir, text) : format === 'kilo' ? openCodeInstructions(repoDir, text, 'kilo') : format === 'mimocode' ? openCodeInstructions(repoDir, text, 'mimocode') : undefined;

/** The `claude` CLI, for `mcp-config --client claude-code --global --write` (connect.ts). */
const realClaude: ClaudeCli = {
  find: (env, platform) => findOnPath('claude', env, platform),
  run: (exe, args, env) => {
    const r = spawnSync(exe, args, { env: env as NodeJS.ProcessEnv, encoding: 'utf8', timeout: 60_000 });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? (r.error ? r.error.message : '') };
  },
};

/** One yes/no question in the terminal. */
async function askYesNo(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
}

// `baton --version` (alone) is what most people type to ask a tool its version; with a
// command, `--version N` picks an artifact version and is validated by that command.
const rawArgs = process.argv.slice(2);
const versionOnly = rawArgs.length === 1 && (rawArgs[0] === '--version' || rawArgs[0] === '-V');
/** argv as `parseArgs` reads it; kept for {@link repeatedOptionError} in `main()`. */
const cliArgs = withSessionDefault(rawArgs);

const { values, positionals } = (() => {
  if (versionOnly) return { values: {} as never, positionals: ['version'] };
  try {
    return parseArgs({
      args: cliArgs,
      allowPositionals: true,
      options: CLI_OPTIONS,
    });
  } catch (err) {
    // parseArgs runs before main(): its own errors (a Node stack trace, and Node's wording)
    // are said here in one line, exit 1, like every other bad argument. main() does nothing
    // after this (process.exitCode is set), so stdout stays empty and the streams flush.
    console.error(`baton: ${cliArgError(err)}`);
    process.exitCode = 1;
    return { values: {} as never, positionals: [] as string[] };
  }
})();

/** `--version N` as a positive whole number (artifact versions start at 1), or undefined. */
function versionFlag(): number | undefined {
  const v = values.version;
  if (v === undefined) return undefined;
  if (!/^\d+$/.test(v) || Number(v) < 1) throw new Error('--version must be a positive whole number.');
  return Number(v);
}

/** `--wait SECONDS`: a whole number of seconds (0 to 30; a longer wait is capped at 30), or 0. */
function waitFlag(): number {
  if (values.wait === undefined) return 0;
  if (!/^\d+$/.test(values.wait)) throw new Error('--wait must be a whole number of seconds (0 to 30).');
  return Math.min(Number(values.wait), 30);
}

function need(value: string | undefined, what: string): string {
  if (!value) throw new Error(`Missing ${what}. Run \`baton --help\` for usage.`);
  return value;
}

function isText(data: Buffer): boolean {
  if (data.subarray(0, 8192).includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data);
    return true;
  } catch {
    return false;
  }
}

/**
 * How to run this CLI again: `baton` when it came from the installed (or `npm link`ed) bin,
 * else `node <absolute path to cli.js>`, so printed next steps can be pasted as they are.
 */
function selfCommand(): string {
  const entry = process.argv[1] ?? '';
  // POSIX bins are symlinks named `baton`; Windows' `baton.cmd` shim passes the package's own
  // path (`...\node_modules\baton-agent\dist\cli.js`), global install or `npm link` alike.
  if (path.basename(entry) === 'baton' || /[\\/]node_modules[\\/]baton-agent[\\/]/.test(entry)) return 'baton';
  // Absolute: the next steps run in other folders (the project), not where this one ran.
  const shown = path.resolve(entry);
  return `node ${/\s/.test(shown) ? JSON.stringify(shown) : shown}`;
}

function show(data: unknown, text: string): void {
  console.log(values.json ? JSON.stringify(data, null, 2) : text);
}

function lines(artifacts: ArtifactMeta[], empty: string): string {
  return artifacts.length === 0 ? empty : artifacts.map(artifactLine).join('\n');
}

/** `--for alice,bob` as names: at least one when --for is given (`teammate` when it is not). */
export function forPeople(flag: string | undefined): string[] {
  const names = [...new Set((flag ?? '').split(',').map((n) => n.trim().replace(/[^\w.@-]/g, '')).filter(Boolean))];
  if (names.length > 20) throw new Error('--for takes at most 20 names.');
  if (flag !== undefined && names.length === 0) throw new Error('--for needs at least one name, comma-separated, e.g. --for alice,bob.');
  return names.length > 0 ? names : ['teammate'];
}

/**
 * Open handoffs for this person: their inbox (addressed to them, this agent or everyone) plus
 * the open ones addressed to one of their other agents or machines (`bob/codex`, `bob@desktop`).
 * A person joining by CLI is `bob/cli`, and `baton handoff --from-session --to-user bob` addresses
 * `bob/codex`, so the inbox alone would tell Bob that nothing is waiting for him.
 */
export async function waitingFor(c: HubClient, limit: number, known?: { artifacts: ArtifactMeta[]; total?: number }): Promise<{ artifacts: ArtifactMeta[]; total: number }> {
  const me = c.identity;
  const u = me.user.toLowerCase();
  const [inbox, listed] = await Promise.all([known ?? c.inbox(0, 100), c.list({ limit: 500 })]);
  const forMyAgents = (to: string | undefined): boolean =>
    (to ?? '')
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .some((t) => t.startsWith(`${u}/`) || t.startsWith(`${u}@`));
  const byId = new Map(inbox.artifacts.map((a) => [a.id, a] as const));
  for (const a of listed.artifacts) {
    if (a.ack_count === 0 && a.author.user.toLowerCase() !== u && forMyAgents(a.to)) byId.set(a.id, a);
  }
  const all = [...byId.values()].sort((x, y) => (x.created_at < y.created_at ? 1 : x.created_at > y.created_at ? -1 : 0));
  return { artifacts: all.slice(0, limit), total: Math.max(all.length, inbox.total ?? 0) };
}

/**
 * What `baton join` prints after joining: the handoffs already waiting for this person, each
 * with the command that picks it up, and how to connect an agent. A second person's first
 * minute should not need the README.
 */
export function joinNextSteps(waiting: { artifacts: ArtifactMeta[]; total: number; code?: Record<string, CodeState> } | undefined): string[] {
  const out: string[] = [''];
  if (waiting && waiting.artifacts.length > 0) {
    out.push(`Waiting for you: ${waiting.total} handoff${waiting.total === 1 ? '' : 's'}${waiting.total > waiting.artifacts.length ? ` (the newest ${waiting.artifacts.length} below; \`baton inbox\` lists them)` : ''}`);
    for (const a of waiting.artifacts) {
      out.push(`  ${a.name} v${a.version} from ${whoLabel(a.author)}${a.to ? ` to ${a.to}` : ''}${a.message ? `: "${a.message.split('\n')[0]!.slice(0, 100)}"` : ''}`);
      const agent = /^[^/@,]+\/([^@,]+)/.exec(a.to ?? '')?.[1];
      const state = waiting.code?.[a.id];
      if (a.tags.includes('handoff') && state) {
        const parts = [`${state.commits} unpushed commit${state.commits === 1 ? '' : 's'}`, `${state.files.length} changed file${state.files.length === 1 ? '' : 's'}`];
        out.push(`    carries code: branch ${state.branch}, ${parts.join(', ')}${state.remote ? `, from ${state.remote}` : ''}`);
        out.push(`    in your clone of it (no uncommitted changes), run  baton resume ${a.name}`);
        if (state.remote) out.push(`    no clone yet:  git clone ${state.remote}`);
      } else if (a.tags.includes('handoff')) {
        out.push(`    carries code: in your clone of the same repository (no uncommitted changes), run  baton resume ${a.name}`);
      }
      if (a.tags.includes('handoff')) {
        if (agent && agent !== 'cli') out.push(`    or ask your ${agent} to resume ${a.name} (it calls baton_resume once it is connected, below)`);
      } else {
        out.push(`    read it:  baton pull ${a.name}    then  baton ack ${a.id}  so they see you picked it up`);
      }
    }
  } else if (waiting) {
    out.push('Nothing is waiting for you yet. `baton inbox --wait 30` waits for the next handoff; `baton watch` follows the space.');
  }
  out.push('Connect your agent to this space:  baton mcp-config --client claude-code --write   (or claude-desktop, codex, open-interpreter, cursor, vscode, gemini, opencode, copilot, cline, roo, kilo, zed, continue, goose, qwen, crush, kimi, codebuff, codewhale, freehand, forge, openhands, vibe, amazon-q, deepcode, mimocode, omp, pi, jcode, janus, reasonix, qoder, qodercn, droid, devin, dsh)');
  return out;
}

/** Identity flags that were given explicitly, for saving into the config file. */
function givenIdentity(): { user?: string; agent?: string; machine?: string } {
  const who: { user?: string; agent?: string; machine?: string } = {};
  if (values.user) who.user = values.user;
  if (values.agent) who.agent = values.agent;
  if (values.machine) who.machine = values.machine;
  return who;
}

/** The --pin flag as 64 hex digits, or undefined; a malformed value is an error, not ignored. */
function pinFlag(): string | undefined {
  if (values.pin === undefined) return undefined;
  const pin = parsePin(values.pin);
  if (!pin) throw new Error(`--pin must be the hub certificate's SHA-256 fingerprint (64 hex digits, colons optional), e.g. sha256:AB:CD:...; got "${values.pin}".`);
  return pin;
}

async function client(extra: { hub?: string; token?: string } = {}): Promise<HubClient> {
  const cfg = await loadConfig({
    hub: extra.hub ?? values.hub,
    token: extra.token ?? values.token,
    pin: pinFlag(),
    user: values.user,
    agent: values.agent,
    machine: values.machine,
  });
  // A person typing commands is not an agent; label them as the CLI unless told otherwise.
  if (cfg.agent === 'unknown') cfg.agent = 'cli';
  return new HubClient(cfg);
}

/**
 * Handoffs stay in the repository (.git/baton) when asked with --local, or when no hub is set
 * up at all: the same-machine case needs no daemon. --hub with --local is a contradiction.
 */
async function localMode(): Promise<boolean> {
  if (values.local && values.hub) throw new Error('--local keeps the handoff in this repository; --hub sends it to a hub. Drop one.');
  return values.local === true || !(await hubConfigured({ hub: values.hub, token: values.token }));
}

/** The repository whose handoffs a no-hub `ls` / `pull` reads; outside a git checkout, says how to reach a hub instead. */
async function localRepo(): Promise<string> {
  const repo = path.resolve(values.repo ?? '.');
  try {
    await localDir(repo);
  } catch (err) {
    throw new Error(`No hub set up, and ${err instanceof Error ? err.message : String(err)} With no hub, \`baton ${positionals[0]}\` reads the handoffs kept in a repository (--repo DIR). For a shared space: \`baton join <invite-url>\`, or \`baton up\`.`);
  }
  return repo;
}

/** A path relative to the current folder when it is inside it (.git/baton/handoffs), else as is. */
function shortPath(p: string): string {
  const rel = path.relative(process.cwd(), p);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : p;
}

/** Who sends or picks up a local handoff: the same identity a hub would record. */
async function localIdentity(): Promise<{ user: string; agent: string; machine: string }> {
  const cfg = await loadConfig({ user: values.user, agent: values.agent, machine: values.machine });
  return { user: cfg.user, agent: cfg.agent === 'unknown' ? 'cli' : cfg.agent, machine: cfg.machine };
}

/** Whether a file starts like a handoff bundle (`"format": "baton-handoff-bundle"`), read from its first bytes. */
async function looksLikeBundle(file: string): Promise<boolean> {
  // Only a regular file is read: a folder, device or vanished path is left to the reader to name
  // in plain words (opening a folder succeeds on POSIX and the read then fails with EISDIR).
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile()) return false;
  const fh = await open(file, 'r').catch(() => undefined);
  if (!fh) return false;
  try {
    const buf = Buffer.alloc(4096);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return /"format"\s*:\s*"baton-handoff-bundle"/.test(buf.subarray(0, bytesRead).toString('utf8'));
  } catch {
    return false;
  } finally {
    await fh.close();
  }
}

/** Whether a file starts like a handoff export (`"format": "baton-handoff-export"`), read from its first bytes. */
async function looksLikeHandoffExport(file: string): Promise<boolean> {
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile()) return false;
  const fh = await open(file, 'r').catch(() => undefined);
  if (!fh) return false;
  try {
    const buf = Buffer.alloc(4096);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const head = buf.subarray(0, bytesRead).toString('utf8');
    // A JSON export names its format near the top; a readable document (--md / --html) names its
    // kind there (an HTML comment in Markdown; a meta tag in the HTML head).
    return (
      new RegExp(`"format"\\s*:\\s*"${HANDOFF_EXPORT_FORMAT}"`).test(head) ||
      head.includes(HANDOFF_DOC_MARKER) ||
      head.includes(`name="${HANDOFF_DOC_KIND}"`)
    );
  } catch {
    return false;
  } finally {
    await fh.close();
  }
}

/**
 * What `baton report` reads: a bundle file (`*.baton.json`, or any existing `.json` that holds a
 * bundle), else a session picked the way `handoff --from-session` picks it (falling back to a
 * bundle imported into this repository), else that imported bundle.
 */
async function reportSource(repoDir: string, wanted: string): Promise<{ rec: SessionRecord; roots: string[] }> {
  const rootsFor = (rec: SessionRecord): string[] => [repoDir, ...(rec.cwd && path.resolve(rec.cwd) !== repoDir ? [path.resolve(rec.cwd)] : [])];
  const fromBundle = (bundle: HandoffBundle): { rec: SessionRecord; roots: string[] } => {
    const rec = bundleToRecord(bundle, { root: repoDir });
    return { rec, roots: rootsFor(rec) };
  };
  const resolved = path.resolve(wanted);
  if (/\.baton\.json$/i.test(wanted) || (/\.json$/i.test(wanted) && existsSync(resolved) && (await looksLikeBundle(resolved)))) return fromBundle(await readBundleFile(resolved));
  const sessions = await findSessions([repoDir]);
  let session;
  try {
    session = await pickSession(sessions, wanted, repoDir);
  } catch (err) {
    const imported = await listBundles(repoDir).catch(() => []);
    if (imported.length === 0) throw err;
    return fromBundle(pickBundle(imported, wanted));
  }
  for (const [agent, why] of Object.entries(sessions.unreadableBy ?? {})) if (agent !== session.agent) console.error(`warning: ${why}`);
  const rec = await readSession(session);
  return { rec, roots: rootsFor(rec) };
}

/** `--days N` as a positive whole number, or undefined when not given. */
function daysFlag(): number | undefined {
  if (values.days === undefined) return undefined;
  if (!/^\d+$/.test(values.days) || Number(values.days) < 1 || !Number.isFinite(Number(values.days))) throw new Error('--days must be a positive whole number.');
  return Number(values.days);
}

/** Positional arguments as an error may quote them: whole, JSON-quoted, capped at 80 characters. */
function quotedArgs(args: readonly string[]): string {
  return args.map((a) => JSON.stringify(a.length > 80 ? `${a.slice(0, 79)}…` : a)).join(', ');
}

/** Refuse positional arguments a command takes none of, before it reads a hub or a file. */
function noPositionals(command: string, rest: readonly string[], hint = ''): void {
  if (rest.length > 0) throw new Error(`baton ${command} takes no arguments (got ${quotedArgs(rest)})${hint}. Run \`baton --help\` for usage.`);
}

/** Why `--out FILE` cannot be written for `what` (a folder, a parent that is a file), or undefined when it can. */
async function outFileIssue(file: string, what: string): Promise<string | undefined> {
  const info = await stat(file).catch(() => undefined);
  if (info) {
    if (info.isFile()) return undefined;
    return `--out is ${info.isDirectory() ? 'a folder' : 'not a file'}: ${file}. Give \`--out\` a file path to write ${what} to.`;
  }
  // A missing file: the nearest folder above it must exist and be a folder (mkdir makes the rest).
  let dir = path.dirname(file);
  for (;;) {
    const d = await stat(dir).catch(() => undefined);
    if (d) {
      return d.isDirectory() ? undefined : `Cannot write ${what} to ${file}: ${dir} is not a folder.`;
    }
    const up = path.dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/**
 * Write an output file for `what`, saying in plain words why when the file system refuses. The
 * text goes to a temporary beside the target and is renamed over it (`replaceFile`), so a write
 * that fails part-way (a full disk, a folder that refuses new files) leaves an existing file as
 * it was, never a half-written one, and leaves no temporary behind.
 */
async function writeOutFile(file: string, text: string, what: string): Promise<void> {
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    const info = await stat(file).catch(() => undefined);
    if (info?.isDirectory()) throw Object.assign(new Error('target is a folder'), { code: 'EISDIR' });
    // A missing file: the nearest folder above it must exist and be a folder (mkdir makes the rest).
    let dir = path.dirname(file);
    for (;;) {
      const d = await stat(dir).catch(() => undefined);
      if (d) {
        if (!d.isDirectory()) throw Object.assign(new Error('parent is a file'), { code: 'ENOTDIR' });
        break;
      }
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(tmp, text);
    await replaceFile(tmp, file);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    const code = (err as NodeJS.ErrnoException).code;
    const why =
      code === 'EACCES' || code === 'EPERM'
        ? 'permission denied'
        : code === 'ENOSPC'
          ? 'the disk is full'
          : code === 'EROFS'
            ? 'the file system is read-only'
            : code === 'EISDIR'
              ? 'it is a folder'
              : code === 'EEXIST' || code === 'ENOTDIR'
                ? 'one of its folders is a file'
                : err instanceof Error
                  ? err.message
                  : String(err);
    throw new Error(`Cannot write ${what} to ${file}: ${why}.`);
  }
}

async function main(): Promise<void> {
  // A bad argument was already reported on stderr, with exit 1: print nothing else.
  if (process.exitCode) return;
  const [cmd, ...rest] = positionals;
  if (!cmd || cmd === 'help' || values.help) {
    console.log(HELP);
    return;
  }
  // An option that belongs to another command (`--tag` on `baton activity`, `--repo` on `pin`,
  // `--version N` here) was silently ignored before: refuse it as plainly as an unknown one.
  const command = cmd === 'archive' && (rest[0] === 'export' || rest[0] === 'import') ? `archive ${rest[0]}` : cmd;
  const badFlag = commandFlagError(command, Object.keys(values));
  if (badFlag) throw new Error(badFlag);
  // A value option given twice (`--limit abc --limit 5`) was silently reduced to the last value
  // by parseArgs: refuse it as plainly as an option that belongs to another command.
  const twiceFlag = repeatedOptionError(cliArgs);
  if (twiceFlag) throw new Error(twiceFlag);

  switch (cmd) {
    case 'version': {
      console.log(VERSION);
      return;
    }

    case 'up': {
      const port = (flag: string | undefined, fallback: number): number => {
        if (flag === undefined) return fallback;
        const n = Number(flag);
        if (!/^\d+$/.test(flag) || !Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`Not a port: ${flag} (a whole number from 0 to 65535).`);
        return n;
      };
      if (values.local && (values.host || values['public-host'] || values.for || values.tls)) {
        throw new Error('--local keeps the hub on this machine (127.0.0.1); --host, --public-host, --for and --tls are for other machines. Drop --local to use them.');
      }
      // --for alice,bob: one line per person, so nobody forwards a line that makes them someone else.
      // Checked before the hub starts, so a bad --for exits 1 without leaving a server running.
      const people = forPeople(values.for);
      const state = await up({
        dataDir: path.resolve(values.data ?? process.env.BATON_DATA_DIR ?? path.join(os.homedir(), '.baton', 'hub')),
        port: port(values.port, 8787),
        mcpPort: port(values['mcp-port'], 8788),
        host: values.local ? '127.0.0.1' : values.host,
        publicHost: values['public-host'],
        name: values.name ?? rest[0],
        tls: values.tls,
      });
      // This machine's own agents and CLI talk to the hub directly (pinned too, with --tls).
      const file = await writeConfigFile({ hub: state.localHub, token: state.token, pin: state.tls ? parsePin(state.tls.pin)! : undefined, ...givenIdentity() });
      const who = people[0]!;
      const join = joinSnippets(state, who);
      const joins = Object.fromEntries(people.map((p) => [p, joinSnippets(state, p)]));
      const mcpEntry = fileURLToPath(new URL('./mcp.js', import.meta.url));
      const self = selfCommand();
      if (values.json) {
        const { close: _close, ...info } = state;
        console.log(JSON.stringify({ ...info, config: file, join, joins }));
      } else if (values.local) {
        console.log(
          [
            `Baton is up on this machine only: space "${state.space.name}" (${state.space.id})${state.created ? ', created now' : ''}, hub ${state.localHub}.`,
            `  saved as your default in ${file}; nothing listens beyond 127.0.0.1`,
            '',
            'Hand a Claude Code session to Codex (or back), on this machine:',
            `  1. in the folder Claude Code worked in:   ${self} handoff --from-session`,
            `  2. Codex, in that same folder:            ${self} resume <the name step 1 prints>`,
            `     (or connect Codex once, \`${self} mcp-config --client codex --write\`, and ask it to resume the handoff: it calls baton_resume)`,
            '',
            `Gallery in your browser: ${state.invite}`,
            '',
            `Leave this running. Ctrl-C stops the hub; the space and its artifacts stay in ${state.dataDir} for next time.`,
            'For a teammate\'s machine, restart without --local: `baton up --for <name>`.',
          ].join('\n'),
        );
      } else if (people.length > 1) {
        const t = state.tls;
        console.log(
          [
            `Baton is up${t ? ' over HTTPS' : ''}: space "${state.space.name}" (${state.space.id})${state.created ? ', created now' : ''}.`,
            `  hub, for other machines:  ${state.hub}`,
            `  hub, for this machine:    ${state.localHub}   (saved as your default in ${file})`,
            t ? '' : `  MCP, for other machines:  ${state.mcp}`,
            t ? `  certificate: ${t.created ? (t.renewed ? 'NEW (the old one expired or was unreadable: hand out the lines below again)' : 'made now') : 'the same as last time'}, self-signed, kept in ${path.dirname(t.certFile)}, valid until ${t.expires.slice(0, 10)}` : '',
            t ? `  SHA-256 fingerprint: ${t.fingerprint}` : '',
            state.addresses.length > 1 ? `  other LAN addresses: ${state.addresses.slice(1).join(', ')} (choose with --public-host)` : '',
            '',
            'Your agent on this machine:',
            `  claude mcp add baton -- node ${mcpEntry} --agent claude-code`,
            '',
            t
              ? 'Give each person their own line (each grants write access and names them; their baton accepts only this hub\'s certificate):'
              : 'Give each person their own lines (each grants write access and names them; LAN traffic is plain HTTP, so use a network you trust, or run `baton up --tls`):',
            ...people.flatMap((p) =>
              t
                ? [`  ${p}:`, `    ${joins[p]!.cli}`]
                : [`  ${p}, Claude Code with nothing to install:`, `    ${joins[p]!.claudeCode}`, `  ${p}, Baton CLI:`, `    ${joins[p]!.cli}`],
            ),
            t ? '  then each agent: baton mcp-config --client claude-code --write   (or claude-desktop, codex, open-interpreter, cursor, vscode, gemini, opencode, copilot, cline, roo, kilo, zed, continue, goose, qwen, crush, kimi, codebuff, codewhale, freehand, forge, openhands, vibe, amazon-q, deepcode, mimocode, omp, pi, jcode, janus, reasonix, qoder, qodercn, droid, devin, dsh)' : '  Codex and other clients: baton mcp-config --client codex --write (or claude-desktop, open-interpreter, cursor, vscode, gemini, opencode, copilot, cline, roo, kilo, zed, continue, goose, qwen, crush, kimi, codebuff, codewhale, freehand, forge, openhands, vibe, amazon-q, deepcode, mimocode, omp, pi, jcode, janus, reasonix, qoder, qodercn, droid, devin, dsh) after `baton join`, or `baton up --for NAME` for one person\'s full snippets.',
            '',
            `Browser${t ? ' (it warns that it does not know the certificate: continue only if the SHA-256 fingerprint it shows is the one above)' : ', nothing to install'}:`,
            `    ${state.invite}`,
            state.readInvite ? `  read-only: ${state.readInvite}` : '',
            '',
            `Ctrl-C stops the hub; the space, its artifacts${t ? ' and the certificate' : ''} stay in ${state.dataDir} for next time.`,
          ]
            .filter((l, i, all) => l !== '' || all[i - 1] !== '')
            .join('\n'),
        );
      } else if (state.tls) {
        const t = state.tls;
        console.log(
          [
            `Baton is up over HTTPS: space "${state.space.name}" (${state.space.id})${state.created ? ', created now' : ''}.`,
            `  hub, for other machines:  ${state.hub}`,
            `  hub, for this machine:    ${state.localHub}   (saved as your default in ${file})`,
            `  certificate: ${t.created ? (t.renewed ? 'NEW (the old one expired or was unreadable: hand out the line below again)' : 'made now') : 'the same as last time'}, self-signed, kept in ${path.dirname(t.certFile)}, valid until ${t.expires.slice(0, 10)}`,
            `  SHA-256 fingerprint: ${t.fingerprint}`,
            state.addresses.length > 1 ? `  other LAN addresses: ${state.addresses.slice(1).join(', ')} (choose with --public-host)` : '',
            '',
            'Your agent on this machine:',
            `  claude mcp add baton -- node ${mcpEntry} --agent claude-code`,
            '',
            `Give this line to ${who} (it grants write access; their baton accepts only this hub's certificate):`,
            `    ${join.cli}`,
            `  then their agent: baton mcp-config --client claude-code --write   (or claude-desktop, codex, open-interpreter, cursor, vscode, gemini, opencode, copilot, cline, roo, kilo, zed, continue, goose, qwen, crush, kimi, codebuff, codewhale, freehand, forge, openhands, vibe, amazon-q, deepcode, mimocode, omp, pi, jcode, janus, reasonix, qoder, qodercn, droid, devin, dsh)`,
            '',
            'Browser (it warns that it does not know the certificate: continue only if the SHA-256 fingerprint it shows is the one above):',
            `    ${state.invite}`,
            state.readInvite ? `  read-only: ${state.readInvite}` : '',
            `MCP over HTTPS: ${state.mcp} (an agent with nothing installed cannot pin this certificate, so that path is not offered with --tls; see docs/hosting.md)`,
            '',
            'Ctrl-C stops the hub; the space, its artifacts and the certificate stay in ' + state.dataDir + ' for next time.',
          ]
            .filter((l, i, all) => l !== '' || all[i - 1] !== '')
            .join('\n'),
        );
      } else {
        console.log(
          [
            `Baton is up: space "${state.space.name}" (${state.space.id})${state.created ? ', created now' : ''}.`,
            `  hub, for other machines:  ${state.hub}`,
            `  hub, for this machine:    ${state.localHub}   (saved as your default in ${file})`,
            `  MCP, for other machines:  ${state.mcp}`,
            state.addresses.length > 1 ? `  other LAN addresses: ${state.addresses.slice(1).join(', ')} (choose with --public-host)` : '',
            '',
            'Your agent on this machine:',
            `  claude mcp add baton -- node ${mcpEntry} --agent claude-code`,
            '',
            `Give ONE of these to ${who} (each grants write access; LAN traffic is plain HTTP, so use a network you trust, or run \`baton up --tls\`):`,
            '  Browser, nothing to install:',
            `    ${state.invite}`,
            '  Claude Code on their machine, nothing to install:',
            `    ${join.claudeCode}`,
            '  Codex (~/.codex/config.toml):',
            ...join.codex.split('\n').map((l) => `    ${l}`),
            '  Baton CLI:',
            `    ${join.cli}`,
            state.readInvite ? `Read-only browser link: ${state.readInvite}` : '',
            '',
            'Ctrl-C stops the hub; the space and its artifacts stay in ' + state.dataDir + ' for next time.',
          ]
            .filter((l, i, all) => l !== '' || all[i - 1] !== '')
            .join('\n'),
        );
      }
      onShutdown(state.close, { log: (line) => console.error(`baton up: ${line}`) });
      // Keep running until a signal arrives.
      await new Promise<never>(() => {});
      return;
    }

    case 'handoff': {
      const repo = path.resolve(values.repo ?? '.');
      let note = values.message ?? '';
      if (rest[0] === '-') {
        const chunks: Buffer[] = [];
        for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
        note = Buffer.concat(chunks).toString('utf8');
      } else if (rest[0]) {
        const noteFile = path.resolve(rest[0]);
        try {
          note = await readFile(noteFile, 'utf8');
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`Note file not found: ${noteFile}`);
          throw err;
        }
      }
      const fromSession = values['from-session'];
      if (!fromSession && (values['to-user'] || values.prompts || values['no-prompt'])) throw new Error('--to-user, --prompts and --no-prompt go with --from-session.');
      if (values.prompts && values['no-prompt']) throw new Error('--prompts and --no-prompt contradict each other: prompts are left out unless you pass --prompts.');
      if (!fromSession && !note.trim()) throw new Error('Write what the next agent should know: -m "..." or a note file (- reads stdin), or add --from-session.');
      const captured = await captureCodeState(repo);
      // No hub set up (or --local): the handoff stays in this repository, no daemon needed.
      const local = await localMode();
      // Otherwise reach the hub before reading the session and asking for a yes, so a hub that is
      // not running is found before the sender reviews a brief that cannot be sent.
      const c = local ? undefined : await client();
      await c?.space();
      const ident = c ? c.cfg : await localIdentity();
      let brief;
      let to = values.to;
      if (fromSession) {
        const root = [captured.root ?? repo, repo];
        const { rec, agent: sourceAgent, id: sessionId, modified, fromBundle } = await sessionForHandoff(repo, root, fromSession);
        // The receiving agent: --to, or by default the other of Claude Code and Codex (from Cursor, Gemini CLI, OpenCode, Copilot CLI, Cline, Aider, Roo Code, Kilo Code, Zed, Copilot Chat in VS Code, Goose, Continue, Qwen Code, Crush, Kimi CLI, Codebuff, Codewhale, Freehand, Forge, OpenHands, Mistral Vibe, Amazon Q Developer CLI, Deep Code CLI, MiMo Code, oh-my-pi, pi, jcode, Janus, Reasonix, Qoder CLI, Qoder CLI CN, Factory Droid CLI or Devin CLI: Codex; from Open Interpreter, a fork of Codex: Claude Code).
        const target = values.to ?? defaultHandoffTarget(sourceAgent);
        // Published as the agent whose session this is (alice/claude-code), unless --agent or the config names one.
        if (!values.agent && ident.agent === 'cli') ident.agent = sourceAgent;
        const briefRoot = fromBundle ? [repo, ...(rec.cwd ? [rec.cwd] : [])] : root;
        brief = buildBrief(rec, { root: briefRoot, prompts: values.prompts === true, target, uncommitted: captured.state.files });
        to = values['to-user'] ? `${values['to-user']}/${target}` : target;
        // The sender sees exactly what leaves this machine before it is published. The time is the
        // session's own (from its record), the same the brief states; else when its file was last written.
        const ran = sessionSpan(brief) || `last written ${new Date(modified).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
        const preview = [`Brief from your ${AGENT_LABEL[sourceAgent]} session ${sessionId.slice(0, 8)} (${ran}${fromBundle ? ', from an imported bundle' : ''}), for ${to}:`, '', renderBriefSection(brief).replace(/^<!--.*?-->\n/, '')].join('\n');
        console.error(preview);
        if (!values.yes) {
          if (!process.stdin.isTTY || rest[0] === '-') {
            // No terminal to answer in: keep the brief where the sender can read it (inside .git, so
            // never committed or sent), for when standard error is not shown.
            const review = path.join(path.dirname(await localDir(repo)), 'review.md');
            await mkdir(path.dirname(review), { recursive: true });
            await writeFile(review, `${preview.trimEnd()}\n`);
            throw new Error(
              `Nothing ${local ? 'handed off' : 'published'}. The brief is above and in ${shortPath(review)} (inside .git: never committed or sent). Read it, then run again with --yes to ${local ? 'hand it off' : 'publish it'}${brief.prompts_omitted ? ' (add --prompts to send your first and latest prompt too)' : ' (drop --prompts to leave your prompts out)'}.`,
            );
          }
          const rl = createInterface({ input: process.stdin, output: process.stderr });
          const answer = (await rl.question(`${local ? 'Hand off' : 'Publish'} this brief${brief.prompts_omitted ? '' : ' (it includes your prompts)'} with the code? [y/N] `)).trim().toLowerCase();
          rl.close();
          if (answer !== 'y' && answer !== 'yes') throw new Error(`Nothing ${local ? 'handed off' : 'published'}.`);
        }
      }
      const name = values.name ?? `handoff/${captured.state.branch === 'HEAD' ? path.basename(repo) : captured.state.branch}`;
      const content = renderHandoff({ name, note, captured, brief });
      const message = values.message ?? (note.trim().split('\n')[0].slice(0, 200) || (brief ? `${AGENT_LABEL[brief.agent]} session brief and code, for ${brief.target}` : undefined));
      const s = captured.state;
      const codeLine = `  code: ${s.branch} at ${s.head.slice(0, 12)}, starts from ${s.base.slice(0, 12)}${s.base_ref ? ` (${s.base_ref})` : c ? ' (not on a remote: the receiver needs this commit)' : ''}, ${s.commits} unpushed commit(s), ${s.files.length} uncommitted file(s)`;
      const briefText = brief ? briefLine(brief) : '';
      if (!c) {
        const { handoff, dir } = await saveLocal(captured.root ?? repo, { name, content, from: { user: ident.user, agent: ident.agent, machine: ident.machine }, to, message, tree: s.tree, branch: s.branch });
        show(
          { handoff, dir, code_state: s, ...(brief ? { brief } : {}) },
          [
            `Handed off, in this repository (no hub): ${localLine(handoff)}`,
            `  kept in ${shortPath(dir)}: inside .git, so never committed or pushed; every worktree of this repository sees it`,
            codeLine,
            s.skipped.length ? `  left out (names suggest secrets): ${s.skipped.join(', ')}` : '',
            briefText,
            `  the next agent runs, in this folder or a worktree of this repository:  baton resume`,
            `    (or, connected once with \`baton mcp-config\`, it calls baton_resume with this folder as repo)`,
            `    (the newest waiting handoff; \`baton resume ${name}\` names this one, \`baton resume --list\` lists them)`,
            `  for a teammate or another machine: set up a hub (\`baton up\`, or \`baton join <invite>\`) and hand off again`,
          ]
            .filter(Boolean)
            .join('\n'),
        );
        return;
      }
      const res = await c.publish({
        name,
        content,
        to,
        message,
        tags: [...(values.tag ?? []), 'handoff', ...(brief ? ['session'] : [])],
      });
      show(
        { artifact: res.artifact, code_state: s, ...(brief ? { brief } : {}) },
        [
          `${res.unchanged ? 'Unchanged (identical to the latest version)' : 'Handed off'}: ${artifactLine(res.artifact)}`,
          codeLine,
          s.skipped.length ? `  left out (names suggest secrets): ${s.skipped.join(', ')}` : '',
          briefText,
          `  the receiver runs: baton resume ${name}${brief ? `   (their agent can call baton_resume)` : ''}`,
          `  on this machine, in this same folder too: nothing is rebuilt, the receiving agent just gets the brief`,
        ]
          .filter(Boolean)
          .join('\n'),
      );
      return;
    }

    case 'diff': {
      // Both sides are looked up as `handoff --from-session` looks a session up: newest, an agent's
      // newest, an id or id prefix, or a transcript's path, across every agent Baton reads.
      const repo = path.resolve(values.repo ?? '.');
      const wantA = rest[0];
      const wantB = rest[1];
      if (!wantA || !wantB) throw new Error('Compare two sessions: baton diff <sessionA> <sessionB> (ids, transcript paths, an agent name or latest). [--repo DIR] [--json]');
      const sessions = await findSessions(repo);
      const sa = await pickSession(sessions, wantA, repo);
      const sb = await pickSession(sessions, wantB, repo);
      for (const [agent, why] of Object.entries(sessions.unreadableBy ?? {})) if (agent !== sa.agent && agent !== sb.agent) console.error(`warning: ${why}`);
      const [ra, rb] = [await readSession(sa), await readSession(sb)];
      const diff = buildDiff(ra, rb, { aRoot: [sa.cwd ?? repo, repo], bRoot: [sb.cwd ?? repo, repo] });
      show(diff, renderDiff(diff));
      return;
    }

    case 'search': {
      // Every session of this folder, across every agent Baton reads (found as `handoff --from-session`
      // finds them); only the brief's own fields are searched: prompts, file paths and commands.
      const repo = path.resolve(values.repo ?? '.');
      const query = rest.join(' ').trim();
      if (!query) throw new Error('What to search for: baton search <query> [--agent A] [--repo DIR] [--limit N] [--json]');
      const agent = values.agent === undefined ? undefined : searchAgent(values.agent);
      let limit: number | undefined;
      if (values.limit !== undefined) {
        if (!/^\d+$/.test(values.limit) || Number(values.limit) < 1) throw new Error('--limit must be a positive whole number.');
        limit = Number(values.limit);
      }
      const sessions = await findSessions(repo);
      for (const [name, why] of Object.entries(sessions.unreadableBy ?? {})) if (agent === undefined || name === agent) console.error(`warning: ${why}`);
      if (agent === undefined && sessions.unreadable) console.error(`warning: ${sessions.unreadable}`);
      const inputs: SearchSession[] = [];
      for (const s of sessions) {
        if (agent && s.agent !== agent) continue;
        try {
          const record = await readSession(s);
          inputs.push({ record, root: [s.cwd ?? repo, repo], modified: s.modified });
        } catch (err) {
          console.error(`warning: could not read ${AGENT_LABEL[s.agent]} session ${s.id.slice(0, 8)}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const result = searchSessions(inputs, query, { agent, limit });
      show(result, renderSearch(result));
      return;
    }

    case 'timeline': {
      // This folder's sessions, oldest first, across every agent Baton reads (found as `handoff
      // --from-session` finds them), with the handoffs and bundles the repository keeps for them.
      const repo = path.resolve(values.repo ?? '.');
      const agent = values.agent === undefined ? undefined : searchAgent(values.agent);
      const days = daysFlag();
      const { inputs, marks } = await readFolderSessions(repo, agent);
      const entries = buildTimeline(inputs, { agent, days, now: Date.now(), ...marks });
      show(entries, renderTimeline(entries, { agent, days }));
      return;
    }

    case 'stats': {
      // Per-agent totals for this folder's sessions, read exactly as `baton timeline` reads them
      // (every agent Baton reads, plus sessions kept only as bundles here): counts and times only.
      const repo = path.resolve(values.repo ?? '.');
      const agent = values.agent === undefined ? undefined : searchAgent(values.agent);
      const days = daysFlag();
      const { inputs } = await readFolderSessions(repo, agent);
      const stats = buildStats(inputs, { agent, days, now: Date.now() });
      show(stats, renderStats(stats));
      return;
    }

    case 'digest': {
      // What happened in this folder over the last N days (default 7), read from the same local
      // store and sessions `baton timeline` and `baton stats` read. Read-only; --md FILE writes the
      // same text as a Markdown file and --html FILE writes one self-contained HTML page.
      const repo = path.resolve(values.repo ?? '.');
      const days = daysFlag() ?? DIGEST_DEFAULT_DAYS;
      const report = await runDigest(repo, { days, space: values.space });
      const text = renderDigest(report);
      if (values.md !== undefined) {
        const file = path.resolve(values.md);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, `${text}\n`);
      }
      if (values.html !== undefined) {
        const file = path.resolve(values.html);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, renderDigestHtml(report, { folder: path.basename(repo) }));
      }
      show(report, text);
      return;
    }

    case 'board': {
      // The handoffs in this repository's local store as a board by state (waiting, picked up,
      // sent), newest first in each column. Read-only; masked as in the brief.
      const repo = path.resolve(values.repo ?? '.');
      const report = await runBoard(repo, { space: values.space });
      show(report, renderBoard(report, { width: process.stdout.isTTY ? process.stdout.columns : undefined }));
      return;
    }

    case 'resume': {
          if (values.format !== undefined && !(BRIEF_FORMATS as readonly string[]).includes(values.format)) throw new Error('--format must be codex, open-interpreter, claude-code, cursor, gemini, opencode, copilot, cline, aider, roo, kilo, zed, vscode, goose, continue, qwen, crush, kimi, codebuff, codewhale, freehand, forge, openhands, vibe, amazon-q, deepcode, mimocode, omp, pi, jcode, janus, reasonix, qoder, qodercn, droid or devin.');
      const version = versionFlag();
      const repoDir = path.resolve(values.repo ?? '.');
      if (values.list) {
        const all = await listLocal(repoDir);
        show({ handoffs: all }, all.length ? all.map(localLine).join('\n') : 'No handoff in this repository yet. In the folder the other agent worked in: baton handoff --from-session');
        return;
      }
      // A hub needs a name; with none (or no hub set up, or --local) the handoff is this repository's.
      if (!rest[0] && values.hub && !values.local) need(rest[0], 'handoff name or id');
      // Always ask localMode(): `--hub X --local` is a contradiction whether or not a name is given.
      const local = await localMode();
      if (!rest[0] || local) {
        const me = await localIdentity();
        const r = await resumeLocal(repoDir, {
          ref: rest[0],
          version,
          branch: values.branch,
          format: values.format as BriefFormat | undefined,
          me,
          agentNamed: Boolean(values.agent),
        });
        const [first, ...more] = resumeSummary(`${r.handoff.name} v${r.handoff.version}`, r.from, r.result, r.captured.state.tree);
        const rule = r.brief ? await writeFor(r.format, repoDir, r.text) : undefined;
        show(
          { handoff: r.handoff, resume: r.result, ...(r.brief ? { brief: r.brief } : {}), ...(rule?.file ? { rule: rule.file } : {}) },
          [
            first!,
            ...more.map((l) => `  ${l}`),
            ...r.result.warnings.map((w) => `  warning: ${w}`),
            `  Pickup recorded as ${whoLabel(r.me)} in this repository (no hub), so ${r.from} sees it in \`baton resume --list\`.`,
            ...(rule ? [`  ${rule.line}`] : []),
            ...(r.brief && r.format ? [briefNextStep(r.format)].filter((l): l is string => Boolean(l)).map((l) => `  ${l}`) : []),
            '',
            r.text,
          ].join('\n'),
        );
        return;
      }
      const ref = rest[0]!;
      const c = await client();
      const a = await c.fetchRef(ref, version, { content: true, max_bytes: 16 * 1024 * 1024 });
      const captured = a.text && a.content ? parseHandoff(a.content) : null;
      if (!captured) throw new Error(`${a.name} v${a.version} carries no code state (it was not made with \`baton handoff\`). Use \`baton pull\` to read it.`);
      const brief = parseBrief(a.content!);
      // Picked up as the agent running this, or the one the handoff was for (alice/claude-code), not alice/cli.
      if (!values.agent && c.cfg.agent === 'cli') c.cfg.agent = receivingAgent({ user: c.cfg.user, to: a.to, target: brief?.target });
      const branch = values.branch ?? `baton/${a.name.replace(/^handoff\//, '').replace(/[^\w./-]+/g, '-')}`;
      const result = await resumeHandoff(path.resolve(values.repo ?? '.'), captured, branch, { fallbackCommitter: fallbackCommitter(c.identity) });
      const acked = await c.ack(a.id, resumeAckNote(result));
      const sent = handoffNote(a.content!);
      // The brief is written for the agent picking it up when that is known, as baton_resume does.
      const me = c.cfg.agent;
      const format: BriefFormat = (values.format as BriefFormat | undefined) ?? formatFor(knownAgent(me) ? me : brief?.target);
      const [first, ...more] = resumeSummary(`${a.name} v${a.version}`, whoLabel(a.author), result, captured.state.tree);
      const text = brief ? formatBrief(brief, format, { from: whoLabel(a.author), note: sent, branch: result.branch, matches: result.matches, in_place: result.in_place }).trimEnd() : '';
      const rule = brief ? await writeFor(format, path.resolve(values.repo ?? '.'), text) : undefined;
      show(
        { artifact: acked, resume: result, ...(brief ? { brief } : {}), ...(rule?.file ? { rule: rule.file } : {}) },
        [
          first!,
          ...more.map((l) => `  ${l}`),
          ...result.warnings.map((w) => `  warning: ${w}`),
          `  Acknowledged as ${whoLabel(c.identity)}, so ${whoLabel(a.author)} sees the pickup.`,
          ...(rule ? [`  ${rule.line}`] : []),
          ...(brief ? [briefNextStep(format)].filter((l): l is string => Boolean(l)).map((l) => `  ${l}`) : []),
          '',
          ...(brief ? [text] : ['The note:', '', sent]),
        ].join('\n'),
      );
      return;
    }

    case 'export': {
      const out = need(values.out, '--out <file.baton.json> (where to write the bundle)');
      const repoDir = path.resolve(values.repo ?? '.');
      const wanted = rest[0] ?? 'latest';
      const sessions = await findSessions([repoDir]);
      const session = await pickSession(sessions, wanted, repoDir);
      for (const [agent, why] of Object.entries(sessions.unreadableBy ?? {})) if (agent !== session.agent) console.error(`warning: ${why}`);
      const rec = await readSession(session);
      const bundle = makeBundle(rec, { cwd: repoDir });
      const file = path.resolve(out);
      await mkdir(path.dirname(file), { recursive: true });
      const text = serializeBundle(bundle);
      await writeFile(file, text);
      const s = bundleSummary(bundle);
      const bytes = Buffer.byteLength(text, 'utf8');
      show({ bundle: s, file, bytes }, [
        `Exported ${s.agent_label} session ${s.id.slice(0, 8)} to ${file} (${humanSize(bytes)}, bundle format v${s.version}, checksum ${s.checksum.slice(0, 12)}…):`,
        `  ${s.prompts} prompt(s), ${s.plan} plan step(s), ${s.files} file(s), ${s.commands} command(s), ${s.questions} open question(s); ${s.masked} secret(s) masked${s.truncated ? '; shortened to fit' : ''}`,
        '  reasoning, tool outputs and file contents are not in the bundle',
        `  on the other machine: baton import ${path.basename(file)}   (or: baton brief --from-bundle ${path.basename(file)} --agent codex)`,
      ].join('\n'));
      return;
    }

    case 'export-handoff': {
      // One local handoff from this repository's store as one portable JSON file to send over chat:
      // the record, the markdown content (masked as in the brief and the report) and a sha256
      // checksum. Read-only; --out writes the file, otherwise stdout is the file JSON itself.
      // --md FILE or --html FILE writes the same export as a readable document instead (with the
      // export JSON embedded, so `baton import` reads the document back the same way).
      const version = versionFlag();
      const repoDir = path.resolve(values.repo ?? '.');
      const targets: ('out' | 'md' | 'html')[] = (['out', 'md', 'html'] as const).filter((k) => values[k] !== undefined);
      if (targets.length > 1) throw new Error('Give one of --out FILE, --md FILE or --html FILE, not more than one.');
      const target = targets[0];
      if (target === 'out' && values.out === '') throw new Error('--out must name a file: baton export-handoff [name] --out FILE.');
      if (target === 'md' && values.md === '') throw new Error('--md must name a file: baton export-handoff [name] --md FILE.');
      if (target === 'html' && values.html === '') throw new Error('--html must name a file: baton export-handoff [name] --html FILE.');
      const exp = await runExportHandoff(repoDir, { ...(rest[0] !== undefined ? { ref: rest[0] } : {}), ...(version !== undefined ? { version } : {}) });
      if (target === undefined) {
        // The file JSON itself on stdout, so `baton export-handoff > handoff.json` writes the same file.
        console.log(JSON.stringify(exp, null, 2));
        return;
      }
      const format = target === 'out' ? 'json' : target;
      const text = format === 'json' ? serializeHandoffExport(exp) : format === 'md' ? renderHandoffMarkdown(exp) : renderHandoffHtml(exp);
      const file = path.resolve(format === 'json' ? values.out! : format === 'md' ? values.md! : values.html!);
      await writeOutFile(file, text, format === 'html' ? 'the HTML handoff document' : format === 'md' ? 'the Markdown handoff document' : 'the handoff export');
      if (values.json) {
        console.log(JSON.stringify(exp, null, 2));
        return;
      }
      console.log(renderExportHandoff(exp, { file, bytes: Buffer.byteLength(text, 'utf8'), format }));
      return;
    }

    case 'import': {
      const file = rest[0];
      if (!file) throw new Error('Missing file: baton import <file.baton.json|handoff-export.json> [--repo DIR].');
      const repoDir = path.resolve(values.repo ?? '.');
      const source = path.resolve(file);
      // A handoff export (from `baton export-handoff`) is validated the same way and added to this
      // repository's local handoff store (.git/baton/handoffs), where `baton resume` finds it.
      // A readable handoff document names its kind near the top; when it is cut off before that
      // (or is only a note), its `.md` / `.html` extension still routes it to the handoff export
      // reader, whose error says what a readable export looks like.
      const readableExt = /\.(md|html?)$/i.test(source);
      if ((await looksLikeHandoffExport(source)) || readableExt) {
        // `readHandoffExportFile` holds a plain JSON export to 2 MB and a readable .md / .html
        // document to 16 MB before reading it; parsing the file here skipped that check.
        const exp = await readHandoffExportFile(source);
        const { dir, file: stored, already } = await importHandoffExport(repoDir, exp);
        const h = exp.record;
        show(
          { handoff: h, export: exp, file: stored, dir, already, source },
          [
            `${already ? 'Already imported' : 'Imported'} handoff ${h.name} v${h.version} (${h.id}, from ${h.from.user}/${h.from.agent}@${h.from.machine}; ${exp.masked} secret(s) masked):`,
            `  kept in ${shortPath(dir)} (inside .git: never committed)`,
            `  resume it in the same repository:  baton resume ${/\s/.test(h.name) ? JSON.stringify(h.name) : h.name}   (\`baton resume --list\` lists them)`,
            '  it carries the sender\'s code state: resuming needs a clone of that repository with the commits it starts from',
          ].join('\n'),
        );
        return;
      }
      const bundle = await readBundleFile(source);
      const { file: stored, already } = await importBundle(repoDir, bundle);
      const s = bundleSummary(bundle);
      show({ bundle: s, file: stored, already, source }, [
        `${already ? 'Already imported' : 'Imported'} ${s.agent_label} session ${s.id.slice(0, 8)} (${s.prompts} prompt(s), ${s.plan} plan step(s), ${s.files} file(s), ${s.commands} command(s), ${s.questions} open question(s)):`,
        `  kept in ${shortPath(stored)} (inside .git: never committed)`,
        `  build a brief for an agent:  baton brief --from-bundle ${file} --agent codex`,
        `  or hand it off with this repository's code:  baton handoff --from-session ${s.id.slice(0, 8)} --to codex`,
      ].join('\n'));
      return;
    }

    case 'verify': {
      // Read-only: checks the bundle and says what it holds; never imports it or writes a file.
      const file = rest[0];
      if (!file) throw new Error('Missing bundle file: baton verify <file.baton.json> [--json].');
      const resolved = path.resolve(file);
      const result = await verifyBundleFile(resolved);
      if (values.json) {
        console.log(JSON.stringify(result, null, 2));
        if (!result.ok) process.exitCode = 1;
        return;
      }
      if (!result.ok) {
        for (const error of result.errors) console.error(`baton: ${error}`);
        process.exitCode = 1;
        return;
      }
      console.log(renderVerify(result.summary!, { file: shortPath(resolved) }));
      return;
    }

    case 'lint': {
      // Read-only: is this handoff good enough for another agent to pick up? Checks the content
      // (summary, next steps, files or code state, test state, prompts or context) and the
      // record's required fields; never writes, imports or picks anything up.
      const repo = path.resolve(values.repo ?? '.');
      const report = await runLint(repo, { files: rest, space: values.space });
      show(report, renderLint(report));
      if (!report.ok) process.exitCode = 1;
      return;
    }

    case 'todo': {
      // Read-only: every open next step across the handoffs still waiting in this repository's store
      // (.git/baton/handoffs): the brief's plan steps not completed and the note's next-steps lines.
      const repo = path.resolve(values.repo ?? '.');
      const result = await runTodo(repo, { all: Boolean(values.all), space: values.space });
      show(result.report, renderTodo(result));
      return;
    }

    case 'templates': {
      // Read-only: the built-in handoff-note templates (no hub, repository or filesystem needed).
      if (rest.length > 0) {
        throw new Error('baton templates takes no arguments; to print one template run `baton template <name>`.');
      }
      const summaries = templateSummaries();
      show({ templates: summaries, total: summaries.length }, renderTemplateList());
      return;
    }

    case 'template': {
      // Print one handoff-note template to fill in, or write it as a starter note file (--out FILE).
      const wanted = rest[0];
      if (!wanted) throw new Error('Which template: baton template <name> (baton templates lists them).');
      if (rest.length > 1) throw new Error('baton template takes one name (baton templates lists them).');
      const t = requireTemplate(wanted);
      if (values.force && values.out === undefined) throw new Error('-f / --force goes with --out FILE.');
      if (values.out === undefined) {
        show(t, t.body.trimEnd());
        return;
      }
      if (values.out === '') throw new Error('--out needs a file path, e.g. --out note.md.');
      const file = path.resolve(values.out);
      // A folder (with or without -f) or a path under a file is named as such, not left to raw EISDIR / EEXIST.
      const outIssue = await outFileIssue(file, 'the template');
      if (outIssue) throw new Error(outIssue);
      if (existsSync(file) && !values.force) throw new Error(`${file} already exists. Pass -f to replace it.`);
      await writeOutFile(file, t.body, 'the template');
      const bytes = Buffer.byteLength(t.body, 'utf8');
      show(
        { ...t, file },
        [
          `Wrote the ${t.name} template to ${file} (${bytes} bytes).`,
          `Fill in the [bracketed] prompts, then hand it off: baton handoff ${file}`,
        ].join('\n'),
      );
      return;
    }

    case 'gc': {
      // Clean up old handoffs and imported sessions in this repository's local store (.git/baton).
      // Dry-run by default; --apply deletes only those local files (never the hub or other machines).
      const repo = path.resolve(values.repo ?? '.');
      let days = GC_DEFAULT_DAYS;
      if (values.days !== undefined) {
        if (!/^\d+$/.test(values.days) || !Number.isFinite(Number(values.days))) throw new Error('--days must be a whole number of days (0 or more).');
        days = Number(values.days);
      }
      const report = await runGc(repo, { days, space: values.space, apply: Boolean(values.apply) });
      show(report, renderGc(report));
      return;
    }

    case 'pin':
    case 'unpin': {
      // Pin (or unpin) local handoffs and imported sessions in this repository's local store so
      // baton gc keeps them. Writes only .git/baton/pins.json; an unknown ref writes nothing.
      const repo = path.resolve(values.repo ?? '.');
      const report = await runPin(repo, rest, { action: cmd === 'pin' ? 'pin' : 'unpin', space: values.space });
      show(report, renderPin(report));
      return;
    }

    case 'compare-bundles': {
      // Read-only: read and validate both bundles the way `baton verify` does, then list what
      // differs between their session records. Export metadata (created_at, masked, truncated,
      // checksum) is not compared; nothing is imported or written.
      const wantA = rest[0];
      const wantB = rest[1];
      if (!wantA || !wantB) throw new Error('Compare two bundles: baton compare-bundles <a.baton.json> <b.baton.json> [--json]');
      const bundleA = await readCompareFile(path.resolve(wantA));
      const bundleB = await readCompareFile(path.resolve(wantB));
      const comparison = compareBundles(bundleA, bundleB, { a: wantA, b: wantB });
      show(comparison, renderCompareBundles(comparison));
      return;
    }

    case 'bundles': {
      // Read-only: the *.baton.json files at the top of the folder and one level down (skipping
      // node_modules and .git), each checked the way `baton verify` checks one, newest first.
      // With --tag, only bundles carrying every named tag. Never imports a bundle or writes a file.
      noPositionals('bundles', rest);
      const repo = path.resolve(values.repo ?? '.');
      const report = await inspectBundles(repo, { tags: values.tag });
      show(report.bundles, renderBundles(report));
      return;
    }

    case 'tag': {
      // Put local tags on one bundle's own JSON (outside its checksum); the bundle must verify.
      const ref = rest[0];
      const tags = rest.slice(1);
      if (!ref || tags.length === 0) throw new Error('Tag bundles: baton tag <bundle> <tag> [<tag>...] [--repo DIR] [--json]');
      const res = await tagBundle(path.resolve(values.repo ?? '.'), ref, tags);
      show(res, renderBundleTag(res));
      return;
    }

    case 'untag': {
      // Take tags off one bundle; every named tag must be on it, or nothing is changed.
      const ref = rest[0];
      const tags = rest.slice(1);
      if (!ref || tags.length === 0) throw new Error('Untag bundles: baton untag <bundle> <tag> [<tag>...] [--repo DIR] [--json]');
      const res = await untagBundle(path.resolve(values.repo ?? '.'), ref, tags);
      show(res, renderBundleUntag(res));
      return;
    }

    case 'tags': {
      // Read-only: one bundle's tags, or every tag across the folder's bundles (the bundles scan).
      const repo = path.resolve(values.repo ?? '.');
      if (rest.length > 1) throw new Error('List bundle tags: baton tags [<bundle>] [--repo DIR] [--json]');
      if (rest[0] !== undefined) {
        const res = await readBundleTags(repo, rest[0]);
        show(res, renderBundleTagsOne(res));
      } else {
        const res = await collectBundleTags(repo);
        show(res, renderBundleTags(res));
      }
      return;
    }

    case 'brief': {
      const from = values['from-bundle'];
      if (!from) throw new Error('baton brief needs --from-bundle <file.baton.json> (write one with `baton export <session> --out FILE`).');
      const target = need(values.agent, '--agent <target> (the agent the brief is for, e.g. codex or claude-code)');
      const repoDir = path.resolve(values.repo ?? '.');
      const bundle = await readBundleFile(path.resolve(from));
      const rec = bundleToRecord(bundle, { root: repoDir });
      const roots = [repoDir, ...(rec.cwd && path.resolve(rec.cwd) !== repoDir ? [rec.cwd] : [])];
      const brief = buildBrief(rec, { root: roots, prompts: values.prompts === true, target });
      const format = formatFor(target);
      const text = formatBrief(brief, format, { from: 'a handoff bundle' }).trimEnd();
      const rule = values.write ? await writeFor(format, repoDir, text) : undefined;
      show(
        { bundle: bundleSummary(bundle), brief, format, text, ...(rule?.file ? { rule: rule.file } : {}) },
        [...(rule ? [rule.line, ''] : []), text].join('\n'),
      );
      return;
    }

    case 'report': {
      // The brief turned the right way up for a person: Markdown to stdout, or one self-contained
      // HTML file; a session picked the way handoff/export pick it, or a bundle file.
      const wanted = rest[0];
      if (!wanted) throw new Error('Which session or bundle: baton report <session-id|latest|AGENT|bundle.baton.json> [--repo DIR] [--html FILE | --md FILE] [--json]');
      if (values.html !== undefined && values.md !== undefined) throw new Error('Give one of --html FILE or --md FILE, not both.');
      const repoDir = path.resolve(values.repo ?? '.');
      const { rec, roots } = await reportSource(repoDir, wanted);
      const brief = buildBrief(rec, { root: roots, prompts: values['no-prompt'] !== true });
      const report = buildReport(brief);
      const writeTo = async (format: 'html' | 'md'): Promise<void> => {
        const file = path.resolve(format === 'html' ? values.html! : values.md!);
        const text = format === 'html' ? renderReportHtml(report) : renderReportMarkdown(report);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, text);
        const bytes = Buffer.byteLength(text, 'utf8');
        const kind = format === 'html' ? 'self-contained HTML' : 'Markdown';
        show(
          { report, format, file, bytes },
          [`Report written to ${file} (${humanSize(bytes)}, ${kind}):`, `  ${report.title}`, ...(format === 'html' ? ['  Open it in a browser, or print it from there.'] : [])].join('\n'),
        );
      };
      if (values.html !== undefined) return writeTo('html');
      if (values.md !== undefined) return writeTo('md');
      show(report, renderReportMarkdown(report));
      return;
    }

    case 'archive': {
      const action = rest[0];
      if (action === 'export') {
        // Every live artifact version of the configured space as one JSON file: metadata plus each
        // distinct content blob. Read-only on the hub; --out writes the file, else stdout is the archive.
        noPositionals('archive export', rest.slice(1), '; use --out FILE to choose where the archive is written');
        // Check where it would go before asking the hub for the space.
        const outFile = values.out !== undefined ? path.resolve(values.out) : undefined;
        const outIssue = outFile !== undefined ? await outFileIssue(outFile, 'the space archive') : undefined;
        if (outIssue) throw new Error(outIssue);
        const c = await client();
        const archive = await runSpaceArchive(c);
        const text = serializeSpaceArchive(archive);
        if (outFile === undefined) {
          console.log(JSON.stringify(archive, null, 2));
          return;
        }
        await writeOutFile(outFile, text, 'the space archive');
        if (values.json) {
          console.log(JSON.stringify(archive, null, 2));
          return;
        }
        console.log(renderArchiveExport(archive, { file: outFile, bytes: Buffer.byteLength(text, 'utf8') }));
        return;
      }
      if (action === 'import') {
        // Validate the whole archive first, then restore its versions into the configured space;
        // a version already there unchanged is skipped, so a second import is a no-op.
        if (rest.length > 2) {
          throw new Error(`baton archive import takes one archive file (got ${rest.length - 1}: ${quotedArgs(rest.slice(1))}). Run \`baton --help\` for usage.`);
        }
        const file = rest[1];
        if (!file) throw new Error('Missing archive file: baton archive import <FILE> [--hub URL] [--token T] [--json].');
        const archive = await readSpaceArchiveFile(path.resolve(file));
        const c = await client();
        const result = await importSpaceArchive(c, archive);
        show(result, renderArchiveImport(result, archive));
        return;
      }
      throw new Error('Usage: baton archive export [--out FILE] [--json] | baton archive import <FILE> [--json]. Run `baton --help` for details.');
    }

    case 'init': {
      const cfg = await loadConfig({ hub: values.hub });
      const made = await HubClient.createSpace(cfg.hub, values.name ?? rest[0] ?? 'my space', process.env.BATON_ADMIN_TOKEN, undefined, pinFlag() ?? cfg.pin);
      const file = await writeConfigFile({ hub: cfg.hub, token: made.token, ...givenIdentity() });
      show(
        made,
        [
          `Created space "${made.space.name}" (${made.space.id}) on ${cfg.hub}`,
          `Saved as your default space in ${file}`,
          '',
          'Invite teammates and other machines (this link grants write access, treat it like a password):',
          `  ${made.invite_url}`,
          'Read-only invite:',
          `  ${made.read_invite_url}`,
          '',
          'On another machine: baton join <invite-url>',
          'Connect your agent on this machine:  baton mcp-config --client claude-code --write   (or claude-desktop, codex, open-interpreter, cursor, vscode, gemini, opencode, copilot, cline, roo, kilo, zed, continue, goose, qwen, crush, kimi, codebuff, codewhale, freehand, forge, openhands, vibe, amazon-q, deepcode, mimocode, omp, pi, jcode, janus, reasonix, qoder, qodercn, droid, devin, dsh)',
          ...(isLoopbackUrl(made.invite_url)
            ? ['', 'Note: this link names a loopback address, so it only works on this machine. To invite another machine, run `baton up` (hub on the LAN) or set BATON_PUBLIC_URL on the hub.']
            : []),
        ].join('\n'),
      );
      return;
    }

    case 'join': {
      const invite = parseInvite(need(rest[0], 'invite URL'));
      if (!invite) throw new Error('That does not look like a Baton invite link (expected https://hub.example/#t=...).');
      const hub = values.hub ?? invite.hub;
      const pin = pinFlag();
      // Verify before saving, so a bad link (or a certificate that is not the pinned one) never replaces a working config.
      const s = await new HubClient({ ...(await client({ hub, token: invite.token })).cfg, pin }).space();
      // The pin is saved with the hub, or cleared when this hub has none.
      const file = await writeConfigFile({ hub, token: invite.token, pin, ...givenIdentity() });
      // The first minute on the second machine: what is already waiting, and the command for it.
      let waiting: { artifacts: ArtifactMeta[]; total: number; code: Record<string, CodeState> } | undefined;
      try {
        const c = await client({ hub, token: invite.token });
        const found = await waitingFor(c, 5);
        // For a handoff that carries code: which repository and branch, read from its header,
        // so the person knows what to clone before `baton resume`.
        const code: Record<string, CodeState> = {};
        await Promise.all(
          found.artifacts
            .filter((a) => a.tags.includes('handoff'))
            .map(async (a) => {
              const d = await c.get(a.id, { content: true, max_bytes: 64 * 1024 }).catch(() => undefined);
              const state = d?.content ? parseHandoff(d.content)?.state : undefined;
              if (state) code[a.id] = state;
            }),
        );
        waiting = { ...found, code };
      } catch {
        waiting = undefined; // read-only or an older hub: joining still worked
      }
      show({ ...s, ...(waiting ? { inbox: waiting } : {}) }, [
        `Joined space "${s.space.name}" (${s.space.id}) on ${hub} as ${whoLabel(s.you)}, access: ${s.role}${pin ? ', certificate pinned' : ''}`,
        `Saved to ${file}`,
        ...joinNextSteps(waiting),
      ].join('\n'));
      return;
    }

    case 'doctor': {
      // Read-only health check of this setup: config, hub, pin, repository handoffs and identity.
      const report = await runDoctor({
        repo: values.repo,
        hub: values.hub,
        token: values.token,
        pin: values.pin,
        user: values.user,
        agent: values.agent,
        machine: values.machine,
      });
      show(report, renderDoctor(report));
      if (!report.ok) process.exitCode = 1;
      return;
    }

    case 'status': {
      // One screen: where am I? Read-only: never writes, imports, publishes or acknowledges. With
      // a hub set up it is asked in one round (the space, the inbox and the open-handoff listing),
      // each request cut off after 2 s; when there is no hub or it does not answer, the handoffs
      // waiting are the repository's. The folder is read while the hub is asked, so a slow hub
      // does not add to the local work.
      const repo = path.resolve(values.repo ?? '.');
      const c = await client();
      const cfg = c.cfg;
      const localP = localStatus(repo);
      const configuredP = hubConfigured({ hub: values.hub, token: values.token });
      const noConfigP = hasBatonConfig({ hub: values.hub, token: values.token, user: values.user, agent: values.agent, machine: values.machine, pin: values.pin });
      let hub: { address: string | null; reachable: boolean } = { address: null, reachable: false };
      let space: string | null = null;
      let hubInbox: StatusInbox | null = null;
      if (await configuredP) {
        hub = { address: cfg.hub, reachable: false };
        const probed = await hubStatus(c, STATUS_LIMITS.hubTimeoutMs);
        hub.reachable = probed.reachable;
        space = probed.space;
        hubInbox = probed.inbox;
      }
      const [local, noConfig] = await Promise.all([localP, noConfigP.then((has) => !has)]);
      const report = buildStatus({
        whoami: { user: cfg.user, agent: cfg.agent, machine: cfg.machine, space },
        hub,
        inbox: hubInbox ?? local.repoInbox,
        repoHandoffs: local.repoHandoffs,
        bundles: local.bundles,
        latestSession: local.latestSession,
      });
      show(report, renderStatus(report, { inboxFrom: hubInbox ? 'hub' : 'repository', noConfig }));
      return;
    }

    case 'whoami': {
      const s = await (await client()).space();
      const members = s.members.slice(0, 30).map((m) => `  ${whoLabel(m.who)}  last seen ${m.last_seen}  published ${m.published}`);
      show(
        s,
        [
          `Space "${s.space.name}" (${s.space.id}) on ${s.hub}, access: ${s.role}`,
          `You are ${whoLabel(s.you)}`,
          `${s.stats.artifacts} artifact(s), ${s.stats.versions} version(s), ${humanSize(s.stats.bytes)}; ${s.stats.users} user(s), ${s.stats.agents} agent(s), ${s.stats.machines} machine(s)`,
          members.length > 0 ? `Members:\n${members.join('\n')}` : 'No members yet.',
        ].join('\n'),
      );
      return;
    }

    case 'mcp-config': {
      const entry = fileURLToPath(new URL('./mcp.js', import.meta.url));
      const target = values.client ?? 'claude-code';
      if (!isClient(target)) {
        throw new Error(`Unknown --client "${target}". Use claude-code, claude-desktop, codex, open-interpreter, cursor, vscode, gemini, opencode, copilot, cline, roo, kilo, zed, continue, goose, qwen, crush, kimi, codebuff, codewhale, freehand, forge, openhands, vibe, amazon-q, deepcode, mimocode, omp, pi, jcode, janus, reasonix, qoder, qodercn, droid, devin or dsh.`);
      }
      // The agent label defaults to the client, so handoffs can be addressed to it by name.
      const agent = values.agent ?? target;
      if (values['vscode-file'] !== undefined) {
        if (values['vscode-file'] !== 'root' && values['vscode-file'] !== 'vscode') throw new Error("--vscode-file needs root (the project's .mcp.json) or vscode (.vscode/mcp.json, the default).");
        if (target !== 'vscode') throw new Error('--vscode-file is for --client vscode only.');
        if (!values.write && !values.remove) throw new Error('--vscode-file goes with --write or --remove.');
      }
      if (values.editor !== undefined) {
        if (!(CLINE_EDITORS as readonly string[]).includes(values.editor)) throw new Error("--editor needs shared (the file Cline 4.x, its CLI and JetBrains share), code, insiders, vscodium, cursor or windsurf (Cline 3.x's file in that editor).");
        if (target !== 'cline' && target !== 'roo') throw new Error('--editor is for --client cline or roo only (roo with --global).');
        if (target === 'roo' && values.editor === 'shared') throw new Error("--editor shared is Cline's own file; Roo Code's is in an editor's storage: code, insiders, vscodium, cursor or windsurf.");
        if (target === 'roo' && !values.global) throw new Error("--editor picks the editor of Roo Code's user file: use it with --global (the project's .roo/mcp.json has none).");
        if (!values.write && !values.remove) throw new Error('--editor goes with --write or --remove.');
      }
      if (values.write || values.remove) {
        if (values.write && values.remove) throw new Error('--write adds the baton entry and --remove takes it out: give one of them.');
        if (values.remote) throw new Error('--write and --remove set up the local server (stdio); --remote only prints a snippet for a remote gateway. Drop one.');
        // The server a client starts reads the default config file (it gets no BATON_CONFIG).
        const defaultConfig = path.join(os.homedir(), '.baton', 'config.json');
        process.exitCode = await runConnect({
          action: values.write ? 'write' : 'remove',
          client: target,
          yes: values.yes === true,
          global: values.global === true,
          ...(values['vscode-file'] ? { vscodeFile: values['vscode-file'] as 'root' | 'vscode' } : {}),
          ...(values.editor ? { editor: values.editor as ClineEditor } : {}),
          input: {
            mcp: entry,
            agent,
            node: nodeCommand(process.execPath, process.env, process.platform),
            nodeAbsolute: process.execPath,
            project: process.cwd(),
            platform: process.platform,
          },
          home: os.homedir(),
          env: process.env,
          confirm: process.stdin.isTTY && process.stdout.isTTY ? askYesNo : null,
          out: (text) => process.stdout.write(text),
          claude: realClaude,
          self: selfCommand(),
          configFile: defaultConfig,
        });
        if (path.resolve(configPath()) !== path.resolve(defaultConfig) && values.write && process.exitCode === 0) {
          console.error(`Note: BATON_CONFIG is set here (${configPath()}), but ${CLIENT_NAMES[target]} starts the server without it, so the server reads ${defaultConfig} unless you add BATON_CONFIG to the entry's env.`);
        }
        return;
      }
      if (values.global) throw new Error('--global goes with --write or --remove.');
      if (values.remote) {
        let remote: URL | undefined;
        try {
          remote = new URL(values.remote);
        } catch {
          remote = undefined;
        }
        if (!remote || (remote.protocol !== 'http:' && remote.protocol !== 'https:')) {
          throw new Error(`--remote needs the gateway's URL, like https://hub.example/mcp (got "${values.remote}").`);
        }
        const cfg = await loadConfig({ user: values.user, machine: values.machine });
        // The token is referenced as an environment variable, never written into the snippet.
        const headers = {
          Authorization: 'Bearer ${BATON_TOKEN}',
          'X-Baton-User': encodeURIComponent(cfg.user),
          'X-Baton-Agent': encodeURIComponent(agent),
          'X-Baton-Machine': encodeURIComponent(cfg.machine),
        };
        console.log(JSON.stringify({ mcpServers: { baton: { type: 'http', url: values.remote, headers } } }, null, 2));
        return;
      }
      // No secrets here: the MCP server reads the token from the config file written by init/join.
      const args = [entry, '--agent', agent];
      // The snippet goes to stdout; where to put it goes to stderr, so the output can be piped into a file.
      if (target === 'codex' || target === 'open-interpreter') {
        console.log(`[mcp_servers.baton]\ncommand = "node"\nargs = ${JSON.stringify(args)}`);
        console.error(
          target === 'codex'
            ? 'Add this to ~/.codex/config.toml'
            : 'Add this to ~/.openinterpreter/config.toml ($INTERPRETER_HOME/config.toml when set; Open Interpreter ignores CODEX_HOME)',
        );
      } else if (target === 'vscode') {
        console.log(JSON.stringify({ servers: { baton: { type: 'stdio', command: 'node', args } } }, null, 2));
        console.error('Save this as .vscode/mcp.json in your workspace (or merge it into the existing file)');
      } else if (target === 'claude-desktop') {
        // Claude Desktop starts servers without the shell's PATH: this Node by its absolute path.
        console.log(JSON.stringify({ mcpServers: { baton: { command: process.execPath, args } } }, null, 2));
        const file = configFile('claude-desktop', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Merge this into ${file} (Claude > Settings > Developer > Edit Config), then quit Claude Desktop fully and reopen it; or run this again with --write`);
      } else if (target === 'opencode') {
        // OpenCode's 1.x form, which 2.x also reads (connect.ts); this Node by its absolute path, as for Cursor.
        console.log(JSON.stringify({ mcp: { baton: entryFor('opencode', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        const file = configFile('opencode', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Merge this into ${file} (or opencode.jsonc), or ~/.config/opencode/opencode.json for all projects; or run this again with --write [--global]. OpenCode's terminal does not draw Baton's gallery: the tools answer in text.`);
      } else if (target === 'copilot') {
        console.log(JSON.stringify({ mcpServers: { baton: entryFor('copilot', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        console.error(`Merge this into "mcpServers" in ${configFile('copilot', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env })} ($COPILOT_HOME/mcp-config.json when set); or run this again with --write. Copilot CLI is a terminal: it does not draw Baton's gallery, the tools answer in text.`);
      } else if (target === 'cline') {
        // Cline's extension host may not see the shell's PATH: this Node by its absolute path. The token is never in the entry.
        console.log(JSON.stringify({ mcpServers: { baton: entryFor('cline', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        const file = configFile('cline', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env, editor: 'shared' });
        console.error(`Merge this into "mcpServers" in ${file} (the file Cline 4.x reads; Cline 3.x reads ${clineShownFile(process.platform)}: --write --editor code picks that one); or run this again with --write. Cline's chat does not draw Baton's gallery: the tools answer in text.`);
      } else if (target === 'roo') {
        // Roo Code's extension host may not see the shell's PATH: this Node by its absolute path. The token is never in the entry.
        console.log(JSON.stringify({ mcpServers: { baton: entryFor('roo', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        const file = configFile('roo', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Merge this into "mcpServers" in ${file} (or mcp_settings.json in Roo's storage for every project: run this again with --write --global); or run this again with --write. Roo Code's chat does not draw Baton's gallery: the tools answer in text.`);
      } else if (target === 'kilo') {
        // Kilo Code is OpenCode's fork: its config is OpenCode's (key mcp, one command array). The token is never in the entry.
        console.log(JSON.stringify({ mcp: { baton: entryFor('kilo', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        const file = configFile('kilo', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Merge this into "mcp" in ${file} (or .kilo/kilo.jsonc), or ~/.config/kilo/kilo.json for all projects; or run this again with --write [--global]. Kilo Code does not draw Baton's gallery: the tools answer in text.`);
      } else if (target === 'zed') {
        // Zed's `context_servers`: the flat entry, this Node by its absolute path (Zed may not see the shell's PATH). The token is never in the entry.
        console.log(JSON.stringify({ context_servers: { baton: entryFor('zed', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        const file = configFile('zed', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Merge this into "context_servers" in ${file} (or ${zedShownFile(process.platform)} for every project: run this again with --write --global); or run this again with --write. Zed starts a project's server only in a trusted worktree. Zed does not draw Baton's gallery: the tools answer in text.`);
      } else if (target === 'continue') {
        // Baton's own Continue block file, whole; this Node by its absolute path (the extension host may not see the shell's PATH). The token is never in it.
        process.stdout.write(continueYaml(entryFor('continue', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform })));
        const file = configFile('continue', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Save this as ${file} (or ${continueShownFile(process.platform)} for every project: run this again with --write --global); or run this again with --write. Use Agent mode. The cn command line reads ~/.continue/config.yaml instead: put the same mcpServers entry there. Continue's chat renders MCP Apps views, so Baton's gallery should draw there (not run yet).`);
      } else if (target === 'goose') {
        // Goose's stdio extension under `extensions:`; this Node by its absolute path (Goose Desktop may not see the shell's PATH). The token is never in it.
        const lines = gooseEntryLines(entryFor('goose', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }));
        console.log(['extensions:', ...lines.map((line) => `  ${line}`)].join('\n'));
        const file = configFile('goose', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Add the baton entry under "extensions:" in ${file} (${gooseShownFile(process.platform)}; $GOOSE_PATH_ROOT/config when set), one file for every project; or run this again with --write (run goose configure once first). Goose Desktop renders MCP Apps views, so Baton's gallery should draw there (not run yet); the Goose CLI answers in text.`);
      } else if (target === 'qwen') {
        // Gemini CLI's shape, in Qwen Code's settings.json. The token is never in the entry.
        console.log(JSON.stringify({ mcpServers: { baton: entryFor('qwen', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        const file = configFile('qwen', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Merge this into "mcpServers" in ${file} ($QWEN_HOME/settings.json when set), or run: qwen mcp add --scope user baton node -- ${args.join(' ')}; or run this again with --write. Qwen Code connects servers only in a folder you trust. Its terminal answers in text.`);
      } else if (target === 'crush') {
        // Crush's global crush.json: key "mcp", entries { type, command, args }. The token is never in the entry.
        console.log(JSON.stringify({ mcp: { baton: entryFor('crush', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        const file = configFile('crush', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Merge this into "mcp" in ${file} ($CRUSH_GLOBAL_CONFIG/crush.json when set; plain JSON), or add to your crushrc: mcp add baton --command node${args.map((a) => ` --args '${a.replaceAll("'", "'\\''")}'`).join('')}; or run this again with --write. Crush answers in text: the gallery is a link.`);
      } else if (target === 'kimi') {
        // Kimi CLI's one MCP file, <share>/mcp.json: key "mcpServers", entries { command, args } (as `kimi mcp add` writes them).
        console.log(JSON.stringify({ mcpServers: { baton: entryFor('kimi', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        const file = configFile('kimi', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Merge this into "mcpServers" in ${file} ($KIMI_SHARE_DIR/mcp.json when set; plain JSON), or run: kimi mcp add --transport stdio baton -- node ${args.join(' ')}; or run this again with --write. Kimi CLI answers in text: the gallery is a link.`);
      } else if (target === 'vibe') {
        // Mistral Vibe's [[mcp_servers]] entry in <VIBE_HOME>/config.toml: name, transport "stdio", command, args.
        console.log(['[[mcp_servers]]', 'name = "baton"', 'transport = "stdio"', 'command = "node"', `args = ${JSON.stringify(args)}`].join('\n'));
        const file = configFile('vibe', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Add this [[mcp_servers]] entry to ${file} ($VIBE_HOME/config.toml when set), or run this again with --write. Mistral Vibe answers in text: the gallery is a link.`);
      } else if (target === 'codebuff') {
        // Codebuff's user MCP file, ~/.agents/mcp.json: key "mcpServers", entries { command, args }; plain JSON.
        console.log(JSON.stringify({ mcpServers: { baton: entryFor('codebuff', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        const file = configFile('codebuff', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Merge this into "mcpServers" in ${file} (the user .agents folder, read for every project; plain JSON), or run this again with --write. A project .agents/mcp.json also works once the folder is trusted (CODEBUFF_TRUST_AGENT_DIRS=1). Codebuff answers in text: the gallery is a link.`);
      } else if (target === 'codewhale') {
        // Codewhale's one MCP file: key "servers" (or "mcpServers" in a file that uses that spelling; one key, never both).
        console.log(JSON.stringify({ servers: { baton: entryFor('codewhale', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        const file = configFile('codewhale', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Merge this into "servers" in ${file} ($CODEWHALE_HOME/mcp.json or $CODEWHALE_MCP_CONFIG when set; "mcpServers" is also read, use only one of the two keys), or run this again with --write. Codewhale Desktop and codewhale web render MCP Apps views, so Baton's gallery should draw there; the terminal answers in text.`);
      } else if (target === 'freehand') {
        // Freehand's one config file, <home>/config.json: key "mcp_servers", entries { command, args, env? } (as `freehand mcp add` writes them).
        console.log(JSON.stringify({ mcp_servers: { baton: entryFor('freehand', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        const file = configFile('freehand', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Merge this into "mcp_servers" in ${file} ($FREEHAND_HOME/config.json when set; plain JSON), or run: freehand mcp add baton -- node ${args.join(' ')}; or run this again with --write. Freehand answers in text: the gallery is a link.`);
      } else if (target === 'forge') {
        // Forge's user-scope MCP file, <base>/.mcp.json: key "mcpServers", entries { command, args } (McpStdioServer, plain JSON).
        console.log(JSON.stringify({ mcpServers: { baton: entryFor('forge', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        const file = configFile('forge', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Merge this into "mcpServers" in ${file} ($FORGE_CONFIG/.mcp.json when set; plain JSON), or run: forge mcp import '{"mcpServers":{"baton":{"command":"node","args":${JSON.stringify(args)}}}}' --scope user; or run this again with --write. Forge answers in text: the gallery is a link.`);
      } else if (target === 'openhands') {
        // The OpenHands CLI's one MCP file, <persistence>/mcp.json: key "mcpServers", entries { command, args }.
        console.log(JSON.stringify({ mcpServers: { baton: entryFor('openhands', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        const file = configFile('openhands', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Merge this into "mcpServers" in ${file} ($OPENHANDS_PERSISTENCE_DIR/mcp.json when set; plain JSON), or run: openhands mcp add baton --transport stdio node -- ${args.join(' ')}; or run this again with --write. OpenHands answers in text: the gallery is a link.`);
      } else if (target === 'amazon-q') {
        // Amazon Q's global mcp.json: key "mcpServers", entries { command, args } (the shape `q mcp add` writes).
        console.log(JSON.stringify({ mcpServers: { baton: entryFor('amazon-q', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        const file = configFile('amazon-q', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Merge this into "mcpServers" in ${file} (Amazon Q's global MCP config; plain JSON), or run: q mcp add --name baton --command node${args.map((a) => ` --args '${a.replaceAll("'", "'\\''")}'`).join('')}; or run this again with --write. Amazon Q answers in text: the gallery is a link.`);
      } else if (target === 'deepcode') {
        // Deep Code CLI's user settings.json: key "mcpServers", entries { command, args, env? }; plain JSON. The token is never in the entry.
        console.log(JSON.stringify({ mcpServers: { baton: entryFor('deepcode', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        const file = configFile('deepcode', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Merge this into "mcpServers" in ${file} (plain JSON), or run this again with --write. Deep Code CLI answers in text: the gallery is a link.`);
      } else if (target === 'mimocode') {
        // MiMo Code is OpenCode's fork: key "mcp", OpenCode's 1.x entry (one command array, switched on).
        console.log(JSON.stringify({ mcp: { baton: entryFor('mimocode', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        const file = configFile('mimocode', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Merge this into "mcp" in ${file} (or another mimocode.jsonc / mimocode.json, at the top or in .mimocode/), or ~/.config/mimocode/mimocode.jsonc for all projects ($MIMOCODE_HOME/config/mimocode.jsonc when MIMOCODE_HOME is set); or run this again with --write [--global]. MiMo Code's terminal answers in text: the gallery is a link.`);
      } else if (target === 'omp') {
        // oh-my-pi's user MCP file, ~/.omp/agent/mcp.json: key "mcpServers", entries { type: "stdio", command, args }. The token is never in the entry.
        console.log(JSON.stringify({ mcpServers: { baton: entryFor('omp', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        const file = configFile('omp', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Merge this into "mcpServers" in ${file} ($PI_CODING_AGENT_DIR/mcp.json when set, a profile's agent folder, $PI_CONFIG_DIR/mcp.json under it; plain JSON), or run this again with --write. oh-my-pi answers in text: the gallery is a link.`);
      } else if (target === 'pi') {
        // pi's mcp.json: key "mcpServers", entries { command, args }, plain JSON (read with JSON.parse); the project's .pi/mcp.json only in a trusted project.
        console.log(JSON.stringify({ mcpServers: { baton: entryFor('pi', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        const file = configFile('pi', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Merge this into "mcpServers" in ${file} (the project's .pi/mcp.json, read only in a project you trust; ~/.pi/agent/mcp.json or $PI_CODING_AGENT_DIR/mcp.json for every project: run this again with --write --global), or run: pi mcp add baton -- node ${args.join(' ')} (add -l for the project file); or run this again with --write. pi does not draw MCP Apps views: the tools answer in text, and the gallery is a link.`);
      } else if (target === 'jcode') {
        // jcode's mcp.json: key "mcpServers", entries { command, args }, plain JSON (McpConfig::load_for_dir); the project's .jcode/mcp.json, or --global the home's mcp.json ($JCODE_HOME/mcp.json).
        console.log(JSON.stringify({ mcpServers: { baton: entryFor('jcode', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        const file = configFile('jcode', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Merge this into "mcpServers" (or "servers", if the file has it) in ${file} (the project's .jcode/mcp.json, read when jcode runs in this folder; ~/.jcode/mcp.json or $JCODE_HOME/mcp.json for every project: run this again with --write --global), or run this again with --write. jcode does not draw MCP Apps views: the tools answer in text, and the gallery is a link.`);
      } else if (target === 'dsh') {
        // DeepSeek Harness home patch layer: an `insert` of one @deepseek-ai/dsh-mcp-client row (packages/mcp/mcp-client/README.md).
        console.log(dshEntryLines({ command: process.execPath, args }).join('\n'));
        const file = configFile('dsh', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Add this - insert: entry to the top-level list in ${file} ($DSH_HOME/cordis.patch.yml, applied over every dsh profile), or run this again with --write. Core dsh answers in text: the gallery is a link.`);
      } else if (target === 'janus') {
        // Janus's mcp.json (the pi engine under config folder .janus): key "mcpServers", entries { command, args }, plain JSON; the project's .janus/mcp.json only in a trusted project, --global the agent dir's mcp.json.
        console.log(JSON.stringify({ mcpServers: { baton: entryFor('janus', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform }) } }, null, 2));
        const file = configFile('janus', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.error(`Merge this into "mcpServers" in ${file} (the project's .janus/mcp.json, read only in a project you trust; ~/.janus/agent/mcp.json, $JANUS_CODING_AGENT_DIR/mcp.json or $JANUS_HOME/agent/mcp.json for every project: run this again with --write --global), or run this again with --write. Janus does not draw MCP Apps views: the tools answer in text, and the gallery is a link.`);
      } else if (target === 'reasonix') {
        // Reasonix: the project's .mcp.json (Claude Code's file, key "mcpServers", read at the repository root), or with --global a [[plugins]] entry in the home's config.toml.
        const e = entryFor('reasonix', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform });
        const file = configFile('reasonix', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        if (values.global) {
          console.log(['[[plugins]]', 'name = "baton"', `command = ${JSON.stringify(e.command)}`, `args = ${JSON.stringify(e.args)}`].join('\n'));
          console.error(`Add this [[plugins]] entry to ${file} (Reasonix's home config.toml, $REASONIX_HOME/config.toml when set; a server declared there starts by default), or run this again with --write --global.`);
        } else {
          console.log(JSON.stringify({ mcpServers: { baton: e } }, null, 2));
          console.error(`Merge this into "mcpServers" in ${file} (the repository root's .mcp.json, read by Reasonix and Claude Code; Reasonix starts a repository-declared server only once you approve it: run \`reasonix mcp enable baton\` in this folder), or run this again with --write. Reasonix does not draw MCP Apps views: the tools answer in text, and the gallery is a link.`);
        }
      } else if (target === 'qoder') {
        // Qoder CLI: settings.json under the Qoder home (key "mcpServers", entries { command, args }), read for every project; the project's .qoder/settings.local.json (its `qoder mcp add` default scope) for one project.
        const e = entryFor('qoder', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform });
        const file = configFile('qoder', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        if (values.global) {
          console.log(JSON.stringify({ mcpServers: { baton: e } }, null, 2));
          console.error(`Merge this into "mcpServers" in ${file} (Qoder CLI's user settings.json under $QODER_CONFIG_DIR, else ~/.qoder; read for every project), or run this again with --write --global. Qoder CLI does not draw MCP Apps views: the tools answer in text, and the gallery is a link.`);
        } else {
          console.log(JSON.stringify({ mcpServers: { baton: e } }, null, 2));
          console.error(`Merge this into "mcpServers" in ${file} (the project's .qoder/settings.local.json, the default scope of \`qoder mcp add\`; loaded only in a folder you trust; ~/.qoder/settings.json for every project: run this again with --write --global), or run this again with --write. Qoder CLI does not draw MCP Apps views: the tools answer in text, and the gallery is a link.`);
        }
      } else if (target === 'devin') {
        // Devin CLI: the project's .devin/mcp_config.local.json (gitignored; the default scope of `devin mcp add`; key "mcpServers", { command, args }; JSONC, comments and trailing commas allowed); --global the user mcp_config.json under the Devin config folder (~/.config/devin, %APPDATA%\\devin on Windows).
        const e = entryFor('devin', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform });
        const file = configFile('devin', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.log(JSON.stringify({ mcpServers: { baton: e } }, null, 2));
        console.error(
          values.global
            ? `Merge this into "mcpServers" in ${file} (Devin CLI's user mcp_config.json, read for every project), or run this again with --write --global. Devin CLI does not draw MCP Apps views: the tools answer in text, and the gallery is a link.`
            : `Merge this into "mcpServers" in ${file} (the project's .devin/mcp_config.local.json, gitignored, the default scope of \`devin mcp add\`; ~/.config/devin/mcp_config.json for every project: run this again with --write --global), or run this again with --write. Devin CLI does not draw MCP Apps views: the tools answer in text, and the gallery is a link.`,
        );
      } else if (target === 'qodercn') {
        // Qoder CLI CN: settings.json under the Qoder CLI CN home (~/.qoder-cn; key "mcpServers", entries { command, args }), read for every project; the project's .qoder/settings.local.json (its `qoderclicn mcp add` default scope; the CN build's project config folder is still .qoder) for one project.
        const e = entryFor('qodercn', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform });
        const file = configFile('qodercn', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        if (values.global) {
          console.log(JSON.stringify({ mcpServers: { baton: e } }, null, 2));
          console.error(`Merge this into "mcpServers" in ${file} (Qoder CLI CN's user settings.json under $QODERCN_CONFIG_DIR, else $QODERCN_CLI_HOME or ~/.qoder-cn; read for every project), or run this again with --write --global. Qoder CLI CN does not draw MCP Apps views: the tools answer in text, and the gallery is a link.`);
        } else {
          console.log(JSON.stringify({ mcpServers: { baton: e } }, null, 2));
          console.error(`Merge this into "mcpServers" in ${file} (the project's .qoder/settings.local.json, the default scope of \`qoderclicn mcp add\`; Qoder CLI CN keeps its project configuration in .qoder, as Qoder CLI does; loaded only in a folder you trust; ~/.qoder-cn/settings.json for every project: run this again with --write --global), or run this again with --write. Qoder CLI CN does not draw MCP Apps views: the tools answer in text, and the gallery is a link.`);
        }
      } else if (target === 'droid') {
        // Factory Droid CLI: the project's .factory/mcp.json (key "mcpServers", { command, args }; JSONC, comments and trailing commas allowed); --global the user mcp.json under the Factory home (~/.factory, $FACTORY_HOME_OVERRIDE).
        const e = entryFor('droid', { mcp: entry, agent, node: 'node', nodeAbsolute: process.execPath, project: process.cwd(), platform: process.platform });
        const file = configFile('droid', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env });
        console.log(JSON.stringify({ mcpServers: { baton: e } }, null, 2));
        console.error(
          values.global
            ? `Merge this into "mcpServers" in ${file} (Factory Droid CLI's user mcp.json under $FACTORY_HOME_OVERRIDE, else ~/.factory; read for every project), or run this again with --write --global. Factory Droid CLI does not draw MCP Apps views: the tools answer in text, and the gallery is a link.`
            : `Merge this into "mcpServers" in ${file} (the project's .factory/mcp.json, read when droid runs in this folder; ~/.factory/mcp.json or $FACTORY_HOME_OVERRIDE/mcp.json for every project: run this again with --write --global), or run this again with --write. Factory Droid CLI does not draw MCP Apps views: the tools answer in text, and the gallery is a link.`,
        );
      } else if (target === 'gemini') {
        console.log(JSON.stringify({ mcpServers: { baton: { command: 'node', args } } }, null, 2));
        console.error(`Merge this into ${configFile('gemini', { platform: process.platform, project: process.cwd() }, { home: os.homedir(), env: process.env })}; or run this again with --write`);
      } else {
        console.log(JSON.stringify({ mcpServers: { baton: { command: 'node', args } } }, null, 2));
        console.error(
          target === 'cursor'
            ? 'Save this as .cursor/mcp.json in your project, or ~/.cursor/mcp.json for all projects'
            : `Save this as .mcp.json in your project, or run: claude mcp add baton -- node ${args.join(' ')}`,
        );
      }
      return;
    }

    case 'push': {
      const file = path.resolve(need(rest[0], 'file to push'));
      const c = await client();
      const data = await readUpload(file, c);
      const text = isText(data);
      const res = await c.publish({
        name: values.name ?? path.basename(file),
        content: text ? data.toString('utf8') : undefined,
        content_base64: text ? undefined : data.toString('base64'),
        to: values.to,
        message: values.message,
        tags: values.tag,
      });
      show(res, `${res.unchanged ? 'Unchanged (identical to the latest version)' : 'Published'}: ${artifactLine(res.artifact)}`);
      return;
    }

    case 'pull': {
      const version = versionFlag();
      const ref = need(rest[0], 'artifact name or id');
      if (await localMode()) {
        const a = await fetchLocal(await localRepo(), ref, version);
        if (values.out) {
          const dest = path.resolve(values.out);
          if (existsSync(dest) && !values.force) throw new Error(`${dest} already exists. Pass -f to replace it.`);
          await mkdir(path.dirname(dest), { recursive: true });
          await writeFile(dest, a.content ?? '');
          delete a.content;
          show({ artifact: a, saved_to: dest }, `Saved ${a.name} v${a.version} (${humanSize(a.size)}) to ${dest}`);
        } else if (values.json) console.log(JSON.stringify(a, null, 2));
        else process.stdout.write(a.content ?? '');
        return;
      }
      const c = await client();
      if (values.out) {
        const meta = await c.fetchRef(ref, version);
        const dest = path.resolve(values.out);
        if (existsSync(dest) && !values.force) throw new Error(`${dest} already exists. Pass -f to replace it.`);
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, await c.raw(meta.id));
        show({ artifact: meta, saved_to: dest }, `Saved ${meta.name} v${meta.version} (${humanSize(meta.size)}) to ${dest}`);
        return;
      }
      const a = await c.fetchRef(ref, version, { content: true, max_bytes: 8 * 1024 * 1024 });
      if (!a.text) throw new Error(`${a.name} is binary (${a.mime}). Use -o FILE to save it.`);
      if (values.json) console.log(JSON.stringify(a, null, 2));
      else process.stdout.write(a.content ?? '');
      return;
    }

    case 'ls': {
      const query = { q: rest.join(' ') || undefined, prefix: values.prefix, tag: values.tag?.[0], to: values.to, all_versions: values['all-versions'], limit: 100 };
      if (await localMode()) {
        const res = await listLocalArtifacts(await localRepo(), query);
        show(res, lines(res.artifacts, 'No handoff in this repository matches (no hub set up). Hand one off with `baton handoff`; for a shared space, `baton join <invite-url>` or `baton up`.'));
        return;
      }
      const res = await (await client()).list(query);
      show(res, lines(res.artifacts, 'No artifacts match.'));
      return;
    }

    case 'space-stats': {
      // Read-only: the space's stats (bundles, bytes, publishers, agents, first/last activity, top
      // file types). Through a hub: the space overview and the artifact listing. With no hub set up
      // (or --local): this repository's handoffs, the same listing `baton ls` reads.
      noPositionals('space-stats', rest);
      if (await localMode()) {
        const report = await runLocalSpaceStats(await localRepo(), { space: values.space });
        show(report, renderSpaceStats(report));
        return;
      }
      const report = await runHubSpaceStats(await client(), { space: values.space });
      show(report, renderSpaceStats(report));
      return;
    }

    case 'send': {
      // A handoff kept in this repository goes to the hub as it is: the sender's identity, the
      // addressee (unless --to changes it), the same markdown with the brief and code state.
      const version = versionFlag();
      if (values.local) throw new Error('--local keeps a handoff in this repository; `baton send` sends one to the hub. Drop --local.');
      if (!(await hubConfigured({ hub: values.hub, token: values.token }))) {
        throw new Error('No hub set up to send to. Start one (`baton up`) or join one (`baton join <invite-url>`), then run `baton send` again.');
      }
      const repoDir = path.resolve(values.repo ?? '.');
      const { handoff: h, content } = await findLocal(repoDir, rest[0], version);
      if (h.sent) throw new Error(`${h.name} v${h.version} was already sent to ${h.sent.hub} as ${h.sent.name} v${h.sent.version} (${h.sent.id}) at ${h.sent.at}.`);
      const me = await client();
      const c = new HubClient({ ...me.cfg, user: h.from.user, agent: h.from.agent, machine: h.from.machine });
      const to = values.to ?? h.to;
      const res = await c.publish({ name: h.name, content, to, message: h.message, tags: [...new Set([...(values.tag ?? []), 'handoff', ...(parseBrief(content) ? ['session'] : []), 'from-repo'])] });
      const a = res.artifact;
      const updated = await markSent(repoDir, h.id, { hub: c.cfg.hub, id: a.id, name: a.name, version: a.version, at: new Date().toISOString(), by: me.identity });
      show(
        { artifact: a, unchanged: res.unchanged, handoff: updated },
        [
          `Sent to ${c.cfg.hub}: ${artifactLine(a)}`,
          `  from this repository: ${localLine(updated)}`,
          `  the receiver runs, in their clone of this repository:  baton resume ${a.name}${to ? `   (or their ${to.split(',')[0]!.replace(/^[^/]*\//, '')} calls baton_resume)` : ''}`,
        ].join('\n'),
      );
      return;
    }

    case 'history': {
      const name = need(rest[0], 'artifact name');
      const versions = await (await client()).history(name);
      show({ versions }, lines(versions, `No artifact named "${name}".`));
      return;
    }

    case 'activity': {
      // The space's stored event log (log.jsonl) as a chronological timeline: who published,
      // acknowledged or deleted an artifact and who joined, oldest first. Read-only; masked.
      noPositionals('activity', rest);
      let limit: number | undefined;
      if (values.limit !== undefined) {
        if (!/^\d+$/.test(values.limit) || Number(values.limit) < 1) throw new Error('--limit must be a positive whole number.');
        limit = Number(values.limit);
      }
      const report = await runActivity(await client(), { limit });
      show(report, renderActivity(report));
      return;
    }

    case 'inbox': {
      const wait = waitFlag();
      const c = await client();
      const res = await c.inbox(wait);
      // A person's CLI is <user>/cli; handoffs addressed to their agents (bob/codex) are theirs too.
      let also: ArtifactMeta[] = [];
      try {
        const mine = new Set(res.artifacts.map((a) => a.id));
        also = (await waitingFor(c, 50, res)).artifacts.filter((a) => !mine.has(a.id));
      } catch {
        also = [];
      }
      show(
        also.length > 0 ? { ...res, also_for_your_agents: also } : res,
        [
          lines(res.artifacts, `Inbox is empty for ${whoLabel(res.you)}.`),
          ...(also.length > 0 ? ['', `Also for your other agents (${also.length}; \`baton resume <name>\` picks up one that carries code):`, ...also.map(artifactLine)] : []),
        ].join('\n'),
      );
      return;
    }

    case 'ack': {
      const a = await (await client()).ack(need(rest[0], 'artifact id'), rest.slice(1).join(' ') || undefined);
      show({ artifact: a }, `Acknowledged: ${artifactLine(a)}`);
      return;
    }

    case 'share': {
      const id = need(rest[0], 'artifact id');
      const c = await client();
      if (values.revoke) {
        const a = await c.unshare(id);
        show({ artifact: a }, `Public link revoked: ${artifactLine(a)}`);
        return;
      }
      const res = await c.share(id);
      show(res, `Public link (anyone with it can read this artifact): ${res.url}`);
      return;
    }

    case 'rm': {
      const res = await (await client()).remove(need(rest[0], 'artifact id'));
      show(res, `Deleted ${res.name} v${res.version} (${res.deleted}).`);
      return;
    }

    case 'watch': {
      const cfg = await loadConfig({
        hub: values.hub,
        token: values.token,
        user: values.user,
        agent: values.agent ?? 'cli',
        machine: values.machine,
        pin: pinFlag(),
      });
      if (!cfg.token) throw new Error(NO_TOKEN);
      const c = new HubClient(cfg);
      const s = await c.space();
      console.error(`Watching "${s.space.name}" on ${cfg.hub} as ${whoLabel(s.you)}. Ctrl-C to stop.`);
      console.error(`${s.stats.artifacts} artifact(s), ${s.stats.versions} version(s) so far.\n`);
      const headers: Record<string, string> = {
        authorization: `Bearer ${cfg.token}`,
        'x-baton-user': encodeURIComponent(cfg.user),
        'x-baton-agent': encodeURIComponent(cfg.agent),
        'x-baton-machine': encodeURIComponent(cfg.machine),
      };
      // Reconnect whenever the stream drops, so a laptop sleeping or a hub restart is not fatal.
      for (;;) {
        try {
          const res = await hubFetch(cfg)(`${cfg.hub}/v1/events`, { headers });
          if (!res.ok || !res.body) throw new Error(`the hub answered ${res.status}`);
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          const parser = new SseParser();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            for (const frame of parser.push(decoder.decode(value, { stream: true }))) {
              const event = frame.event;
              if (event !== 'published' && event !== 'acked' && event !== 'deleted') continue;
              try {
                const payload = JSON.parse(frame.data) as ArtifactEvent;
                const a = payload.artifact;
                if (values.json) console.log(JSON.stringify({ event, seq: payload.seq, artifact: a }));
                else {
                  const prefix = event === 'published' ? '+' : event === 'acked' ? '✓' : '-';
                  console.log(`${new Date().toLocaleTimeString()} ${prefix} ${artifactLine(a)}`);
                }
              } catch {
                // Ignore frames we cannot parse; keep the stream alive.
              }
            }
          }
        } catch (err) {
          console.error(`baton: ${err instanceof Error ? err.message : String(err)}; reconnecting in 3s`);
          await new Promise((resolve) => setTimeout(resolve, 3000));
          continue;
        }
        // A cleanly closed stream (hub restart, laptop sleep) gets a short pause, not a hot loop.
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }

    default:
      throw new Error(`Unknown command "${cmd}". Run \`baton --help\` for usage.`);
  }
}

main().catch((err: unknown) => {
  const message = err instanceof HubError ? `${err.message} (${err.code})` : err instanceof Error ? err.message : String(err);
  console.error(`baton: ${message}`);
  process.exitCode = 1;
});
