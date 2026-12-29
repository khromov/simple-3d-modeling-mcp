/**
 * What is on the table of the Try it tab. The server keeps it and every page follows, so that something
 * added in one browser is on the table in all of them. Where things lie is each page's own business: it
 * runs its own physics. Shared with the page, which changes its own copy when the server is gone.
 */

import type { ObjectKind } from "./objects.js";

/** More than this gets slow, and there is little room left anyway. */
export const MAX_THINGS = 20;

export type TableItem =
  | { id: string; kind: ObjectKind }
  /** `version` is null for the version on show, whichever that is: the next one takes its place. */
  | { id: string; kind: "model"; version: number | null }
  /** A second copy of something the AI shows beside the model; `of` is its looseKey(). */
  | { id: string; kind: "object"; of: string };

/** The loose objects shown with the model are not listed: they are on the table unless `removed` names them. */
export interface TableContents {
  items: TableItem[];
  /** looseKey() of the loose objects somebody took off the table. */
  removed: string[];
  /** Grows each time the table is cleared: everything then starts again in the middle. */
  cleared: number;
}

export type TableChange = { type: "add"; item: TableItem } | { type: "remove"; id: string } | { type: "clear" };

/** Plenty for the few versions a page may still show: the names of older ones no longer matter. */
const MAX_REMOVED = 40;

const MODEL: TableItem = { id: "model", kind: "model", version: null };
export const NEW_TABLE: TableContents = { items: [MODEL], removed: [], cleared: 0 };

/** Names a loose object: the revision of the objects it came with, and its number among the loose ones. */
export const looseKey = (revision: number, index: number): string => `object ${revision}/${index}`;
export const LOOSE_KEY = /^object \d{1,9}\/\d{1,3}$/;

export const isOnShow = (item: TableItem): boolean => item.kind === "model" && item.version === null;

/** The contents after a change; the same object when it changes nothing. */
export function changeTable(contents: TableContents, change: TableChange): TableContents {
  const { items, removed, cleared } = contents;
  switch (change.type) {
    case "add":
      if (items.length >= MAX_THINGS || items.some((i) => i.id === change.item.id)) return contents;
      return { ...contents, items: [...items, change.item] };
    case "remove":
      if (items.some((i) => i.id === change.id)) return { ...contents, items: items.filter((i) => i.id !== change.id) };
      if (LOOSE_KEY.test(change.id) && !removed.includes(change.id)) return { ...contents, removed: [...removed, change.id].slice(-MAX_REMOVED) };
      return contents;
    case "clear":
      return { items: [MODEL], removed: [], cleared: cleared + 1 };
  }
}

/** For a version that was just made or picked: it goes on the table, also when the last one had been taken off. */
export function withModel(contents: TableContents): TableContents {
  return contents.items.some(isOnShow) ? contents : { ...contents, items: [MODEL, ...contents.items] };
}

/** Without the copies of versions that no longer exist. */
export function withoutVersions(contents: TableContents, exists: (version: number) => boolean): TableContents {
  const items = contents.items.filter((i) => i.kind !== "model" || i.version === null || exists(i.version));
  return items.length === contents.items.length ? contents : { ...contents, items };
}

/**
 * The AI replaced the objects around the model: copies of the old ones go. What was taken off stays named,
 * or the old ones would come back in pages that are still working out the shapes of the new ones.
 */
export function withNewObjects(contents: TableContents): TableContents {
  const items = contents.items.filter((i) => i.kind !== "object");
  return items.length === contents.items.length ? contents : { ...contents, items };
}
