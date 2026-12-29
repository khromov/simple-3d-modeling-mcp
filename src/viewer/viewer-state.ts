import type { Mesh } from "../geometry/mesh.js";
import type { MeshStats } from "../geometry/stats.js";
import { layOut, type PlacedObject } from "../lab/objects.js";

/** The OpenSCAD source a version was rendered from, shown read-only in the viewer. */
export interface ModelSource {
  /** The main file's code (included and used files are not part of it). */
  code: string;
  /** File name, when the model was rendered from a file on disk. */
  file?: string;
  /** Variable overrides (`name=value`) applied on top of the code with -D. */
  params?: string[];
}

export interface ModelVersion {
  version: number;
  title: string;
  timestamp: number;
  mesh: Mesh;
  stats: MeshStats;
  is2D: boolean;
  /** Identifies the source+params that produced the mesh (dedupes repeat pushes). */
  key?: string;
  source?: ModelSource;
  /** Full path of the file it was rendered from. Not part of `source`, which the page gets. */
  path?: string;
  /** Shown together with the model. */
  objects: PlacedObject[];
  /** Changes whenever `objects` does. */
  objectsRevision: number;
}

export interface ModelHistoryEntry {
  version: number;
  title: string;
  timestamp: number;
}

export interface AddVersionInput {
  mesh: Mesh;
  title: string;
  stats: MeshStats;
  is2D?: boolean;
  key?: string;
  source?: ModelSource;
  /** Shown with it from the start, instead of what was shown with the version before. */
  objects?: PlacedObject[];
  path?: string;
}

export class ViewerState {
  private _versions: ModelVersion[] = [];
  private _nextVersion = 1;
  private readonly _maxVersions: number;
  /** New versions keep the objects of the last one: the phone stays while its case is being improved. */
  private _objects: PlacedObject[] = [];
  private _objectsRevision = 0;

  constructor(maxVersions = 30) {
    this._maxVersions = maxVersions;
  }

  get versions(): readonly ModelVersion[] {
    return this._versions;
  }

  get latest(): ModelVersion | undefined {
    return this._versions.at(-1);
  }

  /** Adds a version; returns the existing latest entry if it is the same model. */
  addVersion(input: AddVersionInput): { entry: ModelVersion; added: boolean } {
    const latest = this.latest;
    if (latest && input.key && latest.key === input.key) {
      if (input.objects) this.setObjects(latest, input.objects);
      // Objects can have been added while the user looked at an older version.
      else if (latest.objectsRevision !== this._objectsRevision && !latest.is2D) this.takeObjects(latest);
      if (input.title && input.title !== latest.title) latest.title = input.title;
      return { entry: latest, added: false };
    }
    const entry: ModelVersion = {
      version: this._nextVersion++,
      title: input.title,
      timestamp: Date.now(),
      mesh: input.mesh,
      stats: input.stats,
      is2D: input.is2D ?? false,
      key: input.key,
      source: input.source,
      path: input.path,
      objects: [],
      objectsRevision: this._objectsRevision,
    };
    if (input.objects) this.setObjects(entry, input.objects);
    else if (!entry.is2D) this.takeObjects(entry);
    this._versions.push(entry);
    while (this._versions.length > this._maxVersions) this._versions.shift();
    return { entry, added: true };
  }

  /** Shows the current objects with a version. The fit has to be checked again for each one, and it may take the room of some. */
  private takeObjects(entry: ModelVersion): void {
    entry.objects = layOut(entry.mesh, this._objects).map((o) => ({ ...o, overlap: undefined }));
    entry.objectsRevision = this._objectsRevision;
  }

  /** Replaces the objects shown with a version, and with the ones to come. */
  setObjects(entry: ModelVersion, objects: PlacedObject[]): void {
    this._objects = objects;
    entry.objects = objects;
    entry.objectsRevision = ++this._objectsRevision;
  }

  getVersion(version: number): ModelVersion | undefined {
    return this._versions.find((v) => v.version === version);
  }

  getHistory(): ModelHistoryEntry[] {
    return this._versions.map(({ version, title, timestamp }) => ({ version, title, timestamp }));
  }
}
