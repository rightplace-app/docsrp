// Custom React Flow node: a database table for the DBML diagram. Header = table
// name; body = one row per column with type + PK/FK/unique markers. Handles on
// the left (target) and right (source) carry the relationship edges.

import { memo } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { KeyRound, Link2 } from "lucide-react";
import type { DbmlTable } from "./parseDbml.js";

export interface TableNodeData {
  table: DbmlTable;
  [key: string]: unknown;
}

export const TABLE_NODE_WIDTH = 240;

function TableNodeInner({ data }: NodeProps) {
  const { table } = data as unknown as TableNodeData;
  return (
    <div
      className="node-dbml-table rounded-md border border-border/70 bg-card shadow-sm overflow-hidden"
      style={{ width: TABLE_NODE_WIDTH }}
    >
      <Handle type="target" position={Position.Left} className="node-dbml-table__handle" />
      <div className="node-dbml-table__header flex items-center gap-1.5 bg-violet-500/15 px-2.5 py-1.5 border-b border-border/60">
        <span className="node-dbml-table__name truncate font-medium">{table.name}</span>
        {table.schema && table.schema !== "public" && (
          <span className="node-dbml-table__schema ml-auto shrink-0 opacity-60">{table.schema}</span>
        )}
      </div>
      <div className="node-dbml-table__cols">
        {table.columns.map((c, i) => (
          <div
            key={`${c.name}-${i}`}
            className="node-dbml-table__col flex items-center gap-1.5 px-2.5 py-1 border-b border-border/30 last:border-b-0"
          >
            {c.pk ? (
              <KeyRound size={12} className="shrink-0 text-amber-500" />
            ) : c.fk ? (
              <Link2 size={12} className="shrink-0 text-sky-500" />
            ) : (
              <span className="node-dbml-table__col-spacer w-3 shrink-0" />
            )}
            <span
              className={`node-dbml-table__col-name truncate ${c.pk ? "font-medium" : ""}`}
              title={c.name}
            >
              {c.name}
            </span>
            <span className="node-dbml-table__col-type ml-auto shrink-0 opacity-60" title={c.type}>
              {c.type}
              {c.notNull ? " ·" : ""}
            </span>
          </div>
        ))}
        {table.columns.length === 0 && (
          <div className="node-dbml-table__col px-2.5 py-1 opacity-50">(no columns)</div>
        )}
      </div>
      <Handle type="source" position={Position.Right} className="node-dbml-table__handle" />
    </div>
  );
}

const TableNode = memo(TableNodeInner);
export default TableNode;
