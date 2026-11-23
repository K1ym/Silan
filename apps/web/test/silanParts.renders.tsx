// Silan parts gallery for the renders project; `vp run theme:shots` writes
// parts-<themeId>-<mode>.png and overlays-<themeId>-<mode>.png per staged theme
// by mounting the ui primitives on the fake environment themes.
import type { ReactNode } from "react";

import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { setAppearanceMode, setTheme } from "~/hooks/useTheme";
import { Badge } from "~/components/ui/badge";
import { Button, InlineButton } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
  EmptyMedia,
} from "~/components/ui/empty";
import { Input } from "~/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { Kbd } from "~/components/ui/kbd";
import {
  Menu,
  MenuTrigger,
  MenuPopup,
  MenuItem,
  MenuCheckboxItem,
  MenuSeparator,
} from "~/components/ui/menu";
import {
  NumberField,
  NumberFieldGroup,
  NumberFieldInput,
  NumberFieldIncrement,
  NumberFieldDecrement,
} from "~/components/ui/number-field";
import { Popover, PopoverTrigger, PopoverPopup } from "~/components/ui/popover";
import { RadioGroup, Radio } from "~/components/ui/radio-group";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectPopup,
  SelectItem,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
} from "~/components/ui/table";
import { Textarea } from "~/components/ui/textarea";
import { ToastProvider, toastManager } from "~/components/ui/toast";
import { ToggleGroup, Toggle } from "~/components/ui/toggle-group";
import { TooltipProvider, Tooltip, TooltipTrigger, TooltipPopup } from "~/components/ui/tooltip";
import { CUSTOM_THEMES_STORAGE_KEY, invalidateCustomThemes } from "~/themePalette";
import { fakeTimers, render } from "./render";

// scripts/theme-shots.ts writes the merged --theme files to this gitignored path.
const themeModules = import.meta.glob<unknown>("../../../.t3/theme-shots/themes.json", {
  eager: true,
  import: "default",
});

const SHOTS_DIR = "../../../.t3/theme-shots";

await page.viewport(1440, 900);

interface CandidateTheme {
  readonly id: string;
  readonly label?: string;
  readonly appearance?: string;
}

const stagedThemes: unknown = Object.values(themeModules)[0];
const candidates = (Array.isArray(stagedThemes) ? stagedThemes : [])
  .filter(
    (theme): theme is CandidateTheme =>
      typeof theme === "object" &&
      theme !== null &&
      typeof (theme as CandidateTheme).id === "string",
  )
  .map((theme) => theme.id);

if (candidates.length > 0) {
  window.localStorage.setItem(CUSTOM_THEMES_STORAGE_KEY, JSON.stringify(stagedThemes));
  invalidateCustomThemes();
}

const BUTTON_VARIANTS = [
  "default",
  "secondary",
  "outline",
  "destructive",
  "destructive-outline",
  "ghost",
  "ghost-muted",
  "ghost-destructive",
  "warning-outline",
  "glass",
  "link",
] as const;

const BADGE_VARIANTS = [
  "default",
  "secondary",
  "outline",
  "error",
  "info",
  "success",
  "warning",
  "destructive",
] as const;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="font-medium text-muted-foreground text-xs">{label}</span>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

function PartsGallery() {
  return (
    <div className="flex h-[900px] w-[1440px] flex-col gap-4 overflow-hidden bg-background p-6 text-foreground">
      <div className="grid grid-cols-3 gap-6">
        <div className="flex flex-col gap-3">
          <Row label="Button">
            {BUTTON_VARIANTS.map((variant) => (
              <Button key={variant} variant={variant}>
                {variant}
              </Button>
            ))}
            <Button disabled variant="default">
              disabled
            </Button>
          </Row>
          <Row label="Button sm / icon">
            {(["default", "secondary", "outline", "ghost"] as const).map((variant) => (
              <Button key={variant} size="sm" variant={variant}>
                {variant}
              </Button>
            ))}
            <Button aria-label="Add" size="icon-sm" variant="ghost">
              +
            </Button>
            <Button aria-label="Add" size="icon-sm" variant="default">
              +
            </Button>
          </Row>
          <Row label="InlineButton">
            <InlineButton tone="default">default</InlineButton>
            <InlineButton tone="muted">muted</InlineButton>
            <InlineButton tone="destructive">destructive</InlineButton>
          </Row>
          <Row label="Badge">
            {BADGE_VARIANTS.map((variant) => (
              <Badge key={variant} variant={variant}>
                {variant}
              </Badge>
            ))}
          </Row>
          <Row label="Kbd">
            <Kbd>⌘K</Kbd>
            <Kbd>Esc</Kbd>
          </Row>
        </div>
        <div className="flex flex-col gap-3">
          <Row label="Input">
            <Input className="w-56" placeholder="Placeholder" />
            <Input className="w-56" defaultValue="Filled" />
          </Row>
          <Row label="Textarea">
            <Textarea className="w-56" placeholder="Write a note" />
          </Row>
          <Row label="InputGroup">
            <InputGroup className="w-56">
              <InputGroupAddon>@</InputGroupAddon>
              <InputGroupInput placeholder="handle" />
            </InputGroup>
          </Row>
          <Row label="NumberField">
            <NumberField className="w-56" defaultValue={3}>
              <NumberFieldGroup>
                <NumberFieldDecrement />
                <NumberFieldInput />
                <NumberFieldIncrement />
              </NumberFieldGroup>
            </NumberField>
          </Row>
          <Row label="Select">
            <Select defaultValue="beta">
              <SelectTrigger className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="beta">Beta</SelectItem>
                <SelectItem value="stable">Stable</SelectItem>
              </SelectPopup>
            </Select>
          </Row>
          <Row label="Switch / Checkbox / Radio">
            <Switch defaultChecked />
            <Switch />
            <Checkbox defaultChecked aria-label="checked" />
            <Checkbox aria-label="unchecked" />
            <RadioGroup defaultValue="a" className="flex items-center gap-2">
              <Radio aria-label="a" value="a" />
              <Radio aria-label="b" value="b" />
            </RadioGroup>
          </Row>
          <Row label="ToggleGroup / Toggle">
            <ToggleGroup defaultValue={["left"]} multiple>
              <Toggle value="left">Left</Toggle>
              <Toggle value="center">Center</Toggle>
              <Toggle value="right">Right</Toggle>
            </ToggleGroup>
            <Toggle defaultPressed>Toggle</Toggle>
          </Row>
        </div>
        <div className="flex flex-col gap-3">
          <Row label="Empty">
            <Empty className="w-72">
              <EmptyHeader>
                <EmptyMedia variant="icon">◌</EmptyMedia>
                <EmptyTitle>No threads yet</EmptyTitle>
                <EmptyDescription>Start a thread to see it here.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          </Row>
          <Row label="Table">
            <Table className="w-72">
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>State</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {["alpha", "beta", "gamma"].map((name, index) => (
                  <TableRow key={name} data-state={index === 1 ? "selected" : undefined}>
                    <TableCell>{name}</TableCell>
                    <TableCell>{index === 1 ? "selected" : "idle"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Row>
          <Row label="Skeleton / Spinner">
            <div className="flex w-72 flex-col gap-2">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-8 w-1/2" />
            </div>
            <Spinner />
          </Row>
        </div>
      </div>
      <Row label="Overlays (controlled open)">
        <Menu open>
          <MenuTrigger render={<Button variant="outline">Open menu</Button>} />
          <MenuPopup>
            <MenuItem>New thread</MenuItem>
            <MenuCheckboxItem checked>Show timestamps</MenuCheckboxItem>
            <MenuSeparator />
            <MenuItem variant="destructive">Delete thread</MenuItem>
          </MenuPopup>
        </Menu>
        <Popover open>
          <PopoverTrigger render={<Button variant="secondary">Open popover</Button>} />
          <PopoverPopup className="w-64 p-3" side="top">
            <div className="flex flex-col gap-2 text-sm">
              <span className="font-medium">Popover title</span>
              <span className="text-muted-foreground">Popover body copy sits here.</span>
            </div>
          </PopoverPopup>
        </Popover>
        <TooltipProvider>
          <Tooltip open>
            <TooltipTrigger render={<Button variant="ghost">Hover me</Button>} />
            <TooltipPopup>Tooltip text</TooltipPopup>
          </Tooltip>
        </TooltipProvider>
      </Row>
    </div>
  );
}

function OverlaysGallery() {
  return (
    <div className="relative h-[900px] w-[1440px] bg-background p-6 text-foreground">
      <ToastProvider>
        <Dialog open>
          <DialogPopup className="w-96">
            <DialogTitle>Discard draft?</DialogTitle>
            <DialogDescription>
              The draft message will be lost when the thread closes.
            </DialogDescription>
            <DialogFooter>
              <Button variant="secondary">Keep draft</Button>
              <Button variant="default">Discard</Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      </ToastProvider>
    </div>
  );
}

async function shot(fileStem: string, ui: ReactNode, { withRouter = false } = {}) {
  using _clock = fakeTimers({ toFake: ["Date"], now: new Date("2026-03-18T09:00:30.000Z") });
  const container = document.createElement("div");
  container.style.cssText = "height: 900px; width: 1440px;";
  await using _screen = await render(ui, { container, router: withRouter ? "/" : false });
  await document.fonts.ready;
  await vi.waitFor(() => {
    expect(document.querySelector("[data-slot]")).not.toBeNull();
  });
  await page.screenshot({ path: `${SHOTS_DIR}/${fileStem}.png` });
}

let previousToastId: ReturnType<typeof toastManager.add> | undefined;

for (const themeId of ["t3-chat", ...candidates]) {
  for (const appearance of ["light", "dark"] as const) {
    it(`parts ${themeId} ${appearance}`, async () => {
      setTheme(themeId);
      setAppearanceMode(appearance);
      await shot(`parts-${themeId}-${appearance}`, <PartsGallery />);
    });
    it(`overlays ${themeId} ${appearance}`, async () => {
      setTheme(themeId);
      setAppearanceMode(appearance);
      if (previousToastId !== undefined) toastManager.close(previousToastId);
      previousToastId = toastManager.add({
        type: "info",
        title: "Draft saved",
        description: "2 minutes ago",
      });
      await shot(`overlays-${themeId}-${appearance}`, <OverlaysGallery />, {
        withRouter: true,
      });
    });
  }
}
