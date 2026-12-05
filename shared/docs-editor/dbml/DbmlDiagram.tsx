// React Flow (MIT) ER diagram for a parsed DBML schema. Tables → draggable
// nodes (TableNode), relationships → edges. Node positions and the viewport
// persist per-file via the parent (DbmlDocPanel → ctx.sdk.viewState). Re-parsing
// on source edits rebuilds nodes but preserves the positions of tables that
// still exist; brand-new tables drop into a simple grid.

import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  MarkerType,
  useNodesState,
  useEdgesState,
  type Node,
  type Edge,
  type Viewport,
  type NodeChange,
  type ReactFlowInstance,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import TableNode, { TABLE_NODE_WIDTH } from "./TableNode.js";
import type { DbmlSchema } from "./parseDbml.js";

const NODE_TYPES = { table: TableNode };
const GRID_COL_W = TABLE_NODE_WIDTH + 80;
const GRID_ROW_H = 300;

export interface DbmlDiagramProps {
  schema: DbmlSchema;
  initialPositions?: Record<string, { x: number; y: number }>;
  initialViewport?: Viewport | null;
  onPositionsChange?: (positions: Record<string, { x: number; y: number }>) => void;
  onViewportChange?: (vp: Viewport) => void;
  /** Hands the parent the React Flow instance so a toolbar can drive zoom/fit. */
  onInit?: (inst: ReactFlowInstance) => void;
  /** Fires on every viewport move with the current zoom factor (1 = 100%). */
  onZoomChange?: (zoom: number) => void;
}

function buildNodes(
  schema: DbmlSchema,
  positions: Record<string, { x: number; y: number }>,
): Node[] {
  const cols = Math.max(1, Math.ceil(Math.sqrt(schema.tables.length)));
  return schema.tables.map((t, i) => ({
    id: t.id,
    type: "table",
    position:
      positions[t.id] ?? {
        x: (i % cols) * GRID_COL_W,
        y: Math.floor(i / cols) * GRID_ROW_H,
      },
    data: { table: t },
  }));
}

function buildEdges(schema: DbmlSchema): Edge[] {
  const tableIds = new Set(schema.tables.map((t) => t.id));
  const edges: Edge[] = [];
  for (const r of schema.relations) {
    // Skip dangling refs to tables not present in the schema.
    if (!tableIds.has(r.fromTable) || !tableIds.has(r.toTable)) continue;
    edges.push({
      id: r.id,
      source: r.fromTable,
      target: r.toTable,
      type: "smoothstep",
      label: `${r.fromRel}—${r.toRel}`,
      markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14 },
      style: { stroke: "var(--muted-foreground, #888)", strokeWidth: 1.5 },
      labelStyle: { fontSize: 10, opacity: 0.75 },
      labelBgStyle: { fill: "var(--background, #fff)", fillOpacity: 0.9 },
    });
  }
  return edges;
}

function DiagramInner({
  schema,
  initialPositions,
  initialViewport,
  onPositionsChange,
  onViewportChange,
  onInit,
  onZoomChange,
}: DbmlDiagramProps) {
  // Live merged positions (persisted seed + in-session drags). Keyed by table id
  // so re-parses reuse them.
  const positionsRef = useRef<Record<string, { x: number; y: number }>>({ ...(initialPositions ?? {}) });

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>(
    useMemo(() => buildNodes(schema, positionsRef.current), []), // eslint-disable-line react-hooks/exhaustive-deps
  );
  const [edges, setEdges] = useEdgesState<Edge>(useMemo(() => buildEdges(schema), [])); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-derive nodes/edges when the schema changes (source edited), preserving
  // the current positions of tables that still exist.
  const schemaKey = useMemo(
    () => JSON.stringify(schema.tables.map((t) => [t.id, t.columns.length])) + `|${schema.relations.length}`,
    [schema],
  );
  const firstRef = useRef(true);
  useEffect(() => {
    if (firstRef.current) {
      firstRef.current = false;
      return;
    }
    setNodes(buildNodes(schema, positionsRef.current));
    setEdges(buildEdges(schema));
  }, [schemaKey, schema, setNodes, setEdges]);

  const handleNodesChange = useCallback(
    (changes: NodeChange[]) => {
      onNodesChange(changes);
      // Track drag positions; persist when a drag completes.
      let committed = false;
      for (const c of changes) {
        if (c.type === "position" && c.position) {
          positionsRef.current[c.id] = { x: c.position.x, y: c.position.y };
          if (c.dragging === false) committed = true;
        }
      }
      if (committed) onPositionsChange?.({ ...positionsRef.current });
    },
    [onNodesChange, onPositionsChange],
  );

  const hasViewport = !!initialViewport;

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={NODE_TYPES}
      onNodesChange={handleNodesChange}
      onInit={onInit}
      onMove={(_e, vp) => onZoomChange?.(vp.zoom)}
      onMoveEnd={(_e, vp) => onViewportChange?.(vp)}
      defaultViewport={initialViewport ?? undefined}
      fitView={!hasViewport}
      fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
      minZoom={0.15}
      maxZoom={2}
      proOptions={{ hideAttribution: true }}
      className="comp-dbml-diagram__flow"
    >
      <Background gap={24} size={1} color="currentColor" style={{ opacity: 0.08 }} />
    </ReactFlow>
  );
}

export default function DbmlDiagram(props: DbmlDiagramProps) {
  return (
    <ReactFlowProvider>
      <DiagramInner {...props} />
    </ReactFlowProvider>
  );
}
