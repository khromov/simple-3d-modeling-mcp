/**
 * What src/viewer/viewer-server.ts sends over the WebSocket. The mesh itself is
 * fetched from GET /mesh/:version (see mesh.ts) and its source from GET
 * /source/:version; downloads are GET /model/:version.(stl|3mf) and POST
 * /open-in-slicer/:version?slicer=…
 */

import type { MassProperties, StressSetup, StressStatus } from "../../../src/lab/types.js";
import type { TableChange, TableContents } from "../../../src/physics/table-contents.js";

export interface HistoryEntry {
  version: number;
  title: string;
  timestamp: number;
}

/** The subset of the server's MeshStats the page shows. */
export interface ModelStats {
  triangles: number;
  size: [number, number, number];
  /** mm³ (for 2D models: the area in mm² of the 1 mm thick extrusion). */
  volume: number;
}

export interface ModelUpdate extends HistoryEntry {
  type: "model-update";
  is2D: boolean;
  stats: ModelStats;
  /** Other objects to show with the model; their meshes are at GET /mesh/:version/:index. */
  objects: {
    name: string;
    color: string;
    /** Copies of one thing share it. */
    entry: number;
    held: boolean;
    /** Any free place on the table will do. */
    anywhere: boolean;
    /** Weighs what the print settings make of it. */
    printed: boolean;
    mass: MassProperties;
  }[];
  /** Changes whenever `objects` does. */
  objectsRevision: number;
}

/** The versions the server holds: sent to a page that connects, and to all when the oldest one made room for a new one. */
export interface ModelHistory {
  type: "model-history";
  versions: HistoryEntry[];
}

/** Someone (another page or the AI) changed the force test of a version. */
export interface StressSetupMessage {
  type: "stress-setup";
  version: number;
  setup: StressSetup;
}

export interface StressStatusMessage {
  type: "stress-status";
  version: number;
  status: StressStatus;
}

/** The AI asked for another tab (switch_viewer_tab). */
export interface ShowMode {
  type: "show-mode";
  mode: "model" | "table" | "stress";
}

/** What is on the table of the Try it tab: sent to a page that connects, and to all when a page or the AI changes it. */
export interface TableMessage {
  type: "table";
  contents: TableContents;
}

export type LabMessage = StressSetupMessage | StressStatusMessage | ShowMode;
export type ServerMessage = ModelUpdate | ModelHistory | TableMessage | LabMessage;

/** GET /source/:version (404 when the version has none); ModelSource in src/viewer/viewer-state.ts. */
export interface ModelSource {
  /** The main file's code (included and used files are not part of it). */
  code: string;
  /** File name, when the model was rendered from a file on disk. */
  file?: string;
  /** Variable overrides (`name=value`) applied on top of the code with -D. */
  params?: string[];
}

export interface RequestModel {
  type: "request-model";
  version: number;
}

/** Something was added to the table, taken off it, or it was cleared. The answer is a TableMessage to every page. */
export interface ChangeTable {
  type: "table-change";
  change: TableChange;
}
