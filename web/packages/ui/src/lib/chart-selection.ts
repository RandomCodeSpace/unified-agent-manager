/** Source IDs in the original row / data-point order. Never match by display label. */
export interface RowSelection {
  rowIds?: readonly string[];
  selectedId?: string | null;
  onSelect?: (id: string) => void;
}

export function sourceIds(ids: readonly string[] | undefined, count: number) {
  return ids && ids.length === count && ids.every(Boolean) && new Set(ids).size === count ? ids : undefined;
}
