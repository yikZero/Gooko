// Branch tab inside SessionDetails: PR delivery summary card, CommitTrail, workspace metadata, extra dirs, and prepare.log.

import * as stylex from "@stylexjs/stylex";
import { memo, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader, CardRow } from "@/components/ui/Card";
import { FoldChevron } from "@/components/ui/Fold";
import { IconButton } from "@/components/ui/IconButton";
import { PathText } from "@/components/ui/PathText";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowRotateClockwise, IconBranch, IconCommits, IconFileText, IconFinder, IconFolderOpen, IconPullRequest } from "@/icons/central";
import { rowHoverMarker } from "@/theme/markers.stylex";
import { sharedStyles } from "@/theme/shared.styles";
import type { PrInfo } from "../../../../../src/protocol.ts";
import type { SessionInfo } from "../../../../../src/shared/rpc-results.ts";
import { type ConversationInfo, type GookoClient, useClient } from "../../client.ts";
import { CopyButton } from "../../components/CopyButton.tsx";
import { shortHome } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import type { ModelChoices } from "../../models.ts";
import { CommitTrail } from "./CommitTrail.tsx";
import { SessionPrs } from "./SessionPrs.tsx";
import { sessionStyles } from "./session.styles.ts";
import { buildSshCommand } from "./sessionInfo.ts";
import { showsPorts } from "./sessionPorts.ts";
import { runStep, STEP_LABEL, stepsLeft } from "./sessionSteps.ts";
import { prsOf } from "./shownPrs.ts";
import { TerminalLog } from "./TerminalLog.tsx";

export interface SessionBranchTabProps {
  client: GookoClient;
  info: ConversationInfo;
  workspace?: string;
  controlsDisabled: boolean;
  models: ModelChoices;
  data?: SessionInfo;
  loading: boolean;
  failed: boolean;
  onSelectWorkspace?: (workspace: string) => void;
  onRefresh: () => void;
  onSendPrompt: (text: string) => void;
  onOpenMerge: (pr: PrInfo) => void;
  onDone: () => void;
}

export const SessionBranchTab = memo(function SessionBranchTab({
  client,
  info,
  workspace,
  controlsDisabled,
  data,
  loading,
  failed,
  onSelectWorkspace,
  onRefresh,
  onSendPrompt,
  onOpenMerge,
  onDone,
}: SessionBranchTabProps) {
  const t = useT();
  const isLocal = useClient(client, () => client.isLocal);
  const serverHost = useClient(client, () => client.serverHost);
  const git = data?.git;
  const prs = prsOf(data);
  const branch = git?.branch ?? data?.branch ?? undefined;
  const activePath = data?.cwd || info.cwd;

  const [syncingBase, setSyncingBase] = useState(false);
  const [addingRepo, setAddingRepo] = useState<string | null>(null);
  const [setupLogOpen, setSetupLogOpen] = useState(info.setup !== "ready");
  const activeIdRef = useRef(info.id);
  useLayoutEffect(() => {
    activeIdRef.current = info.id;
  }, [info.id]);

  const syncBase = async () => {
    if (syncingBase || controlsDisabled || loading) return;
    const targetId = info.id;
    const syncWorkspace = data?.activeWorkspace ?? workspace;
    setSyncingBase(true);
    try {
      const res = await client.request(
        "sessions.base.sync",
        { id: targetId, ...(syncWorkspace ? { workspace: syncWorkspace } : {}), mode: "rebase" },
        undefined,
        180_000,
      );
      if (activeIdRef.current !== targetId) return;
      toast.success(res.summary);
      onRefresh();
    } catch (reason) {
      if (activeIdRef.current === targetId) {
        toast.error(reason instanceof Error ? reason.message : String(reason));
      }
    } finally {
      setSyncingBase(false);
    }
  };

  const addWorktree = async (repo: string, base?: string) => {
    if (addingRepo || info.setup !== "ready") return;
    const targetId = info.id;
    setAddingRepo(repo);
    try {
      const res = await client.request("sessions.worktrees.add", { id: targetId, repo, ...(base ? { base } : {}) }, undefined, 180_000);
      if (activeIdRef.current !== targetId) return;
      if (onSelectWorkspace && workspace !== res.workspace.path) {
        onSelectWorkspace(res.workspace.path);
      } else {
        onRefresh();
      }
    } catch (reason) {
      if (activeIdRef.current === targetId) {
        toast.error(reason instanceof Error ? reason.message : String(reason));
      }
    } finally {
      setAddingRepo(null);
    }
  };

  const trailCommits = git?.commits ?? [];

  const sshCmd = activePath && serverHost ? buildSshCommand(serverHost, activePath) : undefined;
  const openPr = stepsLeft(data, Boolean(info.doneAt)).find((step) => step.kind === "open_pr");
  const does = { onSendPrompt, onOpenMerge, onDone };

  const availableRepoSet = new Set((data?.availableRepos ?? []).map((r) => r.repo));
  // The session's own worktrees are shown in the workspace switcher, not as extra folders.
  const worktreePaths = new Set((data?.workspaces ?? []).filter((w) => w.worktree).map((w) => w.path));
  const standaloneExtraDirs = (data?.extraDirs ?? []).filter((dir) => !availableRepoSet.has(dir) && !worktreePaths.has(dir));
  const aheadCount = git?.ahead ?? 0;
  const behindCount = git?.behind ?? 0;

  return (
    <>
      {(prs.length > 0 || (git && data?.worktree)) && (
        <section {...stylex.props(sessionStyles.inspectorSection)}>
          {(prs.length === 0 || openPr) && (
            <Card xstyle={[sessionStyles.branchCard, sessionStyles.prCard]}>
              <CardHeader
                xstyle={sessionStyles.prCardEmptyHead}
                icon={<Icon icon={IconPullRequest} />}
                title={<span {...stylex.props(sessionStyles.prCardEmptyTitle)}>{(prs.length > 0 && git?.branch) || t("session.noPr")}</span>}
                description={
                  aheadCount > 0
                    ? t("session.ahead", { count: aheadCount })
                    : (git?.dirty ?? 0) > 0
                      ? t("session.uncommittedChanges", { count: git!.dirty! })
                      : undefined
                }
                action={
                  openPr && (
                    <Button size="sm" variant="secondary" disabled={controlsDisabled} onClick={() => runStep(openPr, does)}>
                      {t(STEP_LABEL.open_pr)}
                    </Button>
                  )
                }
              />
            </Card>
          )}
          <SessionPrs key={info.id} {...{ client, info, prs, controlsDisabled, onRefresh, ...does }} {...(data ? { data } : {})} />
        </section>
      )}

      {trailCommits.length > 0 && (
        <section {...stylex.props(sessionStyles.inspectorSection)}>
          <div {...stylex.props(sessionStyles.inspectorLabel)}>
            <Icon icon={IconCommits} />
            <span>{t("session.tabCommits")}</span>
            <span {...stylex.props(sessionStyles.inspectorCount)}>{trailCommits.length}</span>
          </div>
          <Card xstyle={[sessionStyles.branchCard, sessionStyles.branchCardCommits]}>
            <CommitTrail commits={trailCommits} />
          </Card>
        </section>
      )}

      <section {...stylex.props(sessionStyles.inspectorSection)}>
        <div {...stylex.props(sessionStyles.inspectorLabel)}>
          <Icon icon={IconBranch} />
          <span>{t("session.workspace")}</span>
        </div>
        {!data && loading ? (
          <Card flush>
            {/* The rows the card will have: a name on the left, its value on the right. */}
            <Loading label={t("chat.loading")}>
              {[96, 120, 140].map((w) => (
                <CardRow key={w} xstyle={sessionStyles.inspectorRow}>
                  <Skeleton width={44} height={10} line />
                  <Skeleton width={w} height={12} line />
                </CardRow>
              ))}
            </Loading>
          </Card>
        ) : (
          <Card flush>
            {branch && (
              <CardRow xstyle={[rowHoverMarker, sessionStyles.inspectorRow]}>
                <span {...stylex.props(sessionStyles.inspectorKey)}>{t("session.branch")}</span>
                <span {...stylex.props(sessionStyles.inspectorVal)}>
                  <span {...stylex.props(sharedStyles.mono, sessionStyles.inspectorValText)}>{branch}</span>
                  <span {...stylex.props(sessionStyles.inspectorValIcons)}>
                    <CopyButton value={branch} label={t("session.copyBranch")} />
                  </span>
                </span>
              </CardRow>
            )}
            {data?.base && (
              <CardRow xstyle={[rowHoverMarker, sessionStyles.inspectorRow]}>
                <span {...stylex.props(sessionStyles.inspectorKey)}>{t("session.base")}</span>
                <span {...stylex.props(sessionStyles.inspectorVal)}>
                  <span {...stylex.props(sharedStyles.mono, sessionStyles.inspectorValText)}>{data.base}</span>
                  {(aheadCount > 0 || behindCount > 0) && (
                    <span {...stylex.props(sharedStyles.mono, sessionStyles.kvDelta)}>
                      {aheadCount > 0 && <span title={t("session.ahead", { count: aheadCount })}>↑{aheadCount}</span>}
                      {behindCount > 0 && (
                        <span {...stylex.props(sessionStyles.kvDeltaBehind)} title={t("session.behind", { count: behindCount })}>
                          ↓{behindCount}
                        </span>
                      )}
                    </span>
                  )}
                  {data.worktree && (
                    <span {...stylex.props(sessionStyles.inspectorValIcons)}>
                      <Tooltip content={t("session.syncBase")} side="top">
                        <IconButton
                          icon={IconArrowRotateClockwise}
                          size="sm"
                          label={t("session.syncBase")}
                          title=""
                          loading={syncingBase}
                          disabled={controlsDisabled}
                          onClick={() => void syncBase()}
                        />
                      </Tooltip>
                    </span>
                  )}
                </span>
              </CardRow>
            )}
            <CardRow xstyle={[rowHoverMarker, sessionStyles.inspectorRow]}>
              <span {...stylex.props(sessionStyles.inspectorKey)}>{t("session.path")}</span>
              <span {...stylex.props(sessionStyles.inspectorVal)}>
                {activePath ? <PathText path={shortHome(activePath)} full={activePath} xstyle={sessionStyles.inspectorPath} /> : "—"}
                {activePath && (
                  <span {...stylex.props(sessionStyles.inspectorValIcons)}>
                    {isLocal && (
                      <Tooltip content={t("media.revealInFinder")} side="top">
                        <IconButton
                          icon={IconFinder}
                          size="sm"
                          label={t("media.revealInFinder")}
                          title=""
                          onClick={() => {
                            void client.revealInFinder(activePath).then((ok) => {
                              if (!ok) toast.error(t("media.openInAppFailed"));
                            });
                          }}
                        />
                      </Tooltip>
                    )}
                    <CopyButton value={activePath} label={t("session.copyPath")} />
                  </span>
                )}
              </span>
            </CardRow>
            {data?.port && showsPorts(data) && (
              <CardRow xstyle={[rowHoverMarker, sessionStyles.inspectorRow]}>
                <span {...stylex.props(sessionStyles.inspectorKey)}>{t("session.ports")}</span>
                <span {...stylex.props(sessionStyles.inspectorVal)} title={t("session.portsHint")}>
                  <span {...stylex.props(sharedStyles.mono, sessionStyles.inspectorValText)}>
                    {data.port}–{data.port + (data.portSpan ?? 10) - 1}
                  </span>
                  <span {...stylex.props(sessionStyles.inspectorValIcons)}>
                    <CopyButton value={String(data.port)} label={t("session.copyPort")} />
                  </span>
                </span>
              </CardRow>
            )}
            {!isLocal && sshCmd && (
              <CardRow xstyle={[rowHoverMarker, sessionStyles.inspectorRow]}>
                <span {...stylex.props(sessionStyles.inspectorKey)}>SSH</span>
                <span {...stylex.props(sessionStyles.inspectorVal)} title={sshCmd}>
                  <span {...stylex.props(sharedStyles.mono, sessionStyles.inspectorValText)}>{serverHost}</span>
                  <span {...stylex.props(sessionStyles.inspectorValIcons)}>
                    <CopyButton value={sshCmd} label={t("session.copySsh")} />
                  </span>
                </span>
              </CardRow>
            )}
            {git?.lastCommit && trailCommits.length === 0 && (
              <CardRow xstyle={[sessionStyles.inspectorRow, sessionStyles.inspectorRowTop]}>
                <span {...stylex.props(sessionStyles.inspectorKey)}>{t("session.lastCommit")}</span>
                <span {...stylex.props(sessionStyles.inspectorVal, sessionStyles.inspectorValCommit)}>
                  {git.head && <code {...stylex.props(sessionStyles.commitHashChip)}>{git.head}</code>}
                  <span {...stylex.props(sessionStyles.clamp)}>{git.lastCommit}</span>
                </span>
              </CardRow>
            )}
          </Card>
        )}
        {failed && <p {...stylex.props(sharedStyles.note, sharedStyles.noteError)}>{t("session.loadFailed")}</p>}
      </section>

      {(data?.availableRepos?.length ?? 0) > 0 && info.setup === "ready" && (
        <section {...stylex.props(sessionStyles.inspectorSection)}>
          <div {...stylex.props(sessionStyles.inspectorLabel)}>
            <Icon icon={IconBranch} />
            <span>{t("session.otherRepos")}</span>
          </div>
          <Card flush>
            {data!.availableRepos!.map((item) => (
              <CardRow key={item.repo} xstyle={sessionStyles.inspectorRow} title={item.repo}>
                <div {...stylex.props(sessionStyles.inspectorRepo)}>
                  <span {...stylex.props(sharedStyles.mono, sessionStyles.inspectorValText)}>{item.name}</span>
                  {item.base && <span {...stylex.props(sharedStyles.mono, sessionStyles.inspectorRepoBase)}>{item.base}</span>}
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  xstyle={sessionStyles.inspectorRowAction}
                  loading={addingRepo === item.repo}
                  disabled={addingRepo !== null}
                  onClick={() => void addWorktree(item.repo, item.base)}
                >
                  {t("session.addWorktree")}
                </Button>
              </CardRow>
            ))}
          </Card>
        </section>
      )}

      {standaloneExtraDirs.length > 0 && (
        <section {...stylex.props(sessionStyles.inspectorSection)}>
          <div {...stylex.props(sessionStyles.inspectorLabel)}>
            <Icon icon={IconFolderOpen} />
            <span>{t("session.extraDirs")}</span>
          </div>
          <Card flush>
            {standaloneExtraDirs.map((dir) => (
              <CardRow key={dir} xstyle={sessionStyles.inspectorRow}>
                <PathText path={shortHome(dir)} full={dir} xstyle={sessionStyles.inspectorPath} />
              </CardRow>
            ))}
          </Card>
        </section>
      )}

      {data?.setupLog && (
        <section {...stylex.props(sessionStyles.inspectorSection)}>
          <Card flush>
            <CardRow xstyle={sessionStyles.inspectorDisclosure} aria-expanded={setupLogOpen} onClick={() => setSetupLogOpen((v) => !v)}>
              <span {...stylex.props(sessionStyles.inspectorDisclosureTitle)}>
                <Icon icon={IconFileText} />
                <span>{t("session.setupLog")}</span>
                <span {...stylex.props(sharedStyles.mono, sessionStyles.inspectorMuted)}>prepare.log</span>
              </span>
              <FoldChevron open={setupLogOpen} down xstyle={sessionStyles.inspectorDisclosureChev} />
            </CardRow>
            {setupLogOpen && (
              <div {...stylex.props(sessionStyles.inspectorDisclosureBody)}>
                <TerminalLog filename="prepare.log" code={data.setupLog} />
              </div>
            )}
          </Card>
        </section>
      )}
    </>
  );
});
