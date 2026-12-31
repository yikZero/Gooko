import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { useState } from "react";
import { CodeEditor } from "@/components/CodeEditor";
import { DiffViewer } from "@/components/DiffViewer";
import { StatusText } from "@/components/StatusText";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardHeader, CardRow, RowText } from "@/components/ui/Card";
import { Checkbox } from "@/components/ui/Checkbox";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { CodeHead, CopyCodeButton } from "@/components/ui/CodeHead";
import { DateField } from "@/components/ui/DateField";
import { AlertDialog, Dialog } from "@/components/ui/Dialog";
import { Dot } from "@/components/ui/Dot";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field } from "@/components/ui/Field";
import { FoldBox } from "@/components/ui/FoldBox";
import { IconButton } from "@/components/ui/IconButton";
import { Kbd } from "@/components/ui/Kbd";
import { DropdownMenu } from "@/components/ui/Menu";
import { Notice } from "@/components/ui/Notice";
import { NumberInput } from "@/components/ui/NumberInput";
import { PathText } from "@/components/ui/PathText";
import { Progress } from "@/components/ui/Progress";
import { SearchSelect } from "@/components/ui/SearchSelect";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { Slider } from "@/components/ui/Slider";
import { Spinner } from "@/components/ui/Spinner";
import { Switch } from "@/components/ui/Switch";
import { TextArea } from "@/components/ui/TextArea";
import { TextButton } from "@/components/ui/TextButton";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toaster";
import { ToggleGroup } from "@/components/ui/ToggleGroup";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconDotGrid1x3Horizontal, IconPencil, IconPlusMedium, IconTrashCan } from "@/icons/central";
import { colors, fontSize, lineHeight } from "@/theme/tokens.stylex";
import { Icon } from "../icon.tsx";
import type { Section } from "./Foundations.tsx";

const SIZES = ["sm", "md", "lg"] as const;
const PLACES = [
  { value: "here", label: "This computer" },
  { value: "there", label: "Mac mini" },
];

function Line({ name, children }: { readonly name: string; readonly children: ReactNode }) {
  return (
    <div {...stylex.props(styles.line)}>
      <span {...stylex.props(styles.name)}>{name}</span>
      <div {...stylex.props(styles.row)}>{children}</div>
    </div>
  );
}

function Heights() {
  const [place, setPlace] = useState("here");
  const [text, setText] = useState("Ada");
  const [count, setCount] = useState<number | null>(3);
  return (
    <div {...stylex.props(styles.stack)}>
      {SIZES.map((size) => (
        <Line key={size} name={size}>
          <Button size={size}>Save</Button>
          <Button size={size} variant="secondary">
            Cancel
          </Button>
          <TextField size={size} value={text} onChange={(event) => setText(event.target.value)} aria-label="Name" xstyle={styles.field} />
          <Select size={size} options={PLACES} value={place} onChange={setPlace} aria-label="Computer" xstyle={styles.field} />
          <NumberInput size={size} value={count} onValueChange={setCount} aria-label="Days" />
          {size !== "lg" && <SegmentedControl size={size} aria-label="Place" options={PLACES} value={place} onChange={setPlace} />}
          {size !== "lg" && <IconButton size={size} icon={IconDotGrid1x3Horizontal} label="More" />}
        </Line>
      ))}
    </div>
  );
}

function Buttons() {
  const [open, setOpen] = useState(false);
  return (
    <div {...stylex.props(styles.stack)}>
      {(["primary", "secondary", "ghost", "destructive"] as const).map((variant) => (
        <Line key={variant} name={variant}>
          <Button variant={variant}>Save changes</Button>
          <Button variant={variant} icon={<Icon icon={IconPlusMedium} />}>
            Add
          </Button>
          <Button variant={variant} loading>
            Saving
          </Button>
          <Button variant={variant} disabled>
            Not now
          </Button>
        </Line>
      ))}
      <Line name="icon only">
        <IconButton icon={IconPencil} label="Edit" />
        <IconButton icon={IconPencil} label="Edit" pressed />
        <IconButton icon={IconPencil} label="Edit" disabled />
        <IconButton size="sm" icon={IconPencil} label="Edit" />
      </Line>
      <Line name="words only">
        <TextButton>Show all</TextButton>
        <TextButton size="md" open={open} onClick={() => setOpen(!open)}>
          Other ways
        </TextButton>
        <TextButton disabled>Not yet</TextButton>
      </Line>
    </div>
  );
}

const MODELS = Array.from({ length: 60 }, (_, i) => ({
  value: `model-${i}`,
  label: `Model ${i}`,
  group: i < 4 ? "Recommended" : "Others",
  description: i % 2 ? "Acme" : "Example",
}));

function Fields() {
  const [name, setName] = useState("Ada");
  const [day, setDay] = useState("2026-12-27");
  const [note, setNote] = useState("");
  const [place, setPlace] = useState("here");
  const [model, setModel] = useState("model-3");
  return (
    <div {...stylex.props(styles.columns)}>
      <TextField label="Name" hint="Shown to everyone here" value={name} onChange={(event) => setName(event.target.value)} clearable />
      <TextField label="Address" error="This address is taken" defaultValue="acme/app" />
      <TextField label="Command" hint="Runs on this computer" error="Enter a command" errorBeside />
      <TextField label="Token" optional placeholder="Paste it here" />
      <Field label="Computer" hint="Where its tasks run">
        {(control) => <Select {...control} options={PLACES} value={place} onChange={setPlace} />}
      </Field>
      <Field label="Model" hint="More than one can read through">
        {(control) => (
          <SearchSelect {...control} options={MODELS} value={model} onChange={setModel} searchPlaceholder="Search models" emptyText="Nothing found" />
        )}
      </Field>
      <DateField value={day} onChange={setDay} aria-label="Day" />
      <TextArea label="Note" value={note} onChange={(event) => setNote(event.target.value)} placeholder="What should it do?" />
      <TextField label="Not yours to change" value="Owner" disabled readOnly />
    </div>
  );
}

function Choices() {
  const [on, setOn] = useState(true);
  const [level, setLevel] = useState(40);
  const [days, setDays] = useState<string[]>(["mon"]);
  const [tab, setTab] = useState("one");
  const tabs = [
    { value: "one", label: "Overview" },
    { value: "two", label: "Files", count: 3 },
  ];
  return (
    <div {...stylex.props(styles.stack)}>
      <Line name="Switch">
        <Switch checked={on} onCheckedChange={setOn} aria-label="On" />
        <Switch size="sm" checked={on} onCheckedChange={setOn} aria-label="On, small" />
        <Switch checked={false} disabled aria-label="Off" />
      </Line>
      <Line name="Checkbox">
        <Checkbox checked={on} onCheckedChange={setOn} label="Tell me when it is done" />
        <Checkbox indeterminate label="Some of them" />
        <Checkbox disabled label="Not here" />
      </Line>
      <Line name="Slider">
        <Slider value={level} onValueChange={setLevel} aria-label="Level" xstyle={styles.field} />
      </Line>
      <Line name="ToggleGroup">
        <ToggleGroup
          aria-label="Days"
          value={days}
          onChange={setDays}
          items={[
            { value: "mon", label: "Mon" },
            { value: "tue", label: "Tue" },
            { value: "wed", label: "Wed" },
          ]}
        />
      </Line>
      {(["tray", "underline", "pill"] as const).map((variant) => (
        <Line key={variant} name={variant}>
          <SegmentedControl variant={variant} aria-label={variant} options={tabs} value={tab} onChange={setTab} />
        </Line>
      ))}
    </div>
  );
}

function Marks() {
  return (
    <div {...stylex.props(styles.stack)}>
      <Line name="Badge">
        {(["neutral", "info", "success", "warning", "danger", "purple"] as const).map((tone) => (
          <Badge key={tone} tone={tone}>
            {tone}
          </Badge>
        ))}
        <Badge count={12} />
      </Line>
      <Line name="StatusText">
        <StatusText tone="ok">Connected</StatusText>
        <StatusText tone="warn">Sign in again</StatusText>
        <StatusText>Offline</StatusText>
      </Line>
      <Line name="Dot">
        <Dot tone="new" />
        <Dot tone="wait" />
        <Dot tone="ok" />
        <Dot tone="idle" />
      </Line>
      <Line name="Kbd">
        <Kbd keys="⌘K" />
        <Kbd size="md" keys="⇧⌘P" />
      </Line>
      <Line name="Avatar">
        <Avatar name="Ada Lovelace" size={24} />
        <Avatar name="Grace Hopper" size={32} />
        <Avatar name="Oki" size={48} shape="square" />
      </Line>
      <Line name="Waiting">
        <Spinner />
        <span {...stylex.props(styles.field)}>
          <Progress value={64} label="Copied" />
        </span>
        <Skeleton width={160} />
      </Line>
    </div>
  );
}

function Cards() {
  const [open, setOpen] = useState(true);
  return (
    <div {...stylex.props(styles.columns)}>
      <Card>
        <CardHeader title="Weekly report" description="Every Friday at 17:00" action={<Switch size="sm" defaultChecked aria-label="On" />} />
        <CardContent>Reads the week’s tasks and writes one page about them.</CardContent>
      </Card>
      <Card selected>
        <CardHeader title="Selected" description="What the page beside it is about" />
      </Card>
      <Card flush>
        <CardRow onClick={() => {}}>Release rules</CardRow>
        <CardRow onClick={() => {}}>People</CardRow>
        <CardRow>Only read</CardRow>
      </Card>
      <Card flush>
        <CardRow roomy>
          <RowText title="Quiet hours" description="Nothing makes a sound from 22:00 to 8:00" />
          <Switch defaultChecked aria-label="Quiet hours" />
        </CardRow>
        <CardRow roomy>
          <RowText title="Sounds" off error="This computer has no sound output" />
          <Switch aria-label="Sounds" />
        </CardRow>
      </Card>
      <Card quiet>Calm and short. Says what is stuck first.</Card>
      <FoldBox title="Advanced" open={open} onToggle={() => setOpen((v) => !v)}>
        <CardRow>What most people leave as it is</CardRow>
      </FoldBox>
      <Notice>This folder is not under Git, so there are no branches to choose from.</Notice>
      <Notice problem detail="connect ECONNREFUSED 192.168.1.4:8080">
        The proxy did not answer.
      </Notice>
      <EmptyState title="Nothing here yet" text="What it finds will be listed here." action={<Button variant="secondary">Look again</Button>} />
    </div>
  );
}

const SCRIPT = "#!/bin/bash\nset -e\npnpm install --frozen-lockfile\n";

const PATCH = "@@ -3,3 +3,3 @@\n const top = row.top;\n-box.scrollTop = top;\n+box.scrollTop += row.top - top;\n return top;\n";

function Code() {
  const [script, setScript] = useState(SCRIPT);
  return (
    <div {...stylex.props(styles.columns)}>
      <CodeBlock code={"const shift = row.top - top;\nif (Math.abs(shift) >= 0.5) {\n  box.scrollTop += shift;\n}"} language="ts" showLineNumbers />
      <CodeBlock code={'{\n  "name": "acme/app",\n  "private": true\n}'} filename="a-very-long-name-that-does-not-fit-its-line.package.json" language="json" />
      <CodeBlock code={"Resolved 412 packages\nDone in 3.1s"} filename="prepare.log" />
      <CodeBlock code={"alice  home\nbob    away"} />
      <Card flush>
        <CodeHead filename="follow.ts" folder="apps/desktop/src/views/conversation/scroll">
          <CopyCodeButton code="follow.ts" label="Copy path" />
        </CodeHead>
        <DiffViewer file="follow.ts" patch={PATCH} />
      </Card>
      <CodeEditor value={script} onChange={setScript} minRows={4} ariaLabel="Script" />
    </div>
  );
}

const LONG_PATHS = [
  "/Users/me/.gooko/users/u78c62a07/jobs/faster-trip-search-c41e08/job_ab7cadd7.log",
  "~/Code/acme/app/worktrees/alice/desktop-paths-save-lang",
  "/Users/me/文稿/二〇二六年旅行计划/京都与大阪/第三天的行程（修改稿）.md",
  "/Users/me/Pictures/🎉 parties/2026/new-year/🎉🎂🎈 at Alice’s.jpeg",
  "~/Code/notes.md",
  "package.json",
  "design/a-very-long-name-that-does-not-fit-its-line-by-itself.excalidraw",
];

function Paths() {
  return (
    <Card quiet xstyle={styles.paths}>
      {LONG_PATHS.map((path) => (
        <PathText key={path} path={path} xstyle={styles.path} />
      ))}
    </Card>
  );
}

function Floating() {
  const [dialog, setDialog] = useState(false);
  const [alert, setAlert] = useState(false);
  return (
    <div {...stylex.props(styles.row)}>
      <DropdownMenu
        trigger={({ triggerProps }) => (
          <Button variant="secondary" {...triggerProps}>
            Menu
          </Button>
        )}
        items={[
          { label: "Edit", icon: IconPencil, shortcut: "⌘E" },
          { label: "Add below", icon: IconPlusMedium },
          { label: "Delete", icon: IconTrashCan, danger: true, divider: true },
        ]}
      />
      <Tooltip content="Opens beside the chat" shortcut="⌘\">
        <Button variant="secondary">Tooltip: rest on it</Button>
      </Tooltip>
      <Button variant="secondary" onClick={() => setDialog(true)}>
        Dialog
      </Button>
      <Button variant="secondary" onClick={() => setAlert(true)}>
        Question
      </Button>
      <Button variant="secondary" onClick={() => toast("Task archived", { action: { label: "Undo", onClick: () => {} } })}>
        Toast
      </Button>
      <Dialog
        open={dialog}
        onOpenChange={setDialog}
        title="Rename the task"
        description="The branch keeps its name."
        footer={<Button onClick={() => setDialog(false)}>Save</Button>}
      >
        <TextField label="Name" defaultValue="Tidy the panel" />
      </Dialog>
      <AlertDialog open={alert} onOpenChange={setAlert} title="Delete this routine?" description="What it wrote stays." confirmLabel="Delete" danger />
    </div>
  );
}

export const CONTROL_SECTIONS: readonly Section[] = [
  { title: "Heights", note: "Controls of one size stand in one line: 24, 28 and 32.", Body: Heights },
  { title: "Buttons", note: "One primary button in a place. Destructive only for what cannot be undone.", Body: Buttons },
  { title: "Fields", note: "The name above, one line below: a hint, or what is wrong. What is still empty says so beside the name.", Body: Fields },
  { title: "Choices", note: "A switch acts at once, a checkbox with the form around it.", Body: Choices },
  { title: "Marks", note: "At most one badge in a row; a normal state is plain text.", Body: Marks },
  { title: "Cards", note: "White with an edge for what can be pressed, gray without one for what is only read.", Body: Cards },
  { title: "Code", note: "One line over every piece of code: the language’s mark, its title, and copy at the right.", Body: Code },
  { title: "Paths", note: "Too long for its line, a path gives up its middle: the file or folder it leads to stays in view.", Body: Paths },
  { title: "Floating", note: "Menus, dialogs and messages. They come quickly and leave at once.", Body: Floating },
];

const styles = stylex.create({
  paths: { width: 300, gap: 8 },
  path: { fontSize: fontSize.small, lineHeight: lineHeight.small },
  stack: { display: "grid", gap: 16 },
  line: { display: "flex", alignItems: "center", gap: 16, minWidth: 0 },
  name: { flexShrink: 0, width: 88, fontSize: fontSize.small, lineHeight: lineHeight.small, color: colors.muted },
  row: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12, minWidth: 0 },
  field: { width: 160 },
  columns: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", alignItems: "start", gap: 20 },
});
