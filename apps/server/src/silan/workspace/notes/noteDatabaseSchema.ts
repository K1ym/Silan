import type { SilanCreateNoteDatabaseInput } from "@t3tools/contracts/silan/notes";
import type {
  DatabaseConfig,
  DatabaseProperty,
  DatabaseView,
  OptionColor,
  PropertyValue,
  StatusGroup,
  StatusOption,
} from "@t3tools/notes/core/types";
import {
  DEFAULT_STATUS_OPTIONS,
  STATUS_GROUPS,
  TITLE_COLUMN,
  statusOptions,
  viewKindLabel,
} from "@t3tools/notes/database/database-model";

const DEFAULT_OPTION_PALETTE: ReadonlyArray<OptionColor> = [
  "blue",
  "green",
  "orange",
  "purple",
  "pink",
  "yellow",
  "red",
  "brown",
  "gray",
];
const GROUP_RANK: Readonly<Record<StatusGroup, number>> = { todo: 0, progress: 1, complete: 2 };
const GROUP_DEFAULT_COLOR: Readonly<Record<StatusGroup, OptionColor>> = Object.fromEntries(
  STATUS_GROUPS.map((g) => [g.group, g.color]),
) as Readonly<Record<StatusGroup, OptionColor>>;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PAGE_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const [y = 0, m = 0, d = 0] = value.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1) return false;
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const maxDay = m === 2 ? (leap ? 29 : 28) : m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31;
  return d <= maxDay;
}

function uniqueName(taken: Set<string>, base: string): string {
  const clean = base.trim() || "View";
  if (!taken.has(clean.toLowerCase())) {
    taken.add(clean.toLowerCase());
    return clean;
  }
  let suffix = 2;
  while (taken.has(`${clean} ${suffix}`.toLowerCase())) suffix += 1;
  const named = `${clean} ${suffix}`;
  taken.add(named.toLowerCase());
  return named;
}

export function buildDatabaseConfig(input: {
  readonly titleName?: string | undefined;
  readonly properties?: SilanCreateNoteDatabaseInput["properties"];
  readonly views?: SilanCreateNoteDatabaseInput["views"];
}): DatabaseConfig | null {
  const properties: DatabaseProperty[] = [];
  const usedPropIds = new Set<string>([TITLE_COLUMN]);

  for (const [index, rawProp] of (input.properties ?? []).entries()) {
    const id = rawProp.id ?? `prop_${index + 1}`;
    if (usedPropIds.has(id)) return null;
    usedPropIds.add(id);
    const name = rawProp.name.trim();
    if (!name) return null;

    if (rawProp.type === "select" || rawProp.type === "multi_select") {
      const seenNames = new Set<string>();
      const options: Array<{ name: string; color: OptionColor }> = [];
      for (const [optIdx, rawOpt] of (rawProp.options ?? []).entries()) {
        const optName = rawOpt.name.trim();
        if (!optName || seenNames.has(optName.toLowerCase())) continue;
        seenNames.add(optName.toLowerCase());
        options.push({
          name: optName,
          color: rawOpt.color ?? DEFAULT_OPTION_PALETTE[optIdx % DEFAULT_OPTION_PALETTE.length]!,
        });
      }
      properties.push({ id, name, type: rawProp.type, options });
      continue;
    }

    if (rawProp.type === "status") {
      let builtOptions: StatusOption[];
      if (rawProp.options && rawProp.options.length > 0) {
        const seenIds = new Set<string>();
        const seenNames = new Set<string>();
        const rawList = rawProp.options;
        const collected: StatusOption[] = [];
        for (const [optIdx, rawOpt] of rawList.entries()) {
          const optName = rawOpt.name.trim();
          if (!optName || seenNames.has(optName.toLowerCase())) continue;
          seenNames.add(optName.toLowerCase());
          const group: StatusGroup =
            rawOpt.group ??
            (optIdx === 0 ? "todo" : optIdx === rawList.length - 1 ? "complete" : "progress");
          let optId = rawOpt.id ?? `status_${optIdx + 1}`;
          let suffix = 2;
          while (seenIds.has(optId)) {
            optId = `${rawOpt.id ?? `status_${optIdx + 1}`}_${suffix}`;
            suffix += 1;
          }
          seenIds.add(optId);
          collected.push({
            id: optId,
            name: optName,
            color: rawOpt.color ?? GROUP_DEFAULT_COLOR[group],
            group,
          });
        }
        if (collected.length === 0) return null;
        builtOptions = collected.toSorted((a, b) => GROUP_RANK[a.group] - GROUP_RANK[b.group]);
      } else {
        builtOptions = [...DEFAULT_STATUS_OPTIONS];
      }
      let defaultStatusId: string | undefined;
      if (rawProp.defaultStatus !== undefined) {
        const needle = rawProp.defaultStatus.trim().toLowerCase();
        const found = builtOptions.find(
          (o) => o.id.toLowerCase() === needle || o.name.trim().toLowerCase() === needle,
        );
        if (!found) return null;
        defaultStatusId = found.id;
      }
      properties.push({
        id,
        name,
        type: "status",
        status_options: builtOptions,
        ...(defaultStatusId !== undefined ? { default_status: defaultStatusId } : {}),
      });
      continue;
    }

    properties.push({ id, name, type: rawProp.type });
  }

  const findProp = (ref: string): DatabaseProperty | undefined => {
    const trimmed = ref.trim();
    const lower = trimmed.toLowerCase();
    return (
      properties.find((p) => p.id === trimmed) ??
      properties.find((p) => p.name === trimmed) ??
      properties.find((p) => p.name.trim().toLowerCase() === lower)
    );
  };

  const nextAutoPropId = (base: string): string => {
    let candidate = base;
    let suffix = 2;
    while (usedPropIds.has(candidate)) {
      candidate = `${base}_${suffix}`;
      suffix += 1;
    }
    usedPropIds.add(candidate);
    return candidate;
  };

  const rawViews =
    input.views && input.views.length > 0 ? input.views : [{ kind: "table" as const }];
  const views: DatabaseView[] = [];
  const takenViewNames = new Set<string>();

  for (const [index, rawView] of rawViews.entries()) {
    const view: DatabaseView = {
      id: `view_${index + 1}`,
      name: uniqueName(takenViewNames, rawView.name ?? viewKindLabel(rawView.kind)),
      kind: rawView.kind,
    };

    if (rawView.kind === "board") {
      let groupProp: DatabaseProperty | undefined;
      if (rawView.groupBy !== undefined) {
        groupProp = findProp(rawView.groupBy);
        if (
          !groupProp ||
          (groupProp.type !== "status" &&
            !(groupProp.type === "select" && (groupProp.options?.length ?? 0) > 0))
        ) {
          return null;
        }
      } else {
        groupProp = properties.find(
          (p) => p.type === "status" || (p.type === "select" && (p.options?.length ?? 0) > 0),
        );
        if (!groupProp) {
          groupProp = {
            id: nextAutoPropId("prop_status"),
            name: "Status",
            type: "status",
            status_options: [...DEFAULT_STATUS_OPTIONS],
          };
          properties.push(groupProp);
        }
      }
      view.group_by = groupProp.id;
    }

    if (rawView.kind === "calendar") {
      let dateProp: DatabaseProperty | undefined;
      if (rawView.dateBy !== undefined) {
        dateProp = findProp(rawView.dateBy);
        if (!dateProp || dateProp.type !== "date") return null;
      } else {
        dateProp = properties.find((p) => p.type === "date");
        if (!dateProp) {
          dateProp = { id: nextAutoPropId("prop_date"), name: "Date", type: "date" };
          properties.push(dateProp);
        }
      }
      view.date_by = dateProp.id;
    }

    if (rawView.kind === "gallery") {
      view.card_preview = rawView.cardPreview ?? "content";
    } else if (rawView.cardPreview !== undefined) {
      view.card_preview = rawView.cardPreview;
    }

    if (rawView.cardProperties !== undefined) {
      const resolvedCardProps: string[] = [];
      for (const ref of rawView.cardProperties) {
        const matched = findProp(ref);
        if (!matched) return null;
        if (!resolvedCardProps.includes(matched.id)) resolvedCardProps.push(matched.id);
      }
      view.card_properties = resolvedCardProps;
    }

    views.push(view);
  }

  return {
    properties,
    views,
    ...(input.titleName?.trim() ? { title_name: input.titleName.trim() } : {}),
  };
}

export function resolveDatabaseRowProperties(
  config: DatabaseConfig,
  raw: Readonly<Record<string, string | number | boolean | ReadonlyArray<string> | null>>,
): Record<string, PropertyValue> | null {
  const byId = new Map<string, DatabaseProperty>();
  const byName = new Map<string, DatabaseProperty>();
  const byLowerName = new Map<string, DatabaseProperty>();
  for (const prop of config.properties) {
    byId.set(prop.id, prop);
    byName.set(prop.name, prop);
    const lower = prop.name.trim().toLowerCase();
    if (!byLowerName.has(lower)) byLowerName.set(lower, prop);
  }

  const resolved: Record<string, PropertyValue> = {};
  for (const [key, value] of Object.entries(raw)) {
    const prop = byId.get(key) ?? byName.get(key) ?? byLowerName.get(key.trim().toLowerCase());
    if (!prop) return null;

    if (value === null) {
      resolved[prop.id] = prop.type === "multi_select" || prop.type === "relation" ? [] : "";
      continue;
    }

    switch (prop.type) {
      case "status": {
        if (typeof value !== "string") return null;
        const trimmed = value.trim();
        if (!trimmed) {
          resolved[prop.id] = "";
          break;
        }
        const lower = trimmed.toLowerCase();
        const opts = statusOptions(prop);
        const match =
          opts.find((o) => o.id === trimmed || o.name === trimmed) ??
          opts.find((o) => o.id.toLowerCase() === lower || o.name.trim().toLowerCase() === lower);
        if (!match) return null;
        resolved[prop.id] = match.name;
        break;
      }
      case "select": {
        if (typeof value !== "string") return null;
        const trimmed = value.trim();
        if (!trimmed) {
          resolved[prop.id] = "";
          break;
        }
        const opts = prop.options ?? [];
        if (opts.length > 0) {
          const lower = trimmed.toLowerCase();
          const match =
            opts.find((o) => o.name === trimmed) ??
            opts.find((o) => o.name.trim().toLowerCase() === lower);
          if (!match) return null;
          resolved[prop.id] = match.name;
        } else {
          resolved[prop.id] = trimmed;
        }
        break;
      }
      case "multi_select": {
        const items =
          typeof value === "string"
            ? value.trim()
              ? [value]
              : []
            : Array.isArray(value)
              ? value
              : null;
        if (items === null) return null;
        const opts = prop.options ?? [];
        const chosen: string[] = [];
        for (const item of items) {
          const trimmed = item.trim();
          if (!trimmed) continue;
          let canonical = trimmed;
          if (opts.length > 0) {
            const lower = trimmed.toLowerCase();
            const match =
              opts.find((o) => o.name === trimmed) ??
              opts.find((o) => o.name.trim().toLowerCase() === lower);
            if (!match) return null;
            canonical = match.name;
          }
          if (!chosen.includes(canonical)) chosen.push(canonical);
        }
        resolved[prop.id] = chosen;
        break;
      }
      case "number": {
        if (typeof value === "number") {
          if (!Number.isFinite(value)) return null;
          resolved[prop.id] = String(value);
        } else if (typeof value === "string") {
          const trimmed = value.trim();
          if (!trimmed) {
            resolved[prop.id] = "";
          } else {
            const parsed = Number(trimmed);
            if (!Number.isFinite(parsed)) return null;
            resolved[prop.id] = String(parsed);
          }
        } else {
          return null;
        }
        break;
      }
      case "checkbox": {
        if (typeof value === "boolean") {
          resolved[prop.id] = value ? "true" : "";
        } else if (typeof value === "string") {
          const lower = value.trim().toLowerCase();
          if (lower === "true" || lower === "1" || lower === "yes") resolved[prop.id] = "true";
          else if (lower === "" || lower === "false" || lower === "0" || lower === "no") {
            resolved[prop.id] = "";
          } else {
            return null;
          }
        } else {
          return null;
        }
        break;
      }
      case "date": {
        if (typeof value !== "string") return null;
        const trimmed = value.trim();
        if (trimmed && !isValidIsoDate(trimmed)) return null;
        resolved[prop.id] = trimmed;
        break;
      }
      case "relation": {
        const items =
          typeof value === "string"
            ? value.trim()
              ? [value]
              : []
            : Array.isArray(value)
              ? value
              : null;
        if (items === null) return null;
        const ids: string[] = [];
        for (const item of items) {
          const trimmed = item.trim();
          if (!trimmed) continue;
          if (!PAGE_ID_RE.test(trimmed)) return null;
          if (!ids.includes(trimmed)) ids.push(trimmed);
        }
        resolved[prop.id] = ids;
        break;
      }
      case "text": {
        if (typeof value !== "string") return null;
        resolved[prop.id] = value;
        break;
      }
      default:
        return null;
    }
  }
  return resolved;
}
