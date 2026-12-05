// Pure, framework-free view-overlay model for the spreadsheet applet.
// `configJson` (stored opaquely by the engine) is owned here.

export type FilterOp =
  | "eq" | "neq" | "contains" | "notContains"
  | "gt" | "gte" | "lt" | "lte"
  | "isEmpty" | "isNotEmpty";

export interface FilterRule { col: number; op: FilterOp; value?: string; }
export interface SortRule { col: number; dir: "asc" | "desc"; }

export interface ViewConfig {
  v: 1;
  sorts: SortRule[];
  filters: FilterRule[];
  frozenRows: number;
  /** Unknown top-level keys retained verbatim for forward-compat. */
  rest?: Record<string, unknown>;
}

export type ViewQuery = Pick<ViewConfig, "sorts" | "filters">;

export const EMPTY_VIEW: ViewConfig = { v: 1, sorts: [], filters: [], frozenRows: 0 };

const KNOWN_OPS: ReadonlySet<string> = new Set<FilterOp>([
  "eq", "neq", "contains", "notContains", "gt", "gte", "lt", "lte", "isEmpty", "isNotEmpty",
]);

export function parseViewConfig(json: string | null | undefined): ViewConfig {
  if (!json) return { ...EMPTY_VIEW };
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { ...EMPTY_VIEW };
  }
  if (!raw || typeof raw !== "object") return { ...EMPTY_VIEW };
  const obj = raw as Record<string, unknown>;

  const sorts: SortRule[] = Array.isArray(obj.sorts)
    ? (obj.sorts as unknown[]).flatMap((s) => {
        if (!s || typeof s !== "object") return [];
        const o = s as Record<string, unknown>;
        if (typeof o.col !== "number" || !Number.isSafeInteger(o.col) || o.col < 0) return [];
        return [{ col: o.col, dir: o.dir === "desc" ? "desc" : "asc" } as SortRule];
      })
    : [];

  const filters: FilterRule[] = Array.isArray(obj.filters)
    ? (obj.filters as unknown[]).flatMap((f) => {
        if (!f || typeof f !== "object") return [];
        const o = f as Record<string, unknown>;
        if (typeof o.col !== "number" || !Number.isSafeInteger(o.col) || o.col < 0
          || typeof o.op !== "string" || !KNOWN_OPS.has(o.op)) return [];
        const rule: FilterRule = { col: o.col, op: o.op as FilterOp };
        if (typeof o.value === "string") rule.value = o.value;
        return [rule];
      })
    : [];

  const frozenRows = typeof obj.frozenRows === "number" && obj.frozenRows > 0
    ? Math.floor(obj.frozenRows) : 0;

  const { v: _v, sorts: _s, filters: _f, frozenRows: _fr, ...rest } = obj;
  const cfg: ViewConfig = { v: 1, sorts, filters, frozenRows };
  if (Object.keys(rest).length > 0) cfg.rest = rest;
  return cfg;
}

export function serializeViewConfig(cfg: ViewConfig): string {
  const out: Record<string, unknown> = {
    v: 1,
    sorts: cfg.sorts,
    filters: cfg.filters,
    frozenRows: cfg.frozenRows,
    ...(cfg.rest ?? {}),
  };
  return JSON.stringify(out);
}

export function isEmptyView(cfg: ViewConfig): boolean {
  return cfg.sorts.length === 0 && cfg.filters.length === 0;
}
