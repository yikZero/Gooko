// Dedicated per-project settings orchestrator: serialized saves, section composition, agent instructions, and danger zone.

import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { Breadcrumb } from "@/components/ui/Breadcrumb";
import { Button } from "@/components/ui/Button";
import { Card, CardRow, RowText } from "@/components/ui/Card";
import { AlertDialog } from "@/components/ui/Dialog";
import { TextArea } from "@/components/ui/TextArea";
import { toast } from "@/components/ui/Toaster";
import { IconTrashCan } from "@/icons/central";
import { typography } from "@/theme/tokens.stylex";
import { settingsStyles } from "@/views/settings/settings.styles";
import { type GookoClient, useClient } from "../client.ts";
import { shortHome } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { errorText } from "../requestError.ts";
import { forgetUnsaved, useUnsaved } from "../unsaved.ts";
import { ProjectBasicGitSection } from "./project-settings/ProjectBasicGitSection.tsx";
import { ProjectEnvSection } from "./project-settings/ProjectEnvSection.tsx";
import { ProjectFolderScripts } from "./project-settings/ProjectFolderScripts.tsx";
import { ProjectScriptCard } from "./project-settings/ProjectScriptCard.tsx";
import { ProjectSecretsSection } from "./project-settings/ProjectSecretsSection.tsx";
import { LoadFailed } from "./settings/LoadFailed.tsx";
import { ProjectDetailSkeleton } from "./settings/PageSkeletons.tsx";
import { branchesQuery, settingsKeys } from "./settings/queries.ts";
import { SettingsFold } from "./settings/SettingsFold.tsx";
import { SettingsPageHeader, SettingsSectionHeader } from "./settings/SettingsHeader.tsx";

const NO_BRANCHES: readonly string[] = [];

export function ProjectSettingsView({
  client,
  projectId,
  onRemoved,
  onBack,
}: {
  client: GookoClient;
  projectId: string;
  onRemoved: () => void;
  /** Back to the list of projects */
  onBack: () => void;
}) {
  const t = useT();
  const {
    data: detail,
    error,
    isPending,
    refetch,
  } = useQuery({
    queryKey: [...settingsKeys.project, projectId],
    queryFn: () => client.request("projects.get", { id: projectId }),
  });
  // Asked beside the project itself when its main folder is already known.
  const known = useClient(client, () => client.projects.find((p) => p.id === projectId));
  const main = detail ?? known;
  const { data: found } = useQuery({ ...branchesQuery(client, projectId, main?.path ?? ""), enabled: main?.git === true });

  // What the person wrote, until it is saved; before that, what is saved shows, also when it changes elsewhere.
  const saved = detail?.instructions ?? "";
  const [draft, setDraft] = useState<string>();
  const instructions = draft ?? saved;
  const [instructionsWide, setInstructionsWide] = useState(false);
  const [savingInstructions, setSavingInstructions] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const mountedRef = useRef(true);
  const patchChainRef = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const patchProject = useCallback(
    // `quiet`: a switch, a menu or a list shows the change itself; a text saved on blur gets a "Saved".
    (patch: Record<string, unknown>, onErr?: (msg: string) => void, quiet = false): Promise<boolean> => {
      const run = async () => {
        try {
          await client.request("projects.save", { id: projectId, ...patch });
          await refetch({ throwOnError: true });
          if (mountedRef.current && !quiet) toast.success(t("settings.saved"));
          return true;
        } catch (reason) {
          const message = errorText(reason);
          // Left meanwhile, the page has no place to say it.
          if (mountedRef.current && onErr) onErr(message);
          else toast.error(message);
          return false;
        }
      };
      const next = patchChainRef.current.then(run, run);
      patchChainRef.current = next.catch(() => false);
      return next;
    },
    [client, projectId, refetch, t],
  );

  const instructionsDirty = instructions.trim() !== saved.trim();
  useUnsaved(instructionsDirty && !savingInstructions ? t("project.instructions") : undefined);

  const saveInstructions = async () => {
    if (!instructionsDirty || savingInstructions) return;
    setSavingInstructions(true);
    const ok = await patchProject({ instructions: instructions.trim() });
    // Unless they went on writing.
    if (ok) setDraft((now) => (now === instructions ? undefined : now));
    setSavingInstructions(false);
  };

  const remove = async () => {
    await client.request("projects.remove", { id: projectId });
    forgetUnsaved();
    if (mountedRef.current) onRemoved();
  };

  if (!detail) {
    return isPending ? <ProjectDetailSkeleton label={t("chat.loading")} /> : <LoadFailed error={errorText(error)} onRetry={() => void refetch()} />;
  }

  return (
    <>
      <Breadcrumb
        aria-label={t("project.breadcrumb")}
        items={[{ label: t("settings.projects"), onClick: onBack }, { label: detail.title }]}
        xstyle={styles.breadcrumb}
      />
      <SettingsPageHeader
        title={detail.title}
        description={
          <>
            {shortHome(detail.path)}
            {detail.folders.length > 1 ? ` · ${t("project.folderCount", { count: detail.folders.length })}` : ""}
          </>
        }
        descriptionXstyle={styles.pathDesc}
      />

      <ProjectBasicGitSection
        client={client}
        detail={detail}
        branches={found?.branches ?? NO_BRANCHES}
        patchProject={patchProject}
        between={
          <>
            <SettingsSectionHeader title={t("project.instructions")} description={t("project.instructionsSub")} />
            <div {...stylex.props(settingsStyles.standaloneField)}>
              <TextArea
                aria-label={t("project.instructions")}
                minRows={3}
                maxRows={14}
                expandable
                expandedRows={16}
                expanded={instructionsWide}
                onExpandedChange={setInstructionsWide}
                value={instructions}
                placeholder={t("project.instructionsPlaceholder")}
                hint={instructionsDirty ? t("settings.contextUnsaved") : t("settings.contextAutoHint")}
                onChange={(e) => setDraft(e.target.value === saved ? undefined : e.target.value)}
                onSubmitShortcut={() => void saveInstructions()}
              />
              {instructionsDirty && (
                <div {...stylex.props(settingsStyles.fieldFoot)}>
                  <Button size="sm" variant="secondary" disabled={savingInstructions} onClick={() => setDraft(undefined)}>
                    {t("project.reset")}
                  </Button>
                  <Button size="sm" loading={savingInstructions} onClick={() => void saveInstructions()}>
                    {t("settings.save")}
                  </Button>
                </div>
              )}
            </div>
            <ProjectSecretsSection client={client} projectId={projectId} />
          </>
        }
        wrapGit={(git) => (
          <SettingsFold title={t("project.advanced")} desc={detail.hasGit ? t("project.advancedSub") : t("project.advancedSubNoGit")}>
            {git}
            <ProjectEnvSection detail={detail} patchProject={patchProject} />
            {detail.hasGit && <ProjectFolderScripts client={client} detail={detail} patchProject={patchProject} />}
            {detail.git && (
              <>
                <SettingsSectionHeader title={t("project.startScript")} description={t("project.startScriptSub")} />
                <ProjectScriptCard
                  scope={projectId}
                  patchKey="startScript"
                  script={detail.scripts.start}
                  title={t("project.startScript")}
                  bare
                  idleHint={t("project.startScriptHint")}
                  // biome-ignore lint/plugin: shell script example placeholder
                  placeholder={'#!/bin/bash\npnpm dev --port "$GOOKO_PORT"'}
                  minRows={4}
                  patchProject={patchProject}
                />
              </>
            )}
          </SettingsFold>
        )}
      />

      <SettingsSectionHeader title={t("project.remove")} />
      <Card as="section" flush xstyle={settingsStyles.card} aria-label={t("project.remove")}>
        <CardRow roomy>
          <RowText title={t("project.removeTitle", { project: detail.title })} description={t("project.removeBody")} />
          <Button size="sm" variant="secondary" icon={<Icon icon={IconTrashCan} />} onClick={() => setConfirmRemove(true)}>
            {t("project.remove")}
          </Button>
        </CardRow>
      </Card>

      <AlertDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={t("project.removeTitle", { project: detail.title })}
        description={t("project.removeBody")}
        confirmLabel={t("project.remove")}
        cancelLabel={t("common.cancel")}
        danger
        onConfirm={remove}
      />
    </>
  );
}

const styles = stylex.create({
  breadcrumb: {
    marginBottom: 8,
  },
  pathDesc: {
    userSelect: "text",
    fontFamily: typography.mono,
  },
});
