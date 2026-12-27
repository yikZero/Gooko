// Models settings section: sign-ins, default model & thinking level, and which of each provider's models are on.

import * as stylex from "@stylexjs/stylex";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Fold, FoldChevron } from "@/components/ui/Fold";
import { Select } from "@/components/ui/Select";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toaster";
import { IconMagnifyingGlass, IconProcessor } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { recommendedModels } from "../../../../../src/shared/recommended-model.ts";
import type { ModelInfo } from "../../../../../src/shared/rpc-results.ts";
import { nearestThinkingLevel, USUAL_THINKING_LEVEL } from "../../../../../src/shared/thinking.ts";
import { type GookoClient, useClient } from "../../client.ts";
import { ProviderMark, providerLabel } from "../../components/ProviderMark.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { contextSize, resolveThinkingLevels } from "../../models.ts";
import { errorText } from "../../requestError.ts";
import { ModelRule } from "./ModelRule.tsx";
import { ModelSignIns } from "./ModelSignIns.tsx";
import { modelsOn, providerOpen, refOf, shownModels, stoodOn, switchedModels, toggledProvider } from "./modelGroups.ts";
import { settingsKeys } from "./queries.ts";
import { SettingsPageHeader, SettingsSectionHeader } from "./SettingsHeader.tsx";
import { CardSkeleton, ModelDefaultsSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";
import { useHasOtherPeople } from "./useHasOtherPeople.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

export interface ModelsSettingsSectionProps {
  client: GookoClient;
  controller: SettingsSnapshotController;
  loadError: ReactNode;
}

export function ModelsSettingsSection({ client, controller, loadError }: ModelsSettingsSectionProps) {
  const t = useT();
  const queryClient = useQueryClient();
  const { snapshot, snapshotRef, loading, enqueuePatch, patchServer, modelsChanged } = controller;
  const settings = snapshot?.settings;
  // A member's defaults are their own; the model list is the owner's (docs/multi-user.md §0).
  const member = useClient(client, () => client.selfInfo?.user.role === "member");
  const hasOthers = useHasOtherPeople(client);
  // What a member chose for themselves, and what they follow in the rest. The admin's own are the shared ones.
  const own = member ? (snapshot?.ownDefaults ?? {}) : {};
  const shared = member ? snapshot?.sharedDefaults : undefined;

  // The full provider model catalog, asked for when this page opens; a list from the last visit stays on screen meanwhile.
  const modelsQuery = useQuery({
    queryKey: settingsKeys.models,
    queryFn: async () => (await client.request("models.list", { all: true })).models,
  });
  // A new install's first sign-in picks the default model on the host, a moment after the page read it.
  const mainModel = useClient(client, () => client.conversations.find((c) => c.kind === "main")?.model);
  const shownModel = useRef(mainModel);
  useEffect(() => {
    if (shownModel.current === mainModel) return;
    shownModel.current = mainModel;
    void queryClient.invalidateQueries({ queryKey: settingsKeys.snapshot });
    void queryClient.invalidateQueries({ queryKey: settingsKeys.models });
    modelsChanged();
  }, [mainModel, modelsChanged, queryClient]);
  const allModels = modelsQuery.data;
  const modelsError = modelsQuery.isError ? errorText(modelsQuery.error) : "";
  const refetchModels = modelsQuery.refetch;
  // A list from the last visit is shown but not switched: turning one model off writes the whole list.
  const modelsFresh = modelsQuery.isFetchedAfterMount && !modelsQuery.isFetching && !modelsQuery.isError;
  const [modelQuery, setModelQuery] = useState("");
  // Each provider's switches start folded: the defaults above are what most people change.
  const [openProviders, setOpenProviders] = useState<ReadonlySet<string>>(() => new Set());
  /** Providers whose models that are off are shown too. */
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set());
  /** How each model switched on this visit stood before (`ModelSwitches`). */
  const [before, setBefore] = useState<ReadonlyMap<string, boolean>>(() => new Map());

  const groupedModels = useMemo(() => {
    const map = new Map<string, ModelInfo[]>();
    for (const m of allModels ?? []) {
      const list = map.get(m.provider) ?? [];
      list.push(m);
      map.set(m.provider, list);
    }
    return [...map.entries()].map(([provider, models]) => ({ provider, label: providerLabel(provider), models }));
  }, [allModels]);

  const recommended = useMemo(() => new Set(groupedModels.flatMap((g) => recommendedModels(g.models))), [groupedModels]);

  const allRefs = useMemo(() => (allModels ?? []).map(refOf), [allModels]);
  // A default the current sign-ins cannot reach (none yet, or its provider signed out): choose another.
  const modelGone = (ref: string | undefined) => Boolean(ref && allModels && !allRefs.includes(ref));
  const enabledSet = useMemo(() => (settings ? modelsOn({ ...settings, ...shared }, allRefs) : new Set<string>()), [settings, shared, allRefs]);

  const toggleModel = (ref: string) =>
    enqueuePatch(async () => {
      const cur = snapshotRef.current?.settings;
      if (!cur) return false;
      const isOn = modelsOn(cur, allRefs).has(ref);
      if (isOn && (ref === cur.model || ref === cur.assistantModel)) {
        toast.info(t("settings.modelCantDisableDefault"));
        return false;
      }
      setBefore((prev) => (prev.has(ref) ? prev : new Map(prev).set(ref, isOn)));
      return patchServer({ models: switchedModels(cur, allRefs, ref) }, undefined, true);
    });

  const byRef = useMemo(() => new Map((allModels ?? []).map((m) => [refOf(m), m])), [allModels]);
  const modelOption = (ref: string) => {
    const [provider = "", id = ref] = ref.split("/");
    const known = byRef.get(ref);
    return {
      value: ref,
      label: known?.name ?? id,
      description: known?.contextWindow
        ? t("picker.providerContext", { provider: providerLabel(provider), size: contextSize(known.contextWindow) })
        : providerLabel(provider),
      icon: (
        <span {...stylex.props(settingsStyles.mark)}>
          <ProviderMark provider={provider} />
        </span>
      ),
    };
  };
  // A default that cannot be used now still says which one it is.
  const defaultRefs = [own.model, own.assistantModel, settings?.model, settings?.assistantModel].filter((ref): ref is string => Boolean(ref));
  const modelOptions = [...new Set([...defaultRefs.filter((ref) => !enabledSet.has(ref)), ...allRefs.filter((ref) => enabledSet.has(ref))])].map(modelOption);

  // The thinking levels a model takes, as options; empty when it does not think at all.
  const thinkingOptionsFor = (ref: string) => {
    const labelMap: Record<string, string> = {
      off: t("settings.thinkingOff"),
      minimal: t("settings.thinkingMinimal"),
      low: t("settings.thinkingLow"),
      medium: t("settings.thinkingMedium"),
      high: t("settings.thinkingHigh"),
      xhigh: t("settings.thinkingXhigh"),
      max: t("settings.thinkingMax"),
    };
    const chosen = byRef.get(ref);
    const levels = chosen ? resolveThinkingLevels(chosen) : ["off", "low", "medium", "high", "xhigh", "max"];
    const supported = levels.filter((lvl) => lvl in labelMap);
    if (supported.length <= 1 && supported[0] === "off") return [];
    return supported.map((lvl) => ({ value: lvl, label: labelMap[lvl]! }));
  };

  const saveDefault = (key: "assistantModel" | "assistantThinkingLevel" | "model" | "thinkingLevel", value: string) =>
    void enqueuePatch(() => patchServer({ [key]: value }, undefined, true));

  /** One default: its model and its thinking level, two choices that a member makes or leaves to the admin one by one. */
  const defaultRow = (key: "assistantModel" | "model", levelKey: "assistantThinkingLevel" | "thinkingLevel", title: string) => {
    if (!settings) return null;
    const forAssistants = key === "assistantModel";
    const uses = settings[key] ?? settings.model;
    // Their own choice, off or signed out for now: the admin's stands in until it is back.
    const passedOver = own[key] !== undefined && own[key] !== uses;
    const problem = modelGone(uses) ? t("settings.modelUnavailable") : passedOver ? t("settings.modelPassedOver") : undefined;
    const levels = thinkingOptionsFor(uses);
    // As this model makes of the level. Assistants always have one (a running Pi keeps the last it was told).
    const levelOn = (level: string | undefined) => {
      const set = level && level !== "default" ? level : forAssistants ? USUAL_THINKING_LEVEL : "";
      return (
        set &&
        nearestThinkingLevel(
          levels.map((o) => o.value),
          set,
        )
      );
    };
    const sharedValue = levelOn(shared?.[levelKey]) || levelOn(USUAL_THINKING_LEVEL);
    const sharedLevel = levels.find((o) => o.value === sharedValue)?.label ?? t("settings.thinkingDefault");
    const noLevel = member ? t("settings.followAdmin", { name: sharedLevel }) : forAssistants ? undefined : t("settings.thinkingDefault");
    const followed = shared && modelOption(shared[key]);
    return (
      <div {...stylex.props(settingsStyles.row, !forAssistants && settingsStyles.rowDivider)}>
        <span {...stylex.props(settingsStyles.label)}>
          <b {...stylex.props(settingsStyles.labelTitle)}>{title}</b>
          {problem && <small {...stylex.props(settingsStyles.labelDesc, modelGone(uses) && settingsStyles.errorText)}>{problem}</small>}
        </span>
        <span {...stylex.props(settingsStyles.modelControls)}>
          <Select
            xstyle={[settingsStyles.field, settingsStyles.selectModelBeside, member && settingsStyles.selectModelFollowing]}
            aria-label={title}
            value={member ? (own[key] ?? "") : uses}
            placeholder={t("picker.choose")}
            disabled={modelOptions.length === 0}
            options={followed ? [{ ...followed, value: "", label: t("settings.followAdmin", { name: followed.label }) }, ...modelOptions] : modelOptions}
            onChange={(value) => saveDefault(key, value)}
          />
          {allModels === undefined && !modelsError ? (
            <Loading label={t("chat.loading")}>
              <Skeleton width={member ? 184 : 112} height={28} radius={6} />
            </Loading>
          ) : levels.length > 0 ? (
            <Select
              xstyle={member ? settingsStyles.selectThinkingNamed : settingsStyles.selectThinking}
              aria-label={`${title}, ${t("settings.defaultThinking")}`}
              value={member && (own[levelKey] === undefined || passedOver) ? "" : levelOn(settings[levelKey])}
              // A level goes with the model chosen for it: the admin's stands in for both.
              disabled={passedOver}
              options={noLevel ? [{ value: "", label: noLevel }, ...levels] : levels}
              onChange={(value) => saveDefault(levelKey, value)}
            />
          ) : null}
        </span>
      </div>
    );
  };

  const query = modelQuery.trim().toLowerCase();
  const visibleGroups = useMemo(() => {
    const switches = { on: enabledSet, before };
    const dated = /-\d{8}$/;
    const rank = (m: ModelInfo) => {
      const ref = refOf(m);
      if (ref === settings?.model || ref === settings?.assistantModel) return 0;
      if (stoodOn(switches, ref)) return 1;
      if (recommended.has(m)) return 2;
      return dated.test(m.id) ? 4 : 3;
    };
    const sortModels = (list: ModelInfo[]) => [...list].sort((a, b) => rank(a) - rank(b) || (a.name ?? a.id).localeCompare(b.name ?? b.id));
    return groupedModels
      .map((g) => {
        const found = sortModels(g.models.filter((m) => [m.id, m.name ?? "", g.provider, g.label].some((text) => text.toLowerCase().includes(query))));
        const shown = query || unfolded.has(g.provider) ? found : shownModels(found, switches);
        return {
          ...g,
          total: g.models.length,
          onCount: g.models.filter((m) => enabledSet.has(refOf(m))).length,
          models: shown,
          more: found.length - shown.length,
        };
      })
      .filter((g) => g.models.length > 0);
  }, [groupedModels, recommended, query, enabledSet, before, unfolded, settings?.model, settings?.assistantModel]);

  const toggleProvider = (id: string) => setOpenProviders((prev) => toggledProvider(prev, id));

  return (
    <>
      <SettingsPageHeader title={t("settings.models")} />

      {!member && (
        <ModelSignIns
          client={client}
          onChanged={(signedIn) => {
            // A sign-in turns models on (src/model-auth/offer.ts): its group shows which.
            if (signedIn) setOpenProviders((prev) => new Set(prev).add(signedIn));
            void refetchModels();
            modelsChanged();
          }}
        />
      )}

      <SettingsSectionHeader
        title={t("settings.defaultsSection")}
        info={<ModelRule member={member} hasOthers={hasOthers} />}
        description={hasOthers && !member ? t("settings.defaultsFollowedHint") : undefined}
        first={member}
      />
      {loading ? (
        <ModelDefaultsSkeleton label={t("chat.loading")} />
      ) : settings ? (
        <>
          <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.defaultsSection")}>
            {defaultRow("assistantModel", "assistantThinkingLevel", t("settings.assistantDefault"))}
            {defaultRow("model", "thinkingLevel", t("settings.sessionDefault"))}
          </section>

          <SettingsSectionHeader
            title={t("settings.modelList")}
            description={member ? t("settings.ownerManaged") : undefined}
            action={
              (allModels?.length ?? 0) > 0 ? (
                <TextField
                  xstyle={settingsStyles.headSearch}
                  type="search"
                  prefix={<Icon icon={IconMagnifyingGlass} />}
                  value={modelQuery}
                  placeholder={t("settings.modelsSearch")}
                  aria-label={t("settings.modelsSearch")}
                  onChange={(e) => setModelQuery(e.target.value)}
                  clearable
                  onClear={() => setModelQuery("")}
                />
              ) : undefined
            }
          />

          {/* A failed refresh keeps the last list on screen (its switches wait for a fresh one), with the error and a retry. */}
          {modelsError && (
            <section {...stylex.props(settingsStyles.card)}>
              <div {...stylex.props(settingsStyles.row)}>
                <span {...stylex.props(settingsStyles.label)}>
                  <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.loadFailed")}</b>
                  <small {...stylex.props(settingsStyles.labelDesc, settingsStyles.errorText)}>{modelsError}</small>
                </span>
                <Button size="sm" variant="secondary" onClick={() => void refetchModels()}>
                  {t("settings.retry")}
                </Button>
              </div>
            </section>
          )}
          {allModels === undefined ? (
            !modelsError && <CardSkeleton rows={2} variant="list" label={t("chat.loading")} />
          ) : allModels.length === 0 ? (
            <EmptyState
              icon={IconProcessor}
              title={t("settings.modelsEmpty")}
              text={t(member ? "settings.modelsEmptyMemberHint" : "settings.modelsEmptyHint")}
              xstyle={settingsStyles.empty}
            />
          ) : visibleGroups.length === 0 ? (
            <EmptyState
              icon={IconMagnifyingGlass}
              title={t("settings.modelsNoMatch", { query: modelQuery.trim() })}
              xstyle={settingsStyles.empty}
              action={
                <Button size="sm" variant="secondary" onClick={() => setModelQuery("")}>
                  {t("settings.modelsClearSearch")}
                </Button>
              }
            />
          ) : (
            <div {...stylex.props(settingsStyles.providers)}>
              {visibleGroups.map((group) => {
                const isOpen = providerOpen(openProviders, group.provider, query);
                return (
                  <section
                    key={group.provider}
                    {...stylex.props(settingsStyles.card, settingsStyles.cardFlushTop)}
                    data-open={isOpen || undefined}
                    aria-label={group.label}
                  >
                    <button type="button" {...stylex.props(settingsStyles.providerHead)} aria-expanded={isOpen} onClick={() => toggleProvider(group.provider)}>
                      <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                        <ProviderMark provider={group.provider} />
                      </span>
                      <b {...stylex.props(settingsStyles.providerHeadTitle)}>{group.label}</b>
                      <StatusText dot={false}>
                        {group.onCount}/{group.total}
                      </StatusText>
                      <FoldChevron open={isOpen} down xstyle={settingsStyles.providerChevron} />
                    </button>
                    <Fold open={isOpen}>
                      {group.models.map((m) => {
                        const ref = refOf(m);
                        const on = enabledSet.has(ref);
                        const isDefault = ref === settings.model;
                        const isAssistantDefault = ref === settings.assistantModel;
                        return (
                          <div key={ref} {...stylex.props(settingsStyles.row, settingsStyles.rowDivider, settingsStyles.modelRow)} data-off={!on || undefined}>
                            <span {...stylex.props(settingsStyles.label)}>
                              <b {...stylex.props(settingsStyles.labelTitle, !on && settingsStyles.labelTitleOff)}>
                                {m.name ?? m.id}
                                {isDefault && <StatusText dot={false}>{t("settings.modelDefaultBadge")}</StatusText>}
                                {isAssistantDefault && <StatusText dot={false}>{t("settings.modelAssistantBadge")}</StatusText>}
                              </b>
                              <small {...stylex.props(settingsStyles.labelDesc, settingsStyles.facts)}>
                                <span {...stylex.props(sharedStyles.mono)}>{m.id}</span>
                                {m.contextWindow ? <span>{t("picker.context", { size: contextSize(m.contextWindow) })}</span> : null}
                                {m.reasoning && <span>{t("settings.modelReasoning")}</span>}
                              </small>
                            </span>
                            <Switch aria-label={m.name ?? m.id} checked={on} disabled={member || !modelsFresh} onCheckedChange={() => void toggleModel(ref)} />
                          </div>
                        );
                      })}
                      {group.more > 0 && (
                        <button
                          type="button"
                          {...stylex.props(settingsStyles.moreModels, settingsStyles.rowDivider)}
                          onClick={() => setUnfolded((prev) => new Set(prev).add(group.provider))}
                        >
                          {t("settings.modelsMore", { count: group.more })}
                        </button>
                      )}
                    </Fold>
                  </section>
                );
              })}
            </div>
          )}
        </>
      ) : (
        loadError
      )}
    </>
  );
}
