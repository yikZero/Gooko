// Docked secure credential prompt card shown above the composer when an agent calls `request_secret`.
// Plaintext values stay strictly in ephemeral component state, submit over pinned TLS via `secrets.submit`,
// never touch `draftStore`, and clear immediately on submit, cancel, or conversation switch.
// The title and the reason are the assistant's own words, so a saved secret is always named too: that is what is allowed.

import * as stylex from "@stylexjs/stylex";
import { type FormEvent, type KeyboardEvent, memo, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { TextButton } from "@/components/ui/TextButton";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toaster";
import { colors, controlHeight, fontSize, lineHeight, radii, shadows, typography } from "@/theme/tokens.stylex";
import type { GookoClient, PendingSecretRequest, SecretScope } from "../../client.ts";
import { useT } from "../../i18n.ts";

export interface SecretRequestCardProps {
  readonly client: GookoClient;
  readonly conversationId: string;
  readonly request: PendingSecretRequest;
}

export const SecretRequestCard = memo(function SecretRequestCard({ client, conversationId, request }: SecretRequestCardProps) {
  const t = useT();
  const [keep, setKeep] = useState(request.suggestedScope === "permanent");
  const scope: SecretScope = keep ? "permanent" : request.suggestedScope === "hour" ? "hour" : "session";
  const [value, setValue] = useState("");
  /** Nothing saved to allow, or what is saved is wrong. */
  const asksForValue = !request.existsInKeychain || request.replace === true;
  const [overwriteMode, setOverwriteMode] = useState(asksForValue);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  // The owner's own tick: also allow the routine the assistant named to use this secret (saved permanently only).
  const [allowRoutine, setAllowRoutine] = useState(false);
  const routine = request.routine;
  const routineBox = (
    <Checkbox
      label={t("secrets.allowRoutine", { name: routine?.name ?? "" })}
      checked={allowRoutine}
      disabled={busy}
      onCheckedChange={(next) => setAllowRoutine(next)}
    />
  );
  // The owner's own tick: every session of this session's project may use it from now on (saved permanently only).
  const [allowProject, setAllowProject] = useState(false);
  const project = request.project;
  const projectBox = (
    <Checkbox
      label={t("secrets.allowProject", { name: project?.title ?? "" })}
      checked={allowProject}
      disabled={busy}
      onCheckedChange={(next) => setAllowProject(next)}
    />
  );
  const inputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!request.id) return;
    setKeep(request.suggestedScope === "permanent");
    setValue("");
    setOverwriteMode(asksForValue);
    setBusy(false);
    setError(undefined);
    setAllowRoutine(false);
    setAllowProject(false);
    if (asksForValue) {
      // Only autofocus when nothing else (like the composer textarea) holds focus.
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (!active || active === document.body) {
          inputRef.current?.focus();
        }
      });
    }
  }, [request.id, asksForValue, request.suggestedScope]);

  const enterOverwriteMode = () => {
    setError(undefined);
    setOverwriteMode(true);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const backToSaved = () => {
    setValue("");
    setError(undefined);
    setOverwriteMode(false);
  };

  const handleAuthorizeExisting = async () => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await client.request("secrets.submit", {
        conversationId: conversationId,
        requestId: request.id,
        name: request.name,
        useExisting: true,
        scope: "permanent",
        ...(request.label !== undefined ? { label: request.label } : {}),
        notifyAgent: true,
        ...(routine && allowRoutine ? { scheduleId: routine.id } : {}),
        ...(project && allowProject ? { projectId: project.id } : {}),
      });
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleSubmitNew = async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy) return;
    if (!value.trim()) {
      setError(t("secrets.valueRequired"));
      inputRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await client.request("secrets.submit", {
        conversationId: conversationId,
        requestId: request.id,
        name: request.name,
        value,
        scope,
        ...(request.label !== undefined ? { label: request.label } : {}),
        notifyAgent: true,
        ...(routine && allowRoutine && scope === "permanent" ? { scheduleId: routine.id } : {}),
        ...(project && allowProject && scope === "permanent" ? { projectId: project.id } : {}),
      });
      if (mountedRef.current) setValue("");
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleCancel = async () => {
    if (busy) return;
    setBusy(true);
    setValue("");
    try {
      await client.cancelSecretRequest(conversationId, request.id, true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    if (value.length > 0) {
      setValue("");
      setError(undefined);
      return;
    }
    void handleCancel();
  };

  return (
    <section {...stylex.props(styles.card)} aria-label={request.label || request.name} onKeyDown={handleKeyDown}>
      <div {...stylex.props(styles.head)}>
        <div {...stylex.props(styles.titleRow)}>
          <span {...stylex.props(styles.title)}>{request.label || request.name}</span>
          {request.more !== undefined && request.more > 0 && <span {...stylex.props(styles.more)}>{t("secrets.moreWaiting", { count: request.more })}</span>}
        </div>
        {request.reason && <p {...stylex.props(styles.reason)}>{request.reason}</p>}
      </div>

      {request.existsInKeychain && !overwriteMode ? (
        <>
          <div {...stylex.props(styles.slot)}>
            <span {...stylex.props(styles.slotHead)}>{t("secrets.inKeychain")}</span>
            <code {...stylex.props(styles.name)}>{request.name}</code>
            <TextButton size="sm" disabled={busy} onClick={enterOverwriteMode}>
              {t("secrets.enterNewValue")}
            </TextButton>
          </div>
          {error && (
            <p role="alert" {...stylex.props(styles.error)}>
              {error}
            </p>
          )}
          <div {...stylex.props(styles.foot)}>
            {(project || routine) && (
              <div {...stylex.props(styles.choices)}>
                {project && projectBox}
                {routine && routineBox}
              </div>
            )}
            <div {...stylex.props(styles.actions)}>
              <Button variant="ghost" disabled={busy} onClick={() => void handleCancel()}>
                {t("common.cancel")}
              </Button>
              <Button variant="primary" loading={busy} onClick={() => void handleAuthorizeExisting()}>
                {t("secrets.authorizeExisting")}
              </Button>
            </div>
          </div>
        </>
      ) : (
        <form {...stylex.props(styles.form)} onSubmit={(e) => void handleSubmitNew(e)}>
          <TextField
            ref={inputRef}
            type="password"
            size="lg"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              if (error) setError(undefined);
            }}
            placeholder={t("secrets.valuePlaceholder")}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            error={error}
            suffix={
              asksForValue ? undefined : (
                <TextButton size="sm" disabled={busy} onClick={backToSaved}>
                  {t("secrets.useSaved")}
                </TextButton>
              )
            }
          />
          <div {...stylex.props(styles.foot)}>
            <div {...stylex.props(styles.choices)}>
              <Checkbox
                label={request.existsInKeychain ? t("secrets.updateSaved", { name: request.name }) : t("secrets.scopePermanent")}
                checked={keep}
                disabled={busy}
                onCheckedChange={setKeep}
              />
              {project && keep && projectBox}
              {routine && keep && routineBox}
            </div>
            <div {...stylex.props(styles.actions)}>
              <Button variant="ghost" disabled={busy} onClick={() => void handleCancel()}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" variant="primary" loading={busy} disabled={!value.trim()}>
                {t("secrets.authorizeExisting")}
              </Button>
            </div>
          </div>
        </form>
      )}
    </section>
  );
});

// The measures of a question's card (`DecisionCard`), which stands in the same place.
const styles = stylex.create({
  card: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: 12,
    padding: 16,
    borderRadius: radii.xl,
    backgroundColor: colors.composerCard,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.composerBorder,
    boxShadow: shadows.composer,
  },
  head: { display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 4 },
  titleRow: { display: "flex", alignItems: "baseline", gap: 12 },
  title: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: fontSize.title,
    lineHeight: lineHeight.title,
    fontWeight: 500,
    color: colors.ink,
  },
  more: { flex: "none", fontSize: fontSize.small, lineHeight: lineHeight.small, color: colors.muted },
  reason: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflow: "hidden",
    margin: 0,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.muted,
    overflowWrap: "anywhere",
  },
  // As high as the field that takes its place.
  slot: {
    display: "flex",
    alignItems: "baseline",
    gap: 8,
    minHeight: controlHeight.lg,
    paddingBlock: 6,
    paddingInline: 12,
    borderRadius: radii.sm,
    backgroundColor: colors.chip,
  },
  slotHead: { flex: "none", fontSize: fontSize.small, lineHeight: lineHeight.body, color: colors.muted },
  /** Whole, however long: it is what is allowed. */
  name: {
    flex: 1,
    minWidth: 0,
    fontFamily: typography.mono,
    fontSize: fontSize.code,
    lineHeight: lineHeight.code,
    color: colors.ink,
    overflowWrap: "anywhere",
    userSelect: "text",
  },
  error: { margin: 0, fontSize: fontSize.small, lineHeight: lineHeight.small, color: colors.ink, overflowWrap: "anywhere", userSelect: "text" },
  form: { display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 12 },
  // What it is allowed for, and beside it what to do: the buttons stay on the last line.
  foot: { display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "flex-end", columnGap: 16, rowGap: 12 },
  choices: { display: "grid", flex: "1 1 220px", gap: 8, minWidth: 0, paddingBottom: 4 },
  actions: { display: "flex", flex: "none", gap: 8 },
});
