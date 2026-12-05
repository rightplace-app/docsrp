// Subset of host's `TabProjectContext` shape — kept here so cloned files
// don't need to import from `@/stores/tabAtoms`.

export interface TabProjectContext {
  id: string;
  name: string;
  iconName?: string;
  iconColor?: string;
  folderPath?: string;
}
