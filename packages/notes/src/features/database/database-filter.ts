import type {
  DatabaseProperty,
  DatabaseView,
  FilterOperator,
  NotePage,
  PropertyType,
  ViewFilterCombinator,
  ViewFilterGroup,
  ViewFilterRule,
} from "../../core/types.ts";

export const FILTER_OPERATOR_LABELS: Record<FilterOperator, string> = {
  eq: "is",
  neq: "is not",
  contains: "contains",
  not_contains: "does not contain",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  is_empty: "is empty",
  is_not_empty: "is not empty",
};

export function parseNumberValue(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatNumberValue(value: unknown): string {
  const parsed = parseNumberValue(value);
  if (parsed === null) return typeof value === "string" ? value.trim() : "";
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 }).format(parsed);
}

export function isCheckboxChecked(value: unknown): boolean {
  return value === true || value === "true" || value === "1";
}

export function filterOperatorsFor(type: PropertyType | "title"): readonly FilterOperator[] {
  if (type === "number") {
    return ["eq", "neq", "gt", "gte", "lt", "lte", "is_empty", "is_not_empty"];
  }
  if (type === "checkbox") {
    return ["eq"];
  }
  if (type === "status") {
    return ["eq", "neq"];
  }
  if (type === "select") {
    return ["eq", "neq", "is_empty", "is_not_empty"];
  }
  if (type === "multi_select" || type === "relation") {
    return ["contains", "not_contains", "is_empty", "is_not_empty"];
  }
  if (type === "date") {
    return ["eq", "neq", "gt", "gte", "lt", "lte", "is_empty", "is_not_empty"];
  }
  return ["contains", "not_contains", "eq", "neq", "is_empty", "is_not_empty"];
}

export function operatorNeedsValue(operator: FilterOperator): boolean {
  return operator !== "is_empty" && operator !== "is_not_empty";
}

export function defaultOperatorFor(type: PropertyType | "title"): FilterOperator {
  return filterOperatorsFor(type)[0] ?? "contains";
}

export function normalizeFilterGroup(
  view: Pick<DatabaseView, "filter" | "filters">,
  properties: readonly DatabaseProperty[],
  titleColumnId: string,
  canFilter: (property: Pick<DatabaseProperty, "type">) => boolean,
): ViewFilterGroup {
  const propById = new Map(properties.map((property) => [property.id, property]));
  const isValidTarget = (propertyId: string) => {
    if (propertyId === titleColumnId) return true;
    const property = propById.get(propertyId);
    return Boolean(property && canFilter(property));
  };

  if (view.filters && Array.isArray(view.filters.rules)) {
    const combinator: ViewFilterCombinator = view.filters.combinator === "or" ? "or" : "and";
    const rules = view.filters.rules.filter(
      (rule): rule is ViewFilterRule =>
        Boolean(rule) &&
        typeof rule.id === "string" &&
        typeof rule.property_id === "string" &&
        isValidTarget(rule.property_id),
    );
    return { combinator, rules };
  }

  if (view.filter && isValidTarget(view.filter.property_id)) {
    const property = propById.get(view.filter.property_id);
    return {
      combinator: "and",
      rules: [
        {
          id: "legacy",
          property_id: view.filter.property_id,
          operator: property?.type === "multi_select" ? "contains" : "eq",
          value: view.filter.value,
        },
      ],
    };
  }

  return { combinator: "and", rules: [] };
}

export function evaluateFilterRule(
  page: NotePage,
  rule: ViewFilterRule,
  properties: readonly DatabaseProperty[],
  titleColumnId: string,
  readPropertyValue: (row: NotePage, property: DatabaseProperty) => string,
  readPropertyValues: (
    row: Pick<NotePage, "properties">,
    property: Pick<DatabaseProperty, "id">,
  ) => string[],
): boolean {
  if (rule.property_id === titleColumnId) {
    const actual = page.title.trim();
    if (rule.operator === "is_empty") return actual.length === 0;
    if (rule.operator === "is_not_empty") return actual.length > 0;
    const expected = (rule.value ?? "").trim();
    if (!expected) return true;
    const left = actual.toLocaleLowerCase();
    const right = expected.toLocaleLowerCase();
    if (rule.operator === "eq") return left === right;
    if (rule.operator === "neq") return left !== right;
    if (rule.operator === "not_contains") return !left.includes(right);
    return left.includes(right);
  }

  const property = properties.find((item) => item.id === rule.property_id);
  if (!property) return true;
  const raw = page.properties?.[property.id];

  if (property.type === "number") {
    const actual = parseNumberValue(raw);
    if (rule.operator === "is_empty") return actual === null;
    if (rule.operator === "is_not_empty") return actual !== null;
    const target = parseNumberValue(rule.value);
    if (target === null) return true;
    if (actual === null) return rule.operator === "neq";
    switch (rule.operator) {
      case "eq":
        return actual === target;
      case "neq":
        return actual !== target;
      case "gt":
        return actual > target;
      case "gte":
        return actual >= target;
      case "lt":
        return actual < target;
      case "lte":
        return actual <= target;
      default:
        return true;
    }
  }

  if (property.type === "checkbox") {
    const actual = isCheckboxChecked(raw);
    if (rule.operator === "is_empty") return !actual;
    if (rule.operator === "is_not_empty") return actual;
    const expected = rule.value === "true";
    return rule.operator === "neq" ? actual !== expected : actual === expected;
  }

  if (property.type === "multi_select" || property.type === "relation") {
    const values = readPropertyValues(page, property);
    if (rule.operator === "is_empty") return values.length === 0;
    if (rule.operator === "is_not_empty") return values.length > 0;
    const expected = (rule.value ?? "").trim();
    if (!expected) return true;
    return rule.operator === "not_contains"
      ? !values.includes(expected)
      : values.includes(expected);
  }

  if (property.type === "status" || property.type === "select") {
    const actual = readPropertyValue(page, property);
    if (rule.operator === "is_empty") return actual.trim().length === 0;
    if (rule.operator === "is_not_empty") return actual.trim().length > 0;
    const expected = (rule.value ?? "").trim();
    if (!expected) return true;
    return rule.operator === "neq" ? actual !== expected : actual === expected;
  }

  if (property.type === "date") {
    const actual = readPropertyValue(page, property).slice(0, 10);
    if (rule.operator === "is_empty") return actual.length === 0;
    if (rule.operator === "is_not_empty") return actual.length > 0;
    const expected = (rule.value ?? "").slice(0, 10);
    if (!expected) return true;
    if (!actual) return rule.operator === "neq";
    switch (rule.operator) {
      case "eq":
        return actual === expected;
      case "neq":
        return actual !== expected;
      case "gt":
        return actual > expected;
      case "gte":
        return actual >= expected;
      case "lt":
        return actual < expected;
      case "lte":
        return actual <= expected;
      default:
        return true;
    }
  }

  const actual = readPropertyValue(page, property).trim();
  if (rule.operator === "is_empty") return actual.length === 0;
  if (rule.operator === "is_not_empty") return actual.length > 0;
  const expected = (rule.value ?? "").trim();
  if (!expected) return true;
  const left = actual.toLocaleLowerCase();
  const right = expected.toLocaleLowerCase();
  if (rule.operator === "eq") return left === right;
  if (rule.operator === "neq") return left !== right;
  if (rule.operator === "not_contains") return !left.includes(right);
  return left.includes(right);
}

export function evaluateFilterGroup(
  page: NotePage,
  group: ViewFilterGroup,
  properties: readonly DatabaseProperty[],
  titleColumnId: string,
  readPropertyValue: (row: NotePage, property: DatabaseProperty) => string,
  readPropertyValues: (
    row: Pick<NotePage, "properties">,
    property: Pick<DatabaseProperty, "id">,
  ) => string[],
): boolean {
  if (!group.rules.length) return true;
  if (group.combinator === "or") {
    return group.rules.some((rule) =>
      evaluateFilterRule(
        page,
        rule,
        properties,
        titleColumnId,
        readPropertyValue,
        readPropertyValues,
      ),
    );
  }
  return group.rules.every((rule) =>
    evaluateFilterRule(
      page,
      rule,
      properties,
      titleColumnId,
      readPropertyValue,
      readPropertyValues,
    ),
  );
}
