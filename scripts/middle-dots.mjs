// biome-ignore-all lint/suspicious/noTemplateCurlyInString: pieces of the code the check looks at
// The "·" between two facts ("Failed · 3s"), which guard keeps from spreading. Written once it was written everywhere: a
// page full of it reads as noise, a screen reader says it, and on a phone the line breaks in the middle of a fact.
// Two facts are set apart by place instead (docs/design-system.md §3).
//
// Both lists hold the lines that have one, whole, and an entry lets one line through. So a new one fails also where another
// went away in the same file, which a count would not see. An edit of the line fails too: that is the moment to do
// without. An entry whose line is gone may go.

/** Meant to stay: between a source and the name of something in it, a mark of a list, and text that is no interface. */
const STAYS = {
  "apps/desktop/src/components/ImageLightbox.tsx": ['<Tooltip content={t("common.close")} shortcut="Esc · ⌘W" side="bottom">'],
  "apps/desktop/src/components/VideoViewer.tsx": ['<Tooltip content={t("common.close")} shortcut="Esc · ⌘W" side="bottom">'],
  "apps/desktop/src/views/conversation/PreviewCards.tsx": ['{selected ? <Icon icon={IconCheckmark2} size={12} /> : "·"}'],
  "apps/ios/Gooko/Store/MarkdownPlainText.swift": ['.map { $0.trimmingCharacters(in: .whitespaces) }.joined(separator: " · ")'],
  "src/export/archive.ts": ["yield { name: path, modifiedAt, content: markdown(`${assistant} · ${month}`, items, transcript(assistant)) };"],
  "src/export/markdown.ts": [
    'const about = oneLine([subject, target].filter(Boolean).join(" · ")).replace(/[`*_[\\]<>\\\\]/g, "\\\\$&");',
    'return `${closing}## ${oneLine(who)}${at === undefined ? "" : ` · ${this.#options.time(at)}`}\\n\\n`;',
  ],
  "src/gooko/browsers.ts": ["return person ? `${person} · ${title}` : title;"],
  "src/gooko/launch.ts": [
    "const label = p.folders.length > 1 ? `${p.title} · ${folder.name}` : p.title;",
    "const label = p.folders.length > 1 ? `${p.title} · ${f.name}` : p.title;",
  ],
  "src/routines/dialog.ts": ['content: `Routine result: ${name} · ${clock(run.finishedAt ?? run.startedAt)}\\n\\n${run.result ?? run.summary ?? ""}`,'],
  "src/search.ts": ['return { summary: safeSlice(parts.join(" · "), 0, 400), ...(filePath ? { filePath } : {}) };'],
  "src/shared/gooko-steps.ts": ['return `${server.charAt(0).toUpperCase()}${server.slice(1)} · ${words.join(" ")}`;'],
  "src/shared/link-label.ts": [
    "if (repo) return `GitHub · ${repo[1]}/${repo[2]}#${repo[3]}`;",
    'return `${host.endsWith(".atlassian.net") ? "Jira" : "Linear"} · ${ticket.toUpperCase()}`;',
    'if (host.endsWith(".slack.com")) return `Slack · ${host.replace(/\\.slack\\.com$/, "")}`;',
    "return short ? `${host} · ${short}` : host;",
  ],
  "src/shared/markdown-text.ts": ['.join(" · ");'],
};

/** From before the rule, to go when the page is next worked on. No new ones. */
const TO_CLEAR = {
  "apps/desktop/src/components/ChatImage.tsx": ['const metaText = metaParts.length ? metaParts.join(" · ") : undefined;'],
  "apps/desktop/src/components/CommandPalette.tsx": [
    'return [state, project ? branch : projectTitle(projectId)].filter(Boolean).join(" · ") || undefined;',
    'subtitle: subParts.join(" · "),',
    "subtitle: `${roleLabel(m.role)} · ${ago(m.timestampMs)}`,",
  ],
  "apps/desktop/src/components/DecisionCard.tsx": ["·"],
  "apps/desktop/src/components/FilePreview.tsx": ['description={facts.join(" · ")}'],
  "apps/desktop/src/components/TurnProcess.tsx": [
    '? `${triggerPrefix} · ${t("chat.workedFor", { duration: formatTurnDuration(durationMs, language()) })}`',
    "label = `${triggerPrefix} · ${label}`;",
    "label = `${label} · ${t(key)}`;",
    '<span {...stylex.props(styles.detailTitleText)}>{command ? t("chat.step.command") : `${step.name} · ${t("chat.step.input")}`}</span>',
    '{[t("chat.step.calls", { count: nested.calls.length }), nested.complete ? undefined : t("chat.step.callsIncomplete")].filter(Boolean).join(" · ")}',
    '<span {...stylex.props(styles.detailTitleText)}>{[t("chat.step.output"), ...meta].join(" · ")}</span>',
    '<div {...stylex.props(styles.detailTitle, styles.detailRule, styles.detailLast)}>{meta.join(" · ")}</div>',
  ],
  "apps/desktop/src/components/VideoViewer.tsx": [
    'const meta = [state.width ? `${state.width} × ${state.height}` : undefined, source.size ? formatBytes(source.size) : undefined].filter(Boolean).join(" · ");',
  ],
  "apps/desktop/src/components/stepWords.ts": [
    'return label.risks?.length ? `${text} · ${label.risks.map((risk) => t(RISK_KEY[risk])).join(t("common.listJoin"))}` : text;',
  ],
  "apps/desktop/src/decisions.ts": [
    'facts.push({ label: labels.commitsLabel, value: `${labels.commits(update.behind)}${update.subject ? ` · ${update.subject}` : ""}` });',
  ],
  "apps/desktop/src/views/Onboarding.tsx": ['{localNote && clipLink && <span aria-hidden="true"> · </span>}'],
  "apps/desktop/src/views/ProjectSettingsView.tsx": ['{detail.folders.length > 1 ? ` · ${t("project.folderCount", { count: detail.folders.length })}` : ""}'],
  "apps/desktop/src/views/SecretsSettingsView.tsx": ['.join(" · ") || t("secrets.updatedAt", { time: ago(item.updatedAt) });', "{` · ${ago(item.createdAt)}`}"],
  "apps/desktop/src/views/conversation/ConversationStatuses.tsx": [
    'const label = clipped ? `${t("chat.extensionFailed")} · ${clipped}` : t("chat.extensionFailed");',
    'const source = [extensionPath, event].filter(Boolean).join(" · ");',
  ],
  "apps/desktop/src/views/conversation/HeaderJobsPill.tsx": [
    '? `${job.exitCode === 0 ? t("chat.resultDone") : t("chat.jobExitCode", { code: job.exitCode })} · ${elapsed}`',
    '? `${t("chat.resultStopped")} · ${elapsed}`',
    ': `${t("chat.step.failed")} · ${elapsed}`;',
    'const statusLabel = job.pendingDelivery ? `${t("chat.jobPendingDelivery")} · ${baseStatus}` : baseStatus;',
    '? `${t("chat.runningJobsActive", { count })} · ${t("chat.pendingJobsActive", { count: pendingCount })}`',
  ],
  "apps/desktop/src/views/conversation/NotesLine.tsx": [
    "return count > 1 ? `${line} · ${counted}` : line;",
    "return count > 1 ? `${line} · ${counted}` : line;",
    "return notes.length > 1 ? `${line} · ${counted}` : line;",
    "{tag && <span {...stylex.props(styles.tag)}>· {tag}</span>}",
  ],
  "apps/desktop/src/views/conversation/ReceiptChanges.tsx": ["const label = folder ? `${name} · ${folder}` : name;"],
  "apps/desktop/src/views/conversation/RoutineResultItem.tsx": ['const title = [name || t("routines.resultFrom"), time].filter(Boolean).join(" · ");'],
  "apps/desktop/src/views/conversation/UserItem.tsx": ['<span aria-hidden="true">·</span>'],
  "apps/desktop/src/views/conversation/systemTriggers.tsx": ['const meta = [statusText, job.duration].filter(Boolean).join(" · ");'],
  "apps/desktop/src/views/conversation/triggerWords.ts": [
    "return line.project ? `${said} · ${line.project}` : said;",
    'return lines.map((line) => lineWords(line, t, outcome)).join(" · ");',
  ],
  "apps/desktop/src/views/history/HistoryRows.tsx": ["{detail} · {formatMessageTime(at)}"],
  "apps/desktop/src/views/mcp/McpServerCard.tsx": ['.join(" · ");'],
  "apps/desktop/src/views/routines/RoutineDetail.tsx": [
    'const why = first.summary ? ` · ${first.summary}` : "";',
    'nextAt !== undefined && `${t(schedule.enabled && !allPaused ? "routines.nextLabel" : "routines.pausedNext")} ${when(nextAt, now)} · ${rel(nextAt, now)}`;',
  ],
  "apps/desktop/src/views/routines/RunDaysCard.tsx": [
    '{amiss > 0 && <span {...stylex.props(styles.amissWords)}> · {t("routines.unfinished", { count: amiss })}</span>}',
  ],
  "apps/desktop/src/views/session/CommitTrail.tsx": ['<span aria-hidden="true">·</span>', '<span aria-hidden="true">·</span>'],
  "apps/desktop/src/views/settings/HostSection.tsx": ['? `${t("automation.hostRemoteShort")} · ${serverHost}`'],
  "apps/desktop/src/views/tasks/NewTaskBranchControls.tsx": [
    '? `${t("new.modeLocalPlain")} · ${branches.current}`',
    '{[folder.primary && t("project.primary"), !cfg.worktree && t("new.referenceOnly")].filter(Boolean).join(" · ")}',
  ],
  "apps/desktop/src/views/tasks/NewTaskDialog.tsx": [
    'description: p.folders.length > 1 ? `${shortHome(p.path)} · ${t("project.folderCount", { count: p.folders.length })}` : shortHome(p.path),',
  ],
  "apps/desktop/src/views/tasks/TasksPage.tsx": [
    'return [scope, at > 0 ? ago(at) : undefined].filter(Boolean).join(" · ") || undefined;',
    '{!runningOpen && <span {...stylex.props(styles.runningTitles)}>{running.map((task) => task.title).join(" · ")}</span>}',
  ],
  "apps/desktop/src/views/tasks/taskReasons.ts": ['return [says, when].filter(Boolean).join(" · ");'],
  "apps/ios/Gooko/Features/Chat/ChatComposerBar.swift": ['return failed.contains(where: \\.canRetry) ? "\\(text) · \\(L10n.t("composer.tapToRetry"))" : text'],
  "apps/ios/Gooko/Features/Chat/ChatQueueDockView.swift": ['Text("·")'],
  "apps/ios/Gooko/Features/Chat/ChatStepsSheet.swift": ['title: detail.nestedCallsComplete ? count : "\\(count) · \\(L10n.t("process.callsIncomplete"))"'],
  "apps/ios/Gooko/Features/Chat/History/ChatHistoryRows.swift": ['Text("\\(detail) · \\(TaskText.time(timestampMs))")'],
  "apps/ios/Gooko/Features/Chat/List/ChatRowLayout+Process.swift": [
    'if let woke { label = "\\(woke) · \\(label)" }',
    'if !spinning, let stoppedSuffix { label += " · \\(stoppedSuffix)" }',
  ],
  "apps/ios/Gooko/Features/Chat/List/ChatRowLayout+Sender.swift": ['let label = said.isEmpty ? from : "\\(from) · \\(L10n.t("chat.ownWords"))"'],
  "apps/ios/Gooko/Features/Chat/List/ChatStepsTally.swift": [
    'let marked = [first, risks.isEmpty ? "" : "· \\(risks)"].filter { !$0.isEmpty }.joined(separator: " ")',
  ],
  "apps/ios/Gooko/Features/Tasks/TasksView.swift": ['return [says, when].filter { !$0.isEmpty }.joined(separator: " · ")'],
  "apps/ios/Gooko/Network/JobModels.swift": ['return "\\(outcome) · \\(elapsed)"'],
  "apps/ios/Gooko/Store/DecisionParser.swift": ['value: commits + (card.subject.flatMap { $0.isEmpty ? nil : " · \\($0)" } ?? "")))'],
  "apps/ios/Gooko/Store/TimelinePolicy.swift": [
    'self.turnTitle = lines.map { $0.map(\\.words).joined(separator: " · ") } ?? title',
    'self.turnNamed = (lines ?? [line]).map(\\.named).joined(separator: " · ")',
  ],
  "apps/ios/Gooko/Store/ToolStepLabel.swift": ['return "\\(text) · \\(joinedRisks)"'],
  "apps/ios/Gooko/Store/TriggerLine.swift": ['return project.map { "\\(said) · \\($0)" } ?? said'],
  "src/entry-projection.ts": [
    ".replace(MEMBER_WRAPPER_RE, (_, person: string, assistant: string) => `${person.trim()} · ${assistant.trim()}: `)",
    '.replace(MEMBER_WRAPPER_RE, (_m, person, assistant) => (count > 1 ? `**${String(person).trim()} · ${String(assistant).trim()}**\\n` : ""))',
  ],
  "src/projects/config.ts": ["const label = project.folders.length > 1 ? `${project.title} · ${folder.name}` : project.title;"],
  "src/search.ts": [
    "title: cleanLabel && cleanLabel !== cleaned ? `${ticketKey} · ${cleanLabel}` : ticketKey,",
    "title: cleanLabel && cleanLabel !== cleaned ? `${ticketKey} · ${cleanLabel}` : ticketKey,",
  ],
  "src/shared/plain-preview.ts": ['return withoutRules.replace(/^[ \\t]*\\||\\|[ \\t]*$/gm, "").replace(/(?:[ \\t]*\\|)+[ \\t]*/g, " · ");'],
  "src/shared/shell-steps.ts": [
    "const shown = cut(`ssh ${rest[at]} · ${chainText(inner)}`, 96);",
    'return plain({ verb: "search", target: where.length > 0 ? `${pattern} · ${cut(where.join(" "), 48)}` : pattern, group: "search" });',
    'return plain({ verb: "search", target: pattern ? `${cut(pattern, 48)} · ${where}` : where, group: "search" });',
    'return [first, ...risky.map((segment) => cut(segment.text, 40))].join(" · ") + (more > 0 ? ` +${more}` : "");',
  ],
  "src/shared/tool-step.ts": ["if (pattern && path) return `${firstLine(pattern, 64)} · ${shortPath(path)}`;"],
};

/** Code and words of the apps, and what the server says to them. Tests and the design page may show what they like. */
const CHECKED =
  /^(?:apps\/desktop\/(?:src(?!\/(?:designSystem|scrollLab)\/)|electron)\/.*\.tsx?|apps\/desktop\/src\/locales\/(?!glossary\.).*\.json|apps\/ios\/Gooko(?!Tests)\w*\/.*\.swift|(?:src|extensions)\/.*\.ts)$/;
/** One by itself: "···" is a menu. */
const DOT = /(?<!·)·(?!·)/;

const COMMENT = /^\s*(?:\/\/|\*|\/\*).*|\s\/\/ .*$|\/\*.*?\*\//g;

/** What is wrong with the "·" in `text` at `path`. */
export function dotProblems(path, text, lines = [...(STAYS[path] ?? []), ...(TO_CLEAR[path] ?? [])]) {
  if (!CHECKED.test(path) || !text.includes("·")) return [];
  const left = [...lines];
  return text.split("\n").flatMap((line, i) => {
    if (!DOT.test(line.replace(COMMENT, ""))) return [];
    const at = left.indexOf(line.trim());
    if (at < 0)
      return [`${path}:${i + 1}: joins two facts with "·"; leave the second out, give it a place of its own, or use words (docs/design-system.md §3)`];
    left.splice(at, 1);
    return [];
  });
}

/** The files the lists name. */
export const dotFiles = [...new Set([...Object.keys(STAYS), ...Object.keys(TO_CLEAR)])];

const SAMPLE = "src/sample.ts";
/** What the check must refuse and let through, tried on every run, so that an edit cannot leave one that never fires. */
export const dotCheckWorks =
  dotProblems(SAMPLE, 'b = [x, y].join(" · "); // both', ['a = [x, y].join(" · ");']).length === 1 &&
  dotProblems(SAMPLE, '  a = "x · y";\n  a = "x · y";', ['a = "x · y";']).length === 1 &&
  dotProblems(SAMPLE, 'menu("···"); // a · b\n  // a · b', []).length === 0;
