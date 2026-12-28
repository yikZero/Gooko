// Settings → Models → Sign-ins (owner only): the providers Gooko can reach models through, signing in and out, and
// using the host's own Pi sign-ins instead (`models.auth.*`).

import * as stylex from "@stylexjs/stylex";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card, CardRow, RowText } from "@/components/ui/Card";
import { AlertDialog } from "@/components/ui/Dialog";
import type { DropdownMenuItem } from "@/components/ui/Menu";
import { Spinner } from "@/components/ui/Spinner";
import { Switch } from "@/components/ui/Switch";
import { toast } from "@/components/ui/Toaster";
import { IconArrowBoxLeft, IconArrowRotateClockwise, IconPlusLarge } from "@/icons/central";
import type { ModelProvider } from "../../../../../src/model-auth/types.ts";
import type { ModelSignIns as SignIns } from "../../../../../src/shared/rpc-results.ts";
import type { GookoClient } from "../../client.ts";
import { ProviderMark } from "../../components/ProviderMark.tsx";
import { useHostPlace } from "../../hostPlace.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { errorText } from "../../requestError.ts";
import { planName, providerName } from "./loginWords.ts";
import { MenuRow } from "./MenuRow.tsx";
import { ModelLoginDialog } from "./ModelLoginDialog.tsx";
import { settingsKeys } from "./queries.ts";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { CardSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";
import { useHasOtherPeople } from "./useHasOtherPeople.ts";

export function ModelSignIns({
  client,
  onChanged,
  embedded = false,
}: {
  client: GookoClient;
  /** Sign-ins changed; `signedIn`: the provider someone just signed in to. */
  onChanged: (signedIn?: string) => void;
  embedded?: boolean;
}) {
  // Alone on the host, "everyone" is just them.
  const hasOthers = useHasOtherPeople(client);
  const t = useT();
  const { isLocal, host } = useHostPlace(client);
  const queryClient = useQueryClient();
  const listQuery = useQuery({
    queryKey: settingsKeys.modelAuth,
    queryFn: () => client.request("models.auth.list"),
  });
  const list = listQuery.data;
  const error = listQuery.isError ? errorText(listQuery.error) : "";
  const [dialog, setDialog] = useState<{ provider?: ModelProvider }>();
  // The provider stays while the dialog closes, so its title does not change on the way out.
  const [signingOut, setSigningOut] = useState<ModelProvider>();
  const [confirmOpen, setConfirmOpen] = useState(false);

  const load = () => listQuery.refetch();
  // What is still to set up follows from the sign-ins, and one may turn models on (src/model-auth/offer.ts).
  const changed = (provider?: string) => {
    void queryClient.invalidateQueries({ queryKey: settingsKeys.setup });
    void queryClient.invalidateQueries({ queryKey: settingsKeys.snapshot });
    onChanged(provider);
  };

  // Signing out or switching the Pi link answers with what changed; the provider (or "pi") is what is busy.
  const action = useMutation({
    mutationFn: ({ ask }: { key: string; ask: () => Promise<SignIns> }) => ask(),
    onSuccess: (next) => {
      queryClient.setQueryData<SignIns>(settingsKeys.modelAuth, (prev) => (prev ? { ...prev, ...next } : prev));
      void queryClient.cancelQueries({ queryKey: settingsKeys.modelAuth });
      changed();
    },
  });
  const busy = action.isPending ? action.variables.key : undefined;
  const linkPi = (on: boolean) =>
    action
      .mutateAsync({ key: "pi", ask: () => client.request(on ? "models.auth.linkPi" : "models.auth.unlinkPi") })
      .catch((reason) => toast.error(errorText(reason)));

  const broken = (p: ModelProvider) => (p.source === "stored" && !p.configured) || Boolean(list?.failing.includes(p.id));
  const describe = (p: ModelProvider) => {
    if (broken(p)) return t("modelAuth.broken");
    if (p.stored === "oauth") {
      const plan = planName(p);
      return plan ? t("modelAuth.viaPlan", { plan }) : t("modelAuth.viaAccount");
    }
    if (p.stored === "api_key") return t("modelAuth.viaKey");
    if (p.source === "environment" && p.label) return t("modelAuth.viaEnv", { name: p.label });
    return t("modelAuth.viaPi");
  };

  const signOut = (p: ModelProvider) => {
    setSigningOut(p);
    setConfirmOpen(true);
  };
  const menu = (p: ModelProvider): DropdownMenuItem[] => [
    ...(p.oauth || p.apiKey
      ? [
          {
            label: p.stored ? t("modelAuth.again") : t("modelAuth.signIn"),
            icon: <Icon icon={IconArrowRotateClockwise} />,
            onSelect: () => setDialog({ provider: p }),
          },
        ]
      : []),
    ...(p.stored ? [{ label: t("modelAuth.signOut"), icon: <Icon icon={IconArrowBoxLeft} />, danger: true, divider: true, onSelect: () => signOut(p) }] : []),
  ];

  const signedIn = list?.providers.filter((p) => p.configured || p.stored) ?? [];
  const link = list?.piLink;
  const linkDesc = link?.dangling
    ? t("modelAuth.piLinkGone")
    : link?.linked
      ? t("modelAuth.piLinkOn")
      : isLocal
        ? t("modelAuth.piLinkOff")
        : t("modelAuth.piLinkOffRemote", { host });

  const addBtn = list ? (
    <Button
      size="sm"
      variant={signedIn.length ? "secondary" : "primary"}
      icon={<Icon icon={IconPlusLarge} />}
      disabled={action.isPending}
      onClick={() => setDialog({})}
    >
      {t("modelAuth.add")}
    </Button>
  ) : undefined;

  // First-run setup offers the link before anyone signs in (SignInChoices); after that it is here only to turn off.
  const piLinkCard = list && link?.available && (!embedded || link.linked) && (
    <Card as="section" flush xstyle={[settingsStyles.card, embedded && settingsStyles.cardFlushTop]}>
      <CardRow roomy xstyle={embedded && embeddedStyles.row}>
        <RowText title={t("modelAuth.piLink")} error={link.dangling && linkDesc} description={linkDesc} />
        <span {...stylex.props(settingsStyles.control)}>
          {busy === "pi" && <Spinner size={12} />}
          <Switch aria-label={t("modelAuth.piLink")} checked={link.linked} disabled={action.isPending} onCheckedChange={() => void linkPi(!link.linked)} />
        </span>
      </CardRow>
    </Card>
  );

  return (
    <>
      {!embedded && (
        <SettingsSectionHeader title={t("modelAuth.section")} description={hasOthers ? t("modelAuth.sectionHint") : undefined} first action={addBtn} />
      )}
      {error && !list ? (
        <Card as="section" flush xstyle={[settingsStyles.card, embedded && settingsStyles.cardFlushTop]}>
          <CardRow roomy xstyle={embedded && embeddedStyles.row}>
            <RowText title={t(embedded ? "modelAuth.loadFailed" : "settings.loadFailed")} error={error} />
            <Button size="sm" variant="secondary" onClick={() => void load()}>
              {t("settings.retry")}
            </Button>
          </CardRow>
        </Card>
      ) : !list ? (
        <CardSkeleton rows={1} variant="list" label={t("chat.loading")} />
      ) : (
        <Card as="section" flush xstyle={[settingsStyles.card, embedded && settingsStyles.cardFlushTop]} aria-label={t("modelAuth.section")}>
          {signedIn.length === 0 && (
            <CardRow roomy xstyle={embedded && embeddedStyles.row}>
              <RowText title={t("modelAuth.none")} description={t("modelAuth.noneHint")} />
              {embedded && <span {...stylex.props(settingsStyles.control)}>{addBtn}</span>}
            </CardRow>
          )}
          {signedIn.map((p) => (
            <MenuRow
              key={p.id}
              name={providerName(p)}
              disabled={action.isPending}
              items={menu(p)}
              xstyle={embedded && embeddedStyles.row}
              controls={
                broken(p) &&
                (p.oauth || p.apiKey) && (
                  <Button size="sm" variant="secondary" disabled={action.isPending} onClick={() => setDialog({ provider: p })}>
                    {t("modelAuth.again")}
                  </Button>
                )
              }
            >
              <span {...stylex.props(settingsStyles.rowMain)}>
                <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                  <ProviderMark provider={p.id} />
                </span>
                <RowText title={providerName(p)} error={broken(p) && describe(p)} description={describe(p)} />
              </span>
            </MenuRow>
          ))}
          {embedded && signedIn.length > 0 && (
            <CardRow roomy flush xstyle={embeddedStyles.footerRow}>
              {addBtn}
            </CardRow>
          )}
        </Card>
      )}
      {piLinkCard}
      {dialog && list && (
        <ModelLoginDialog
          client={client}
          providers={list.providers}
          initial={dialog.provider}
          onClose={() => setDialog(undefined)}
          onSignedIn={(provider) => {
            void load();
            changed(provider);
          }}
        />
      )}
      <AlertDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t("modelAuth.signOutTitle", { name: signingOut ? providerName(signingOut) : "" })}
        description={t(
          link?.linked
            ? hasOthers
              ? "modelAuth.signOutDescLinked"
              : "modelAuth.signOutDescLinkedSolo"
            : hasOthers
              ? "modelAuth.signOutDesc"
              : "modelAuth.signOutDescSolo",
        )}
        cancelLabel={t("common.cancel")}
        confirmLabel={t("modelAuth.signOut")}
        danger
        onConfirm={async () => {
          // A failure stays in the dialog.
          if (signingOut) await action.mutateAsync({ key: signingOut.id, ask: () => client.request("models.auth.logout", { provider: signingOut.id }) });
        }}
      />
    </>
  );
}

const embeddedStyles = stylex.create({
  row: {
    gap: 12,
    minHeight: 54,
    paddingTop: 10,
    paddingBottom: 10,
  },
  footerRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    paddingBlock: 10,
    paddingInline: 16,
  },
});
