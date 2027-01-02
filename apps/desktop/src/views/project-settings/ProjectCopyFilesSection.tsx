// A source folder's "copy ignored files" card with a debounced live match preview, for ProjectSettingsView.

import * as stylex from "@stylexjs/stylex";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card, RowText } from "@/components/ui/Card";
import { Notice } from "@/components/ui/Notice";
import { PathText } from "@/components/ui/PathText";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { TextArea } from "@/components/ui/TextArea";
import { sharedStyles } from "@/theme/shared.styles";
import { colors, fontSize, lineHeight, radii, shadows } from "@/theme/tokens.stylex";
import { settingsStyles } from "@/views/settings/settings.styles";
import type { GookoClient, ProjectFolderDetail } from "../../client.ts";
import { formatBytes } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { errorText } from "../../requestError.ts";
import { useUnsaved } from "../../unsaved.ts";
import { settingsKeys } from "../settings/queries.ts";
import { projectSettingsStyles } from "./project-settings.styles.ts";

function parsePatterns(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

export interface ProjectCopyFilesSectionProps {
  client: GookoClient;
  projectId: string;
  folder: ProjectFolderDetail;
  patchProject: (patch: Record<string, unknown>, onErr?: (msg: string) => void) => Promise<boolean>;
}

export function ProjectCopyFilesSection({ client, projectId, folder, patchProject }: ProjectCopyFilesSectionProps) {
  const t = useT();
  const detail = { id: `${projectId}:${folder.path}`, copyFiles: folder.copyFiles };
  const [copyFilesText, setCopyFilesText] = useState(() => detail.copyFiles.join("\n"));
  const [copyFilesError, setCopyFilesError] = useState("");
  const [savingCopyFiles, setSavingCopyFiles] = useState(false);

  const prevRef = useRef({ id: detail.id, copyFiles: detail.copyFiles });
  const submittedRef = useRef<string | undefined>(undefined);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const prev = prevRef.current;
    const sameProject = prev.id === detail.id;
    const nextSig = JSON.stringify(detail.copyFiles);
    const sub = submittedRef.current;

    if (!sameProject) {
      submittedRef.current = undefined;
      setCopyFilesError("");
      setCopyFilesText(detail.copyFiles.join("\n"));
    } else {
      const prevSig = JSON.stringify(prev.copyFiles);
      setCopyFilesText((cur) => {
        const curSig = JSON.stringify(parsePatterns(cur));
        if (curSig === prevSig || (sub !== undefined && curSig === sub)) {
          return detail.copyFiles.join("\n");
        }
        return cur;
      });
      if (sub !== undefined && sub === nextSig) submittedRef.current = undefined;
    }
    prevRef.current = { id: detail.id, copyFiles: detail.copyFiles };
  }, [detail.id, detail.copyFiles]);

  const parsedCopyPatterns = useMemo(() => parsePatterns(copyFilesText), [copyFilesText]);
  const copyFilesDirty = useMemo(() => JSON.stringify(parsedCopyPatterns) !== JSON.stringify(detail.copyFiles), [detail.copyFiles, parsedCopyPatterns]);
  useUnsaved(copyFilesDirty && !savingCopyFiles ? t("project.copyFiles") : undefined);

  // Asked at once on opening, then after a pause in typing.
  const rules = parsedCopyPatterns.join("\n");
  const [asked, setAsked] = useState(rules);
  useEffect(() => {
    const timer = setTimeout(() => setAsked(rules), 320);
    return () => clearTimeout(timer);
  }, [rules]);
  const preview = useQuery({
    queryKey: [...settingsKeys.project, projectId, "copy-files", folder.path, asked],
    // No rules: the server previews the folder's .worktreeinclude instead.
    queryFn: () => client.request("projects.copyFiles.preview", { id: projectId, repo: folder.path, ...(asked ? { patterns: asked.split("\n") } : {}) }),
    gcTime: 5 * 60_000,
  });
  const copyPreview = preview.data;

  const saveCopyFiles = async () => {
    if (!copyFilesDirty || savingCopyFiles) return;
    setCopyFilesError("");
    setSavingCopyFiles(true);
    const sig = JSON.stringify(parsedCopyPatterns);
    submittedRef.current = sig;
    const ok = await patchProject({ folder: folder.path, copyFiles: parsedCopyPatterns }, setCopyFilesError);
    if (!ok && submittedRef.current === sig) submittedRef.current = undefined;
    if (mountedRef.current) setSavingCopyFiles(false);
  };

  return (
    <Card as="section" flush xstyle={[settingsStyles.card, projectSettingsStyles.scriptCard]} aria-label={t("project.copyFiles")}>
      <RowText title={t("project.copyFiles")} description={t("project.copyFilesSub")} />
      <TextArea
        aria-label={t("project.copyFiles")}
        inputXstyle={sharedStyles.mono}
        minRows={3}
        maxRows={8}
        value={copyFilesText}
        placeholder={".env.local\napps/*/.env\n*.secret.json"}
        onChange={(e) => setCopyFilesText(e.target.value)}
        onSubmitShortcut={() => void saveCopyFiles()}
      />
      {(parsedCopyPatterns.length > 0 || copyPreview?.source === "worktreeinclude") && (
        <div {...stylex.props(styles.preview)} aria-live="polite">
          {asked !== rules || preview.isPending ? (
            <span {...stylex.props(styles.previewMeta)}>{t("project.copyFilesPreviewLoading")}</span>
          ) : preview.isError ? (
            <span {...stylex.props(styles.previewMeta, settingsStyles.errorText)}>{errorText(preview.error)}</span>
          ) : copyPreview?.overLimit ? (
            <Notice problem role="alert">
              {copyPreview.overLimit}
            </Notice>
          ) : copyPreview && copyPreview.totalFiles > 0 ? (
            <>
              <div {...stylex.props(styles.previewMeta)}>
                {t(copyPreview.source === "worktreeinclude" ? "project.copyFilesIncludeSummary" : "project.copyFilesMatchSummary", {
                  count: copyPreview.totalFiles,
                  size: formatBytes(copyPreview.totalBytes),
                })}
              </div>
              <ScrollArea maxHeight={156} fade>
                <ul {...stylex.props(styles.previewList)}>
                  {copyPreview.files.map((f) => (
                    <li key={f.path} {...stylex.props(styles.previewListItem)}>
                      <PathText path={f.path} xstyle={styles.previewListPath} />
                      <small {...stylex.props(styles.previewListSize, sharedStyles.mono)}>{formatBytes(f.size)}</small>
                    </li>
                  ))}
                </ul>
              </ScrollArea>
            </>
          ) : (
            <span {...stylex.props(styles.previewMeta)}>{t("project.copyFilesNoMatch")}</span>
          )}
        </div>
      )}
      <div {...stylex.props(projectSettingsStyles.scriptFoot)}>
        <span {...stylex.props(projectSettingsStyles.footStatus)}>
          {copyFilesError ? (
            <span {...stylex.props(settingsStyles.errorText)}>{copyFilesError}</span>
          ) : copyFilesDirty ? (
            t("project.unsavedShortcut")
          ) : (
            t("project.copyFilesHint")
          )}
        </span>
        <span {...stylex.props(settingsStyles.control)}>
          {copyFilesDirty && (
            <Button
              size="sm"
              variant="secondary"
              disabled={savingCopyFiles}
              onClick={() => {
                setCopyFilesText(detail.copyFiles.join("\n"));
                setCopyFilesError("");
              }}
            >
              {t("project.reset")}
            </Button>
          )}
          <Button size="sm" loading={savingCopyFiles} disabled={!copyFilesDirty} onClick={() => void saveCopyFiles()}>
            {t("settings.save")}
          </Button>
        </span>
      </div>
    </Card>
  );
}

const styles = stylex.create({
  preview: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    paddingBlock: 10,
    paddingInline: 12,
    borderRadius: radii.sm,
    backgroundColor: colors.tray,
    boxShadow: shadows.hairlineInset,
  },
  previewMeta: {
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  previewList: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: 4,
  },
  previewListItem: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.ink,
  },
  previewListPath: { fontSize: fontSize.code, color: colors.ink },
  previewListSize: {
    flexShrink: 0,
    color: colors.muted,
  },
});
