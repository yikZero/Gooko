// Settings -> Assistants: what all assistants start from, the person's own Gooko and the others. Each is changed in the
// panel beside its chat, and may be given another model in the chat itself.

import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { Card, CardRow, RowText } from "@/components/ui/Card";
import { ContextMenu } from "@/components/ui/Menu";
import { IconBubble3, IconChevronRightMedium, IconPencil, IconPlusLarge } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import { type AssistantInfo, type GookoClient, useClient } from "../client.ts";
import { useGookoIdentity } from "../components/GookoIdentity.tsx";
import { AssistantAvatar, SpecialistAvatar } from "../components/StatusMark.tsx";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import type { ModelChoices } from "../models.ts";
import { homeIdOf } from "../navigation.ts";
import { SettingsPageHeader } from "./settings/SettingsHeader.tsx";
import { settingsStyles } from "./settings/settings.styles.ts";

export interface AssistantsSettingsViewProps {
  client: GookoClient;
  assistants: readonly AssistantInfo[];
  models: ModelChoices;
  onAddAssistant: () => void;
  onOpenConversation: (id: string) => void;
  /** With its conversation. */
  onEditAssistant: (conversationId: string) => void;
  /** To where the default model is chosen. */
  onOpenModels: () => void;
}

export function AssistantsSettingsView({
  client,
  assistants,
  models,
  onAddAssistant,
  onOpenConversation,
  onEditAssistant,
  onOpenModels,
}: AssistantsSettingsViewProps) {
  const t = useT();
  const own = useGookoIdentity();
  const homeId = useClient(client, () => homeIdOf(client.conversations));
  const byDefault = models.assistantFallback ?? models.fallback;
  const defaultName = models.models.find((m) => m.id === byDefault)?.name ?? byDefault?.split("/").pop();
  const row = (conversationId: string, name: string, avatar: ReactNode, desc: string | undefined, main?: boolean) => (
    <ContextMenu
      key={conversationId}
      aria-label={name}
      items={[
        { label: t("assistants.openChat"), icon: IconBubble3, onSelect: () => onOpenConversation(conversationId) },
        { label: t("assistants.edit"), icon: IconPencil, onSelect: () => onEditAssistant(conversationId) },
      ]}
    >
      <CardRow roomy onClick={() => onEditAssistant(conversationId)}>
        <span {...stylex.props(settingsStyles.rowMain)}>
          {avatar}
          <RowText
            title={
              <>
                {name}
                {main && <StatusText dot={false}>{t("assistants.mainBadge")}</StatusText>}
              </>
            }
            description={desc}
          />
        </span>
        <Icon icon={IconChevronRightMedium} size={12} className={stylex.props(settingsStyles.rowChevron).className} />
      </CardRow>
    </ContextMenu>
  );
  return (
    <>
      <SettingsPageHeader
        title={t("assistants.title")}
        description={t("assistants.subtitle")}
        action={
          <Button size="sm" variant="primary" icon={<Icon icon={IconPlusLarge} />} onClick={onAddAssistant}>
            {t("assistants.add")}
          </Button>
        }
      />

      <Card as="section" flush xstyle={[settingsStyles.card, settingsStyles.headFirst]} aria-label={t("assistants.title")}>
        {row(homeId, own.name, <AssistantAvatar size={32} />, t("assistants.mainDesc"), true)}
        {assistants.map((a) => row(a.conversationId, a.name, <SpecialistAvatar id={a.id} name={a.name} avatar={a.avatar} size={32} />, a.description))}
      </Card>

      <Card as="section" flush xstyle={[settingsStyles.card, settingsStyles.headFirst]} aria-label={t("setup.modelDefault")}>
        <CardRow roomy onClick={onOpenModels}>
          <RowText title={t("setup.modelDefault")} />
          <span {...stylex.props(settingsStyles.control, styles.value)}>
            {defaultName}
            <Icon icon={IconChevronRightMedium} size={12} className={stylex.props(settingsStyles.rowChevron).className} />
          </span>
        </CardRow>
      </Card>
    </>
  );
}

const styles = stylex.create({
  value: { color: colors.muted },
});
