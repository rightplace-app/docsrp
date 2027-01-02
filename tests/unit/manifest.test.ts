// applets/docs/tests/unit/manifest.test.ts
//
// Guard the v2 manifest shape: schemaVersion, scope catalog membership,
// methods array structure, and host-handler routing. Mirrors
// rss-feed/tests/unit/manifest-scopes.test.ts and adds method-shape
// assertions specific to this bundle migration.
//
// Source of truth for scopes: `apps/rightplace-applet-build/catalog.json`,
// regenerated from permissions/mod.rs by `node dist/catalog/cli.js`.

import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APPLET_JSON = path.resolve(HERE, "../../applet.json");
const CATALOG_JSON = path.resolve(
  HERE,
  "../../../../rightplace-project/apps/rightplace-applet-build/catalog.json",
);

interface Catalog {
  scopes: { name: string }[];
}

interface ManifestMethod {
  name: string;
  category: string;
  permission: string;
  handler: string;
  defaultEnabled?: boolean;
  paramsSchema: Record<string, unknown>;
  returnsSchema: Record<string, unknown>;
  tags?: string[];
}

interface Manifest {
  schemaVersion: number;
  id: string;
  version: string;
  scopes: string[];
  categories: { id: string; label: string }[];
  methods: ManifestMethod[];
  tools?: string[];
  skills?: { id: string; path: string; requires?: { method: string }[] }[];
  automation?: { include: string[] };
  mcp?: { include: string[] };
}

const DOCX_METHODS = [
  "@rightplace/docs.docxExtractText",
  "@rightplace/docs.docxToMarkdown",
  "@rightplace/docs.docxReplaceText",
  "@rightplace/docs.docxSetParagraphText",
];

const manifest = JSON.parse(readFileSync(APPLET_JSON, "utf8")) as Manifest;

describe("docs applet.json — schema + scopes", () => {
  it("declares schemaVersion: 2", () => {
    expect(manifest.schemaVersion).toBe(2);
  });

  it("declares only scopes that exist in the host permissions catalog", () => {
    const catalog = JSON.parse(readFileSync(CATALOG_JSON, "utf8")) as Catalog;
    const known = new Set(catalog.scopes.map((s) => s.name));
    const unknown = manifest.scopes.filter((s) => !known.has(s));
    expect(unknown, `Unknown scope(s): ${unknown.join(", ")}`).toEqual([]);
  });

  it("declares places:write so Open in New Tab can open a Resource tab in the iframe tier", () => {
    expect(manifest.scopes).toContain("places:write");
  });
});

describe("docs applet.json — methods array", () => {
  it("is a flat array (v2 shape, not v1 object)", () => {
    expect(Array.isArray(manifest.methods)).toBe(true);
    expect(manifest.methods.length).toBeGreaterThan(0);
  });

  it("includes the mandatory @rightplace/docs.health method", () => {
    const health = manifest.methods.find(
      (m) => m.name === "@rightplace/docs.health",
    );
    expect(health).toBeDefined();
    expect(health?.handler).toBe("backend");
    expect(health?.permission).toBe("docs:read");
    expect(health?.tags).toContain("health");
  });

  it("includes the sidecar composed verbs (searchDocs, linkAudit)", () => {
    const names = manifest.methods.map((m) => m.name);
    expect(names).toContain("@rightplace/docs.searchDocs");
    expect(names).toContain("@rightplace/docs.linkAudit");
  });

  it("declares the synchronous post-create initResource hook", () => {
    const names = manifest.methods.map((m) => m.name);
    expect(names).toContain("@rightplace/docs.initResource");
    expect(names).not.toContain("@rightplace/docs.bootstrap");
  });

  // "Save as resource" hands the folder open in the tool to this field; without it a new empty folder is made.
  it("takes a folder in the add form, at the place its root profile reads, and asks for none", () => {
    const { addForm, nativeCapabilities } = manifest as unknown as {
      addForm: { fields: { key: string; type: string; required?: boolean; nativeRootProfileId?: string }[] };
      nativeCapabilities: { resourceFileRoots: { id: string; externalAbsolutePointer?: string }[] };
    };
    const field = addForm.fields.find((one) => one.type === "rp-folder-picker");
    const root = nativeCapabilities.resourceFileRoots.find((one) => one.id === field?.nativeRootProfileId);
    expect(root?.externalAbsolutePointer).toBe(`/${field?.key}`);
    expect(field?.required).toBeFalsy();
  });

  it("accepts explicit folder roots for backlinks and tags without changing required parameters", () => {
    const backlinks = manifest.methods.find((m) => m.name === "@rightplace/docs.getBacklinks");
    const tags = manifest.methods.find((m) => m.name === "@rightplace/docs.getTags");
    expect(backlinks?.paramsSchema.properties).toHaveProperty("folderPath");
    expect(backlinks?.paramsSchema.required).toEqual(["projectId", "fileName"]);
    expect(tags?.paramsSchema.properties).toHaveProperty("folderPath");
    expect(tags?.paramsSchema.required).toEqual(["projectId"]);
  });

  it("every method's permission is in the applet's declared scopes", () => {
    const granted = new Set(manifest.scopes);
    const offenders = manifest.methods
      .filter((m) => !granted.has(m.permission))
      .map((m) => `${m.name} -> ${m.permission}`);
    expect(offenders, `methods reference ungranted scopes: ${offenders.join(", ")}`).toEqual([]);
  });

  it("every method's category is declared in the categories[] block", () => {
    const known = new Set(manifest.categories.map((c) => c.id));
    const offenders = manifest.methods
      .filter((m) => !known.has(m.category))
      .map((m) => `${m.name} -> ${m.category}`);
    expect(offenders, `methods reference unknown categories: ${offenders.join(", ")}`).toEqual([]);
  });

  // The docx methods are declared in the manifest (unlike the folded-in pdf
  // ops) because agents are a first-class consumer of them: the tool-detail
  // modal reads inline schemas off the disk manifest.
  it("declares the docx methods with inline schemas and exposes them as tools", () => {
    for (const name of DOCX_METHODS) {
      const m = manifest.methods.find((x) => x.name === name);
      expect(m, `${name} missing from methods[]`).toBeDefined();
      expect(m?.paramsSchema?.type, name).toBe("object");
      expect(
        Object.keys((m?.returnsSchema?.properties ?? {}) as Record<string, unknown>).length,
        `${name} returnsSchema has no properties`,
      ).toBeGreaterThan(0);
      expect(manifest.tools, `${name} missing from tools[]`).toContain(name);
    }
  });

  it("tags the destructive docx edits as such", () => {
    const destructive = ["@rightplace/docs.docxReplaceText", "@rightplace/docs.docxSetParagraphText"];
    for (const name of destructive) {
      const m = manifest.methods.find((x) => x.name === name);
      expect(m?.tags, name).toContain("safety:destructive");
    }
    const reader = manifest.methods.find((x) => x.name === "@rightplace/docs.docxExtractText");
    expect(reader?.tags).toContain("safety:read-only");
  });

  it("routes canonical Docs methods through the backend", () => {
    const docsMethods = manifest.methods.filter((m) =>
      m.name.startsWith("@rightplace/docs."),
    );
    expect(docsMethods.length).toBeGreaterThan(0);
    const offenders = docsMethods.filter((m) => m.handler !== "backend");
    expect(
      offenders.map((m) => `${m.name} -> ${m.handler}`),
      "canonical Docs methods must use the backend handler",
    ).toEqual([]);
  });
});

describe("docs applet.json — skills", () => {
  it("every skill's requires[] references methods that exist", () => {
    const known = new Set(manifest.methods.map((m) => m.name));
    const missing = (manifest.skills ?? []).flatMap((s) =>
      (s.requires ?? []).map((r) => r.method).filter((n) => !known.has(n)),
    );
    expect(missing, `skills require missing methods: ${missing.join(", ")}`).toEqual([]);
  });

  it("every skill's markdown file exists on disk", () => {
    for (const s of manifest.skills ?? []) {
      const p = path.resolve(HERE, "../..", s.path);
      expect(existsSync(p), `${s.id} -> ${s.path} not found`).toBe(true);
    }
  });
});

describe("docs applet.json — automation + mcp surfaces", () => {
  it("automation.include only references methods that exist", () => {
    const known = new Set(manifest.methods.map((m) => m.name));
    const missing = (manifest.automation?.include ?? []).filter(
      (n) => !known.has(n),
    );
    expect(missing, `automation references missing methods: ${missing.join(", ")}`).toEqual([]);
  });

  it("mcp.include only references methods that exist", () => {
    const known = new Set(manifest.methods.map((m) => m.name));
    const missing = (manifest.mcp?.include ?? []).filter((n) => !known.has(n));
    expect(missing, `mcp references missing methods: ${missing.join(", ")}`).toEqual([]);
  });
});
