// Settings router shell: delegates each section to its focused component and isolates live presence subscriptions.
import * as stylex from "@stylexjs/stylex";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/Button";
import { type AssistantInfo, type ConnectionStatus, type GookoClient, type ProjectInfo, useClient } from "../client.ts";
import { useT } from "../i18n.ts";
import { lazyView } from "../lazyView.tsx";
import type { ModelChoices } from "../models.ts";
import { projectSectionId, type SettingsSection } from "./Sidebar.tsx";
import { AboutSettingsSection } from "./settings/AboutSettingsSection.tsx";
import { AutomaticSettingsSection } from "./settings/AutomaticSettingsSection.tsx";
import { DevicesSettingsSection } from "./settings/DevicesSettingsSection.tsx";
import { GeneralSettingsSection } from "./settings/GeneralSettingsSection.tsx";
import { MembersSettingsSection } from "./settings/MembersSettingsSection.tsx";
import { ModelsSettingsSection } from "./settings/ModelsSettingsSection.tsx";
import { NotificationsSettingsSection } from "./settings/NotificationsSettingsSection.tsx";
import { AssistantsSkeleton, ProjectDetailSkeleton, RoutinesSkeleton, SkillsSkeleton } from "./settings/PageSkeletons.tsx";
import { PersonalizationSettingsSection } from "./settings/PersonalizationSettingsSection.tsx";
import { ProjectsSettingsSection } from "./settings/ProjectsSettingsSection.tsx";
import { prefetchSettings } from "./settings/queries.ts";
import { PageSkeleton } from "./settings/SettingsSkeletons.tsx";
import { settingsStyles } from "./settings/settings.styles.ts";
import { UsageSettingsSection } from "./settings/UsageSettingsSection.tsx";
import { useSettingsSnapshot } from "./settings/useSettingsSnapshot.ts";

const AssistantsSettingsView = lazyView(() => import("./AssistantsSettingsView.tsx").then((m) => m.AssistantsSettingsView));
const AutomationSettingsView = lazyView(() => import("./AutomationSettingsView.tsx").then((m) => m.AutomationSettingsView));
const McpSettingsView = lazyView(() => import("./McpSettingsView.tsx").then((m) => m.McpSettingsView));
const ProjectSettingsView = lazyView(() => import("./ProjectSettingsView.tsx").then((m) => m.ProjectSettingsView));
const RoutinesSettingsView = lazyView(() => import("./RoutinesSettingsView.tsx").then((m) => m.RoutinesSettingsView));
const SecretsSettingsView = lazyView(() => import("./SecretsSettingsView.tsx").then((m) => m.SecretsSettingsView));
const SkillsSettingsView = lazyView(() => import("./SkillsSettingsView.tsx").then((m) => m.SkillsSettingsView));

export function SettingsPage({
  client,
  status,
  section,
  projects,
  assistants,
  models,
  onSelectSection,
  onOpenConversation,
  onAddAssistant,
  onEditAssistant,
  onAddProject,
  onSaved,
}: {
  client: GookoClient;
  status: ConnectionStatus;
  section: SettingsSection;
  projects: readonly ProjectInfo[];
  assistants: readonly AssistantInfo[];
  models: ModelChoices;
  onSelectSection: (section: SettingsSection) => void;
  onOpenConversation: (id: string) => void;
  onAddAssistant: () => void;
  onEditAssistant: (id: string) => void;
  onAddProject: () => void;
  onSaved: () => void;
}) {
  const t = useT();
  const isOwner = useClient(client, () => client.selfInfo?.user.role === "owner");
  const bodyRef = useRef<HTMLDivElement>(null);
  const controller = useSettingsSnapshot(client, section, onSaved);
  const { error, retry } = controller;
  const activeProjectId = projectSectionId(section);

  const queryClient = useQueryClient();
  useEffect(() => {
    prefetchSettings(queryClient, client);
  }, [queryClient, client]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: section resets scroll position when switching settings categories
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [section]);

  const loadError = error && (
    <section {...stylex.props(settingsStyles.card)}>
      <div {...stylex.props(settingsStyles.row)}>
        <span {...stylex.props(settingsStyles.label)}>
          <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.loadFailed")}</b>
          <small {...stylex.props(settingsStyles.labelDesc, settingsStyles.errorText)}>{error}</small>
        </span>
        <Button size="sm" variant="secondary" onClick={retry}>
          {t("settings.retry")}
        </Button>
      </div>
    </section>
  );

  return (
    <div {...stylex.props(settingsStyles.settings)}>
      <div ref={bodyRef} {...stylex.props(settingsStyles.body)}>
        <div {...stylex.props(settingsStyles.inner)}>
          {section === "assistants" && (
            <AssistantsSettingsView
              fallback={<AssistantsSkeleton label={t("chat.loading")} />}
              client={client}
              assistants={assistants}
              models={models}
              onAddAssistant={onAddAssistant}
              onOpenConversation={onOpenConversation}
              onEditAssistant={onEditAssistant}
              onOpenModels={() => onSelectSection("models")}
            />
          )}

          {section === "routines" && (
            <RoutinesSettingsView
              fallback={<RoutinesSkeleton label={t("chat.loading")} withHead />}
              client={client}
              controller={controller}
              projects={projects}
              assistants={assistants}
              models={models}
              onOpenRun={onOpenConversation}
            />
          )}

          {section === "skills" && (
            <SkillsSettingsView
              fallback={<SkillsSkeleton label={t("chat.loading")} gridLabel={t("skills.listSection")} withHead />}
              client={client}
              projects={projects}
            />
          )}

          {section === "mcp" && <McpSettingsView fallback={<PageSkeleton label={t("chat.loading")} variant="list" rows={3} showSubtitle />} client={client} />}

          {section === "secrets" && (
            <SecretsSettingsView fallback={<PageSkeleton label={t("chat.loading")} variant="list" rows={2} showSubtitle />} client={client} />
          )}

          {section === "automation" && (
            <AutomationSettingsView fallback={<PageSkeleton label={t("chat.loading")} variant="toggle" rows={2} showSubtitle />} client={client} />
          )}

          {/* The members page is the owner's: anyone else landing there gets the preferences. */}
          {(section === "general" || (section === "members" && !isOwner)) && <GeneralSettingsSection client={client} />}

          {section === "personalization" && <PersonalizationSettingsSection controller={controller} loadError={loadError} />}

          {section === "automatic-features" && <AutomaticSettingsSection controller={controller} loadError={loadError} />}

          {section === "notifications" && <NotificationsSettingsSection client={client} controller={controller} loadError={loadError} />}

          {section === "models" && <ModelsSettingsSection client={client} controller={controller} loadError={loadError} />}

          {section === "projects" && (
            <ProjectsSettingsSection
              client={client}
              projects={projects}
              controller={controller}
              loadError={loadError}
              onSelectSection={onSelectSection}
              onAddProject={onAddProject}
            />
          )}

          {activeProjectId && (
            <ProjectSettingsView
              fallback={<ProjectDetailSkeleton label={t("chat.loading")} />}
              key={section}
              client={client}
              projectId={activeProjectId}
              onRemoved={() => onSelectSection("projects")}
              onBack={() => onSelectSection("projects")}
            />
          )}

          {section === "usage" && <UsageSettingsSection controller={controller} loadError={loadError} />}

          {section === "members" && isOwner && <MembersSettingsSection client={client} />}
          {section === "devices" && <DevicesSettingsSection client={client} status={status} controller={controller} loadError={loadError} />}
          {section === "about" && <AboutSettingsSection client={client} />}
        </div>
      </div>
    </div>
  );
}
