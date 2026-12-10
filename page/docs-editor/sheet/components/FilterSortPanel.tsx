// Controlled filter + sort + frozen-rows editor for a spreadsheet view.
// Pure presentation: reads the current ViewConfig and emits a new one via
// onChange. ViewsMenu owns the per-sheet atom and persistence.
import {
  Select, SelectTrigger, SelectValue, SelectContent, SelectItem,
  Input, Button,
} from "@rightplace/ui";
import { Plus, X } from "lucide-react";
import { colToLetter } from "../lib/cell-utils.js";
import type { FilterOp, FilterRule, SortRule, ViewConfig } from "../lib/viewConfig.js";

const OP_LABELS: Record<FilterOp, string> = {
  eq: "equals", neq: "not equals", contains: "contains", notContains: "does not contain",
  gt: "greater than", gte: "≥", lt: "less than", lte: "≤",
  isEmpty: "is empty", isNotEmpty: "is not empty",
};
const OP_ORDER: FilterOp[] = [
  "contains", "notContains", "eq", "neq", "gt", "gte", "lt", "lte", "isEmpty", "isNotEmpty",
];
const VALUELESS: ReadonlySet<FilterOp> = new Set<FilterOp>(["isEmpty", "isNotEmpty"]);

export interface FilterSortPanelProps {
  config: ViewConfig;
  colCount: number;
  onChange: (next: ViewConfig) => void;
}

export default function FilterSortPanel({ config, colCount, onChange }: FilterSortPanelProps) {
  const colOptions = Array.from({ length: Math.max(colCount, 1) }, (_, i) => i);

  const setFilters = (filters: FilterRule[]) => onChange({ ...config, filters });
  const setSorts = (sorts: SortRule[]) => onChange({ ...config, sorts });

  return (
    <div className="comp-spreadsheet-filter-sort-panel flex flex-col gap-4">
      {/* Filters */}
      <div className="comp-spreadsheet-filter-sort-panel__section">
        <div className="comp-spreadsheet-filter-sort-panel__heading opacity-70 mb-2">
          Filters (all must match)
        </div>
        {config.filters.map((f, i) => (
          <div key={i} className="comp-spreadsheet-filter-sort-panel__row flex items-center gap-2 mb-2">
            <Select value={String(f.col)} onValueChange={(v) => {
              const next = [...config.filters]; next[i] = { ...f, col: Number(v) }; setFilters(next);
            }}>
              <SelectTrigger size="sm" className="comp-spreadsheet-filter-sort-panel__col w-16">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {colOptions.map((c) => <SelectItem key={c} value={String(c)}>{colToLetter(c)}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={f.op} onValueChange={(v) => {
              const next = [...config.filters];
              const op = v as FilterOp;
              next[i] = { ...f, op, value: VALUELESS.has(op) ? undefined : (f.value ?? "") };
              setFilters(next);
            }}>
              <SelectTrigger size="sm" className="comp-spreadsheet-filter-sort-panel__op w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {OP_ORDER.map((op) => <SelectItem key={op} value={op}>{OP_LABELS[op]}</SelectItem>)}
              </SelectContent>
            </Select>
            {!VALUELESS.has(f.op) && (
              <Input
                className="comp-spreadsheet-filter-sort-panel__value flex-1"
                value={f.value ?? ""}
                onChange={(e) => {
                  const next = [...config.filters]; next[i] = { ...f, value: e.target.value }; setFilters(next);
                }}
              />
            )}
            <Button variant="ghost" size="icon-sm" aria-label="Remove filter"
              onClick={() => setFilters(config.filters.filter((_, j) => j !== i))}>
              <X />
            </Button>
          </div>
        ))}
        <Button variant="ghost" size="sm"
          onClick={() => setFilters([...config.filters, { col: 0, op: "contains", value: "" }])}>
          <Plus /> Add filter
        </Button>
      </div>

      {/* Sorts */}
      <div className="comp-spreadsheet-filter-sort-panel__section">
        <div className="comp-spreadsheet-filter-sort-panel__heading opacity-70 mb-2">Sort</div>
        {config.sorts.map((s, i) => (
          <div key={i} className="comp-spreadsheet-filter-sort-panel__row flex items-center gap-2 mb-2">
            <Select value={String(s.col)} onValueChange={(v) => {
              const next = [...config.sorts]; next[i] = { ...s, col: Number(v) }; setSorts(next);
            }}>
              <SelectTrigger size="sm" className="comp-spreadsheet-filter-sort-panel__col w-16">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {colOptions.map((c) => <SelectItem key={c} value={String(c)}>{colToLetter(c)}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={s.dir} onValueChange={(v) => {
              const next = [...config.sorts]; next[i] = { ...s, dir: v as "asc" | "desc" }; setSorts(next);
            }}>
              <SelectTrigger size="sm" className="comp-spreadsheet-filter-sort-panel__dir w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="asc">A → Z</SelectItem>
                <SelectItem value="desc">Z → A</SelectItem>
              </SelectContent>
            </Select>
            <Button variant="ghost" size="icon-sm" aria-label="Remove sort"
              onClick={() => setSorts(config.sorts.filter((_, j) => j !== i))}>
              <X />
            </Button>
          </div>
        ))}
        <Button variant="ghost" size="sm"
          onClick={() => setSorts([...config.sorts, { col: 0, dir: "asc" }])}>
          <Plus /> Add sort
        </Button>
      </div>

      {/* Frozen rows */}
      <div className="comp-spreadsheet-filter-sort-panel__section flex items-center gap-2">
        <span className="opacity-70">Frozen rows</span>
        <Input
          type="number" min={0}
          className="comp-spreadsheet-filter-sort-panel__frozen w-20"
          value={String(config.frozenRows)}
          onChange={(e) =>
            onChange({ ...config, frozenRows: Math.max(0, parseInt(e.target.value, 10) || 0) })
          }
        />
      </div>
    </div>
  );
}
