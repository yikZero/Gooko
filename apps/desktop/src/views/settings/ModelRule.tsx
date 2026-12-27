// Which model runs (the rule: src/settings.ts), in the words of the person who reads it.

import * as stylex from "@stylexjs/stylex";
import { InfoTip } from "@/components/ui/InfoTip";
import { colors } from "@/theme/tokens.stylex";
import { useT } from "../../i18n.ts";

export function ModelRule({ member, hasOthers }: { member: boolean; hasOthers: boolean }) {
  const t = useT();
  const order = [
    t("settings.modelRuleOwn"),
    ...(member
      ? [t("settings.modelRuleYours"), t("settings.modelRuleAdmin")]
      : [...(hasOthers ? [t("settings.modelRuleMember")] : []), t("settings.modelRuleHere")]),
  ];
  return (
    <InfoTip label={t("settings.modelRule")}>
      <p {...stylex.props(styles.text)}>{t("settings.modelRuleOrder")}</p>
      <ol {...stylex.props(styles.order)}>
        {order.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p {...stylex.props(styles.text, styles.note)}>{t("settings.modelRuleSkipped")}</p>
    </InfoTip>
  );
}

const styles = stylex.create({
  text: { margin: 0 },
  order: { marginBlock: 6, marginInline: 0, paddingInlineStart: 20 },
  note: { color: colors.muted },
});
