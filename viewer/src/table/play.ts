/**
 * The table in play: owns the physics world and the things on it, turns
 * pointer input into grabs and pushes, and tells the stage where things are.
 * The Svelte components show its snapshots and call its methods.
 */

import RAPIER from "@dimforge/rapier3d-simd-compat";
import type { MassProperties, PrintSettings, Vec3 } from "../../../src/lab/types.js";
import { combineMass, combineShapes } from "../../../src/physics/combine.js";
import type { CollisionShape } from "../../../src/physics/shape.js";
import { findSpot, footprintAt, overlaps, type Footprint } from "../../../src/physics/spots.js";
import { isOnShow, looseKey, MAX_THINGS, NEW_TABLE, type TableChange, type TableContents, type TableItem } from "../../../src/physics/table-contents.js";
import {
  EVERYDAY_OBJECTS,
  eulerRotation,
  GRAVITY,
  multiply,
  TABLE,
  TableWorld,
  toLocal,
  toWorld,
  type BodyId,
  type Grab,
  type ObjectKind,
  type Push,
  type Quat,
} from "../../../src/physics/world.js";
import { getMass, getObjectMass } from "../lib/api.js";
import { decodeViewerMesh, type ViewerMesh } from "../lib/mesh.js";
import { mergeViewerMeshes, type ShownObject } from "../lib/objects.js";
import { dragTarget, type DragStart, type DragStyle } from "./drag.js";
import { clickLostPresses } from "./presses.js";
import { pushDirection } from "./pushing.js";
import { ShapeBuilder } from "./shapes.js";
import { TableStage } from "./stage.js";

export type Tool = "grab" | "slide" | "push";
export type From = "left" | "right" | "front" | "back";

/** "object": something the AI shows with the model, lying on the table by itself. */
type ThingKind = ObjectKind | "model" | "object";

export interface ThingInfo {
  id: number;
  kind: ThingKind;
  name: string;
  version?: number;
  /** kg, with what it holds. */
  mass: number;
  /** kg of the printed model alone. */
  printed?: number;
  /** What the model holds, such as the phone in its case. */
  holds: string[];
  fallen: boolean;
}

export interface PushInfo {
  thing: number;
  /** waiting = it still moves, for example after a drop: a push can only be measured on something at rest. */
  state: Push["state"] | "waiting";
  /** N: right now while pushing, at the moment it gave way afterwards. */
  newtons: number;
  motion?: "slides" | "tips";
}

export interface Snapshot {
  things: ThingInfo[];
  selected: number | null;
  tool: Tool;
  holding: boolean;
  /** There is no place for more, also when some of what takes it up shows only with another version. */
  full: boolean;
  push: PushInfo | null;
  /** Something is on the table and the camera looks at it. */
  ready: boolean;
  /** What the user is waiting for, if anything. */
  working: string | null;
  problem: string | null;
  /** Models on the table whose collision shape lost thin walls… */
  missingWalls: string[];
  /** …or has a good part of its inner corners filled in. */
  filledCorners: string[];
}

export const EMPTY: Snapshot = { things: [], selected: null, tool: "grab", holding: false, full: false, push: null, ready: false, working: null, problem: null, missingWalls: [], filledCorners: [] };

/** Volume of the collision shape compared with the model's: below the first, walls are missing; above the second, corners are filled in. */
const TRUE_SHAPE = [0.97, 1.3] as const;
/** Milliseconds of physics per frame at most: half a frame at 60 Hz. Detailed models touching each other can need more. */
const MAX_PHYSICS = 8;
/** mm/s: a good toss. */
const FASTEST_THROW = 3500;
/** Seconds without any movement before the simulation rests. */
const REST_AFTER = 1;
/** Seconds a thing has to lie still before it is pushed; at the top of a bounce it does for an instant. */
const STEADY_AFTER = 0.12;
const UPRIGHT: Quat = [0, 0, 0, 1];
/** mm: how much of an empty table the camera shows. */
const EMPTY_VIEW = 150;
const FROM: Record<From, Vec3> = { left: [1, 0, 0], right: [-1, 0, 0], front: [0, 1, 0], back: [0, -1, 0] };

interface Thing {
  id: number;
  /** The same in every page: the id of its item in the table's contents, or its looseKey(). */
  key: string;
  /** It is the version on show, and the next one takes its place. */
  onShow: boolean;
  kind: ThingKind;
  name: string;
  version?: number;
  /** Models and objects: what they look and weigh like. */
  data?: VersionData;
  own?: MassProperties;
  body: BodyId;
  /** Where it started on the table; "Reset objects" puts it back there. */
  home: [number, number];
  /** How it was put down last. */
  at: [number, number];
  rotation: Quat;
  fallen: boolean;
  /** The AI gave it a place around the model: "Reset objects" puts it back there, and not at `home`. */
  around: boolean;
}

interface VersionData {
  /** Tells looks apart: the same version can come to hold something else. */
  key: string;
  /** With what it holds. */
  mesh: ViewerMesh;
  shape: CollisionShape;
  held: { name: string; mass: MassProperties }[];
}

/** What a loose object looks and weighs like. Copies of one thing share it. */
interface LooseData {
  data: VersionData;
  mass: MassProperties;
}

/** An object shown with the model that is not held by it. */
interface Loose {
  /** Its looseKey(). Copies have one each. */
  key: string;
  name: string;
  /** Any free place will do. Otherwise the AI gave it one around the model. */
  anywhere: boolean;
  what: LooseData;
}

/** What to show: a version with the objects around it. */
export interface Shown {
  version: number;
  title: string;
  mesh: ViewerMesh;
  objects: ShownObject[];
  /** Changes whenever `objects` does. */
  revision: number;
}

type Hold =
  | { kind: "grab"; thing: Thing; pointer: number; grab: Grab; start: DragStart; at: [number, number] }
  | { kind: "wait"; thing: Thing; pointer: number | null; aim: () => { point: Vec3; direction: Vec3 }; still: number }
  | { kind: "push"; thing: Thing; pointer: number | null; push: Push; weight: number };

export interface Print {
  settings: PrintSettings;
  /** Friction of the plastic on wood. */
  friction: number;
}

export class TablePlay {
  readonly stage: TableStage;
  readonly #emit: (snapshot: Snapshot) => void;
  readonly #placeLabel: (at: { x: number; y: number } | null) => void;
  readonly #shapes = new ShapeBuilder();
  readonly #things: Thing[] = [];
  /** `key` says what an entry was built with: alone, or with the things it holds at some revision. */
  readonly #versions = new Map<number, { key: string; data: Promise<VersionData> }>();
  readonly #masses = new Map<string, Promise<MassProperties>>();
  readonly #ratios = new Map<number, { name: string; ratio: number }>();
  #world: TableWorld | null = null;
  readonly #ready: Promise<TableWorld>;
  #print: Print | null = null;
  #printTurn = 0;
  #followTurn = 0;
  /** The version that was to be shown last: on the table, on its way there, or refused. */
  #following: number | null = null;
  /** The version on show; its data comes with what it holds. */
  #current: { version: number; title: string; revision: number; data: VersionData } | null = null;
  #loose: Loose[] = [];
  /** What is on the table in every page. This one catches up with arrange(). */
  #contents: TableContents = NEW_TABLE;
  #cleared: number | null = null;
  /** The table was cleared, and the camera has yet to go back to its middle. */
  #recenter = false;
  #arrangeTurn = 0;
  /** Added here and not on the table yet: it is selected once it is. */
  #added: string | null = null;
  /** All that was added here and is not on the table yet: what the table cannot take goes off the list again. */
  readonly #adding = new Set<string>();
  /** What there is no room for. */
  #waiting: string[] = [];
  /** Objects whose weight follows the print settings: their number on the server and where the weight goes. */
  #printed: { index: number; put: (mass: MassProperties) => void }[] = [];
  #hold: Hold | null = null;
  #push: PushInfo | null = null;
  /** The arrow of a finished push stays a moment. */
  #arrowUntil = 0;
  #selected: number | null = null;
  #tool: Tool = "grab";
  #working = 0;
  /** The camera has found its place: before that it looks at the table from much too close. */
  #framed = false;
  /** What went wrong with the last thing this page was asked for; changes made in other pages leave it. */
  #problem: string | null = null;
  /** What is on the list and cannot be put on the table. Every #arrange() finds it out anew. */
  #unplaced: string | null = null;
  /** The table refused the version to show: the one before it is still there, if there was one. */
  #refused = false;
  #nextId = 1;
  #stillFor = 0;
  #sinceCheck = 0;
  #level = false;
  #queued = false;
  #closed = false;

  readonly #request: (change: TableChange) => void;
  readonly #titleOf: (version: number) => string;

  /**
   * `placeLabel` moves the force readout next to the arrow, in CSS pixels on the canvas; null hides it.
   * `request` changes the table in every page, this one included: the answer is a call to arrange().
   */
  constructor(
    emit: (snapshot: Snapshot) => void,
    placeLabel: (at: { x: number; y: number } | null) => void,
    request: (change: TableChange) => void,
    titleOf: (version: number) => string,
  ) {
    this.#emit = emit;
    this.#placeLabel = placeLabel;
    this.#request = request;
    this.#titleOf = titleOf;
    this.stage = new TableStage(TABLE, (seconds) => this.#frame(seconds));
    this.#listen(this.stage.canvas);
    this.#ready = RAPIER.init().then(() => {
      if (this.#closed) throw new Error("The table was closed.");
      return (this.#world = new TableWorld(RAPIER));
    });
    this.#ready.catch((e) => this.#fail(e));
  }

  dispose(): void {
    this.#letGo();
    this.#closed = true;
    this.#listeners.abort();
    this.#shapes.dispose();
    this.#world?.dispose();
    this.#world = null;
    this.stage.dispose();
  }

  // -- What is on the table ---------------------------------------------------

  /** Says which version comes next, when it takes a moment until follow() can be called; null when it does not come after all. */
  expect(version: number | null): void {
    this.#followTurn++; // one that is still on its way to the table is not wanted any more
    this.#following = version ?? this.#current?.version ?? null;
  }

  /** Shows this version: its predecessor's copies are swapped for it where they are, everything else stays. */
  async follow({ version, title, mesh, objects, revision }: Shown, print: Print): Promise<void> {
    if (this.#current?.version === version && this.#current.revision === revision) {
      this.#followTurn++; // another version can still be on its way to the table: it is not wanted any more
      this.#following = version;
      this.#current.title = title;
      for (const t of this.#things) if (t.version === version) t.name = title;
      if (this.#refused) {
        // Back to the version that is on the table: what was wrong with the other one no longer matters.
        this.#refused = false;
        this.#problem = null;
      }
      this.#changed();
      // Sent again after a lost connection, during which the AI may have changed the settings.
      if (JSON.stringify(print) !== JSON.stringify(this.#print)) await this.setPrint(print);
      return;
    }
    if (this.#closed) return;
    const turn = ++this.#followTurn;
    this.#following = version;
    this.#problem = null;
    this.#refused = false;
    await this.#busy(async () => {
      this.#print = print;
      const changed = this.#current?.revision !== revision;
      if (changed) this.#versions.delete(version); // it holds something else now
      const held = objects.filter((o) => o.held);
      const [world, data, loose] = await Promise.all([
        this.#ready,
        this.#version(version, { mesh, held, key: `${version}/${revision}` }),
        changed ? this.#looseObjects(objects.filter((o) => !o.held), revision) : this.#loose,
        this.#mass(version),
      ]);
      const mass = await this.#massNow(version);
      if (this.#closed || turn !== this.#followTurn) return;
      this.#printTurn++; // an older change of the settings must not undo these
      const old = this.#things.filter((t) => t.onShow);
      // The bodies come first. When the table cannot take the new shape, this throws before anything has changed:
      // the old version stays on the table as it was, and the next one takes its place from there.
      const first = this.#contents.items.find(isOnShow);
      if (old.length === 0 && first) {
        const thing = this.#place({ key: first.id, onShow: true, kind: "model", version, name: title }, data, mass);
        if (thing) this.#selected = thing.id;
      }
      for (const t of old) {
        // The new one takes over the place and the way it lies, on whatever the old one stood on.
        const { rotation } = world.pose(t.body);
        const { min, max } = world.bounds(t.body);
        const fell = !world.isOnTable(t.body);
        this.#rebody(t, data, mass);
        t.version = version;
        t.name = title;
        t.fallen = false;
        this.stage.remove(t.id);
        this.stage.addModel(t.id, data.key, data.mesh);
        if (fell) this.#putBack(t);
        else this.#putDown(t, rotation, [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2], Math.max(0, min[2]) + 0.5);
      }
      this.#current = { version, title, revision, data };
      this.#ratios.set(version, { name: `v${version}`, ratio: data.shape.volumeRatio });
      // Every time, not only when the objects changed: a new version that takes them over has copies of its own to weigh.
      let h = 0, l = 0;
      this.#printed = objects.flatMap((o, index) => {
        const target = o.held ? data.held[h++] : loose[l++].what;
        // The first of several copies stands for them all.
        if (!o.printed || (!o.held && objects.findIndex((other) => other.entry === o.entry) !== index)) return [];
        // What can go anywhere is moved aside for a larger version, but on the table it keeps the mesh it came with.
        const mesh = "data" in target ? target.data.mesh : o.mesh;
        const shift = [0, 1, 2].map((k) => mesh.positions[k] - o.mesh.positions[k]);
        return [{ index, put: (m: MassProperties) => void (target.mass = { ...m, center: m.center.map((v, k) => v + shift[k]) as Vec3 }) }];
      });
      this.#loose = loose;
      this.#wake();
      this.#lookAt(this.#things.find((t) => t.onShow));
      // The settings changed while the shapes were being built: weigh the objects again too.
      if (this.#print !== print && this.#printed.length > 0) void this.setPrint(this.#print!);
      await this.#arrange();
    }, () => turn === this.#followTurn);
    if (turn !== this.#followTurn) return;
    this.#refused = this.#problem !== null && !(this.#current?.version === version && this.#current.revision === revision);
    if (this.#refused && !this.#current) await this.#busy(() => this.#arrange()); // everything but the model
  }

  /** New print settings change how much every printed copy weighs, and how it balances and slips. */
  async setPrint(print: Print): Promise<void> {
    this.#print = print;
    const turn = ++this.#printTurn;
    this.#forgetProblem();
    await this.#busy(async () => {
      const world = await this.#ready;
      const versions = [...new Set(this.#things.flatMap((t) => t.version ?? []))];
      // One by one: the server forgets old versions, and their copies must not hold up the others.
      const masses = new Map<number, MassProperties>();
      const kept: number[] = [];
      await Promise.all(
        versions.map(async (v) => {
          try {
            masses.set(v, await this.#mass(v));
          } catch {
            kept.push(v);
          }
        }),
      );
      const current = this.#current?.version;
      const weighed = current === undefined ? [] : await Promise.all(this.#printed.map(async ({ index, put }) => ({ put, mass: await getObjectMass(current, index, print.settings) })));
      if (this.#closed || turn !== this.#printTurn) return;
      for (const { put, mass } of weighed) put(mass);
      for (const t of this.#things) {
        const mass = t.kind === "object" ? this.#loose.find((o) => o.what.data === t.data)?.what.mass : t.version === undefined ? undefined : masses.get(t.version);
        if (!mass) continue;
        const pose = world.pose(t.body), { linear, angular } = world.velocity(t.body);
        // Its own shape: a bare copy from the history is the same version as the one on show, without what that holds.
        this.#rebody(t, t.data!, mass);
        world.setPose(t.body, pose);
        world.setVelocity(t.body, linear, angular);
      }
      this.#wake();
      if (kept.length > 0) throw new Error(`${kept.map((v) => `v${v}`).join(", ")} could not be weighed again and ${kept.length === 1 ? "keeps its" : "keep their"} old weight.`);
    });
  }

  /** What is on the table was changed, in this page or another one: this page's table follows. */
  async arrange(contents: TableContents): Promise<void> {
    this.#contents = contents;
    this.#cleared ??= contents.cleared;
    if (!this.#current && !this.#refused) return; // the first version brings everything along
    await this.#busy(() => this.#arrange());
  }

  /** Everything that belongs on the table; what does not fit any more comes last. */
  #wanted(): TableItem[] {
    const { items, removed } = this.#contents;
    const loose = this.#loose.map(({ key }): TableItem => ({ id: key, kind: "object", of: key }));
    // Copies of a loose object belong to the versions that are shown with it. No version on show: the table refused the first.
    const shows = (i: TableItem) => (i.kind === "object" ? loose.some((l) => l.id === i.of) : this.#current !== null || !isOnShow(i));
    return [...items.filter(shows), ...loose.filter((l) => !removed.includes(l.id))];
  }

  /** Takes away what is not in the contents, then puts down what is missing. Everything else stays as it lies. */
  async #arrange(): Promise<void> {
    const turn = ++this.#arrangeTurn;
    await this.#ready;
    if (this.#closed || turn !== this.#arrangeTurn) return;
    const startOver = this.#contents.cleared !== this.#cleared;
    this.#cleared = this.#contents.cleared;
    if (startOver) {
      this.#clearPush();
      this.#recenter = true; // by the next turn, when something else changes before this one is done
    }
    const wanted = this.#wanted(), fitting = wanted.slice(0, MAX_THINGS);
    this.#waiting = wanted.slice(MAX_THINGS).map((i) => this.#nameOf(i));
    for (const t of [...this.#things]) if (startOver || !fitting.some((i) => i.id === t.key)) this.#take(t);

    // The model first, then the objects whose place goes by where it is: all others find free places around those.
    // A copy that takes long to load holds up nothing else.
    const missing = fitting.filter((i) => !this.#things.some((t) => t.key === i.id));
    const problems: unknown[] = [];
    const put = async (item: TableItem) => {
      try {
        await this.#put(item, () => turn === this.#arrangeTurn);
      } catch (e) {
        problems.push(e); // too thin for the table, or gone from the server; the others still go down
        // Left on the list, it would take up a place in every page, with nothing to see and nothing to remove.
        if (this.#closed || !this.#adding.delete(item.id)) return;
        this.#fail(e);
        this.#request({ type: "remove", id: item.id });
      }
    };
    const model = this.#things.some((t) => t.onShow) ? undefined : missing.find(isOnShow);
    if (model) await put(model);
    const around = (i: TableItem) => i.kind === "object" && i.id === i.of && !this.#looseOf(i.of)?.anywhere;
    await Promise.all([...missing.filter(around), ...missing.filter((i) => i !== model && !around(i))].map(put));
    if (this.#closed || turn !== this.#arrangeTurn) return;
    if (this.#recenter) {
      this.#recenter = false;
      this.#lookAt(this.#things[0]);
      this.stage.resetView();
    } else if (!this.#framed && this.#current) {
      this.stage.frame([0, 0, 0], EMPTY_VIEW); // everything was taken off before this page opened
      this.#framed = true;
    }
    this.#unplaced = problems.length > 0 ? messageOf(problems[0]) : null;
    this.#wake();
  }

  /** Puts one item of the contents on the table, unless `valid` says that they have changed meanwhile. */
  async #put(item: TableItem, valid: () => boolean): Promise<void> {
    if (this.#closed || !valid()) return;
    let thing: Thing | undefined;
    const base = { key: item.id, onShow: isOnShow(item), name: this.#nameOf(item) };
    if (item.kind === "model") {
      const version = item.version ?? this.#current!.version;
      const [data] = await Promise.all([isOnShow(item) ? this.#current!.data : this.#version(version), this.#mass(version)]);
      const mass = await this.#massNow(version);
      if (this.#closed || !valid()) return;
      thing = this.#place({ ...base, kind: "model", version }, data, mass);
      this.#ratios.set(version, { name: `v${version}`, ratio: data.shape.volumeRatio });
    } else if (item.kind === "object") {
      const loose = this.#looseOf(item.of);
      if (!loose) return;
      thing = this.#place({ ...base, kind: "object" }, loose.what.data, loose.what.mass);
      thing.around = item.id === item.of && !loose.anywhere;
      if (thing.around) this.#putAroundModel(thing);
    } else {
      thing = this.#place({ ...base, kind: item.kind });
    }
    if (thing.key === this.#added || (this.#selected === null && thing.onShow)) this.#selected = thing.id;
    if (thing.key === this.#added) this.#added = null;
    this.#adding.delete(thing.key);
    this.#wake();
  }

  #nameOf(item: TableItem): string {
    if (item.kind === "model") return item.version === null ? (this.#current?.title ?? "The model") : this.#titleOf(item.version);
    if (item.kind === "object") return this.#looseOf(item.of)?.name ?? "Object";
    return EVERYDAY_OBJECTS[item.kind].name;
  }

  #looseOf(key: string): Loose | undefined {
    return this.#loose.find((o) => o.key === key);
  }

  #add(item: TableItem): void {
    this.#added = item.id;
    this.#adding.add(item.id);
    this.#ask({ type: "add", item });
  }

  /** What the user does here with the things on the table: it happens in every page. */
  #ask(change: TableChange): void {
    this.#forgetProblem();
    this.#request(change);
  }

  /** Another copy of a version; the one on show by default. */
  addCopy(version?: number): void {
    // While the next version is on its way, a copy of the one that is still on the table must not be swapped for it.
    const onShow = version === undefined || (version === this.#following && !this.#refused);
    this.#add({ id: newId(), kind: "model", version: onShow ? null : version });
  }

  addObject(kind: ObjectKind): void {
    this.#add({ id: newId(), kind });
  }

  duplicate(id: number): void {
    const t = this.#find(id);
    if (!t) return;
    if (t.kind === "model") this.#add({ id: newId(), kind: "model", version: t.onShow ? null : t.version! });
    else if (t.kind === "object") {
      const item = this.#contents.items.find((i) => i.id === t.key); // not listed: the AI's own
      this.#add({ id: newId(), kind: "object", of: item?.kind === "object" ? item.of : t.key });
    } else this.addObject(t.kind);
  }

  remove(id: number): void {
    const t = this.#find(id);
    if (t) this.#ask({ type: "remove", id: t.key });
  }

  /** Back to one copy of the version on show in the middle of the table, and what the AI shows beside it. */
  startOver(): void {
    this.#ask({ type: "clear" });
  }

  #take(t: Thing): void {
    if (!this.#world) return;
    if (this.#hold?.thing === t) this.#letGo();
    this.#world.remove(t.body);
    this.stage.remove(t.id);
    this.#things.splice(this.#things.indexOf(t), 1);
    if (this.#selected === t.id) this.#selected = null;
    if (this.#push?.thing === t.id) this.#clearPush();
    this.#wake();
  }

  /** Puts everything that fell off back on the table, the way it stood at first. */
  bringBack(): void {
    if (!this.#world) return;
    for (const t of this.#things) if (t.fallen || !this.#world.isOnTable(t.body)) this.#putBack(t);
    this.#wake();
  }

  /** Everything upright again and where it started, wherever it was thrown. Nothing is added or removed. */
  resetObjects(): void {
    const world = this.#world;
    if (!world) return;
    this.#letGo();
    this.#clearPush();
    // Things that started on top of others go back on top: each one only minds those already in place.
    const placed: { area: Footprint; top: number }[] = [];
    for (const t of this.#things) {
      if (this.#aroundModel(t)) continue;
      const [width, depth] = this.#sizeOf(t, UPRIGHT);
      const area = footprintAt(t.home, [width, depth]);
      const base = Math.max(0, ...placed.filter((p) => overlaps(p.area, area)).map((p) => p.top));
      this.#putDown(t, UPRIGHT, t.home, base, 0.5);
      t.fallen = false;
      placed.push({ area, top: world.bounds(t.body).max[2] });
    }
    for (const t of this.#things) if (this.#aroundModel(t)) this.#putAroundModel(t);
    this.#wake();
  }

  // -- One thing --------------------------------------------------------------

  select(id: number | null): void {
    this.#selected = id;
    this.stage.invalidate();
    this.#wake();
  }

  /** Turns a thing over by a quarter, away from the front, and puts it down again. */
  turn(id: number): void {
    const t = this.#find(id), world = this.#world;
    if (!t || !world) return;
    const { min, max } = world.bounds(t.body);
    const rotation = multiply(eulerRotation([90, 0, 0]), world.pose(t.body).rotation);
    this.#putDown(t, rotation, [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2]);
    this.#wake();
  }

  /** Lifts a thing 20 cm and lets it fall. */
  drop(id: number): void {
    const t = this.#find(id), world = this.#world;
    if (!t || !world) return;
    const { min, max } = world.bounds(t.body);
    this.#putDown(t, world.pose(t.body).rotation, [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2], undefined, 200);
    this.#wake();
  }

  // -- Pushing ----------------------------------------------------------------

  get tool(): Tool {
    return this.#tool;
  }

  setTool(tool: Tool): void {
    this.#letGo();
    this.#tool = tool;
    this.#changed();
  }

  /** Pushes from one side at a share of the thing's height, until it gives way. */
  pushFrom(id: number, from: From, height: number): void {
    const t = this.#find(id), world = this.#world;
    if (!t || !world) return;
    this.#selected = id;
    this.#aimPush(t, null, () => {
      const { min, max } = world.bounds(t.body), c = world.centerOfMass(t.body);
      const direction = FROM[from], k = direction[0] ? 0 : 1;
      const point: Vec3 = [c[0], c[1], min[2] + (max[2] - min[2]) * height];
      point[k] = direction[k] > 0 ? min[k] : max[k];
      return { point, direction };
    });
  }

  /** Starts a push once the thing lies still; `aim` is asked at that moment. */
  #aimPush(thing: Thing, pointer: number | null, aim: () => { point: Vec3; direction: Vec3 }): void {
    this.#letGo();
    this.#clearPush();
    this.#hold = { kind: "wait", thing, pointer, aim, still: 0 };
    if (this.#world?.isStill(thing.body)) this.#startPush(thing, pointer, aim());
    else this.#push = { thing: thing.id, state: "waiting", newtons: 0 };
    this.#wake();
  }

  #startPush(thing: Thing, pointer: number | null, { point, direction }: { point: Vec3; direction: Vec3 }): void {
    const world = this.#world;
    if (!world) return;
    const weight = (world.mass(thing.body) * GRAVITY) / 1000;
    // Reaching its own weight in 3 s: slow enough to read along, and for an exact result.
    const push = world.push(thing.body, { point, direction, rate: weight / 3, max: 6 * weight });
    this.#hold = { kind: "push", thing, pointer, push, weight };
    this.#push = { thing: thing.id, state: "pushing", newtons: 0 };
    this.#wake();
  }

  #clearPush(): void {
    this.#push = null;
    this.#showArrow(null);
  }

  // -- Pointer ----------------------------------------------------------------

  #listen(canvas: HTMLCanvasElement): void {
    clickLostPresses(canvas.ownerDocument, this.#listeners.signal);
    // Caught on its way down, before OrbitControls sees it on the canvas: that is in time to switch the camera off.
    const down = (e: PointerEvent) => {
      if (e.target !== canvas || e.button !== 0 || this.#hold?.pointer != null) return;
      const hit = this.stage.pick(e.clientX, e.clientY);
      const thing = hit && this.#find(hit.id);
      if (!hit || !thing || !this.#world) return;
      this.#letGo();
      canvas.setPointerCapture(e.pointerId);
      this.#selected = thing.id;
      if (this.#tool === "push") {
        const local = toLocal(this.#world.pose(thing.body), hit.point), direction = pushDirection(hit.normal, this.stage.view);
        this.#aimPush(thing, e.pointerId, () => ({ point: toWorld(this.#world!.pose(thing.body), local), direction }));
      } else {
        const force = Math.min(40, Math.max(6, this.#world.mass(thing.body) * 90));
        const grab = this.#world.grab(thing.body, hit.point, { maxForce: force });
        this.#hold = { kind: "grab", thing, pointer: e.pointerId, grab, start: { point: hit.point, view: this.stage.view }, at: [e.clientX, e.clientY] };
        this.#clearPush();
      }
      this.stage.orbiting = false;
      this.#level = e.shiftKey;
      this.#wake();
    };
    const move = (e: PointerEvent) => {
      if (this.#hold?.pointer === e.pointerId) {
        this.#level = e.shiftKey;
        if (this.#hold.kind === "grab") this.#hold.at = [e.clientX, e.clientY];
      } else if (e.buttons === 0 && e.pointerType === "mouse") this.#hover = [e.clientX, e.clientY];
    };
    const up = (e: PointerEvent) => {
      if (this.#hold?.pointer === e.pointerId) this.#letGo();
    };
    canvas.ownerDocument.addEventListener("pointerdown", down, { capture: true, signal: this.#listeners.signal });
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
    canvas.addEventListener("lostpointercapture", up);
    canvas.addEventListener("pointerleave", () => (this.#hover = null));
    canvas.ownerDocument.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape") this.#letGo();
      },
      { signal: this.#listeners.signal },
    );
  }

  readonly #listeners = new AbortController();
  /** Where the mouse rests, checked once per frame at most: picking costs milliseconds on large meshes. */
  #hover: [number, number] | null = null;
  #hoverWait = 0;

  #letGo(): void {
    const hold = this.#hold;
    if (!hold) return;
    this.#hold = null;
    if (hold.kind === "grab") {
      hold.grab.release();
      this.#tameThrow(hold.thing.body);
      this.stage.setThread(null);
    } else if (hold.kind === "push") {
      hold.push.stop();
      this.#endPush(hold);
    } else this.#clearPush();
    this.stage.orbiting = true;
    this.stage.canvas.style.cursor = "";
    this.#wake();
  }

  /** A pointer can jump across the screen faster than any arm: things would be gone before anyone saw them fly. */
  #tameThrow(body: BodyId): void {
    const { linear, angular } = this.#world!.velocity(body);
    const factor = FASTEST_THROW / Math.hypot(...linear);
    if (factor < 1) this.#world!.setVelocity(body, linear.map((v) => v * factor) as Vec3, angular.map((v) => v * factor) as Vec3);
  }

  #showArrow(arrow: Parameters<TableStage["setArrow"]>[0]): void {
    this.stage.setArrow(arrow);
    this.#placeLabel(arrow && this.stage.project(arrow.point));
  }

  #endPush({ push, thing }: Extract<Hold, { kind: "push" }>): void {
    const reached = this.#push?.newtons ?? 0;
    this.#push = push.result
      ? { thing: thing.id, state: "moved", newtons: push.result.newtons, motion: push.result.motion }
      : { thing: thing.id, state: push.state, newtons: reached };
    this.#arrowUntil = performance.now() + 1500;
  }

  // -- Every frame ------------------------------------------------------------

  /** Returns whether anything moved. */
  #frame(seconds: number): boolean {
    const world = this.#world;
    if (!world) return false;
    this.#checkHover(seconds);
    const hold = this.#hold;
    let target: Vec3 | undefined;
    if (hold?.kind === "grab") {
      const style: DragStyle = this.#tool === "slide" || this.#level ? "slide" : "lift";
      target = dragTarget(this.stage.ray(...hold.at), hold.start, style);
      hold.grab.moveTo(target);
    }
    const arrowShows = this.#arrowUntil > 0;
    if (!hold && !arrowShows && this.#stillFor > REST_AFTER) return false;

    world.advance(seconds, MAX_PHYSICS);
    this.#stillFor = this.#things.every((t) => world.isStill(t.body)) ? this.#stillFor + seconds : 0;
    for (const t of this.#things) this.stage.setPose(t.id, world.drawPose(t.body));

    if (hold?.kind === "grab" && target) {
      this.stage.setThread({ from: hold.grab.point, to: target });
    } else if (hold?.kind === "wait") {
      hold.still = world.isStill(hold.thing.body) ? hold.still + seconds : 0;
      if (hold.still > STEADY_AFTER) this.#startPush(hold.thing, hold.pointer, hold.aim());
    } else if (hold?.kind === "push") {
      const { push } = hold;
      this.#showArrow({ point: push.point, direction: push.direction, strength: push.force / hold.weight });
      if (push.state === "pushing") {
        this.#push = { thing: hold.thing.id, state: "pushing", newtons: push.force };
        this.#changed();
      } else if (this.#push?.state === "pushing") {
        this.#endPush(hold);
        if (hold.pointer === null) this.#hold = null;
        this.#changed();
      }
    }
    if (arrowShows && !(hold?.kind === "push") && performance.now() > this.#arrowUntil) {
      this.#arrowUntil = 0;
      this.#showArrow(null);
    }
    this.#drawRing(world);

    this.#sinceCheck += seconds;
    if (this.#sinceCheck > 0.2) {
      this.#sinceCheck = 0;
      for (const t of this.#things) {
        const fallen = !world.isOnTable(t.body) && hold?.thing !== t;
        if (fallen === t.fallen) continue;
        t.fallen = fallen;
        this.#changed();
      }
    }
    return true;
  }

  #drawRing(world: TableWorld): void {
    const t = this.#selected === null ? undefined : this.#find(this.#selected);
    if (!t) return this.stage.setRing(null);
    const { min, max } = world.bounds(t.body);
    const x = (min[0] + max[0]) / 2, y = (min[1] + max[1]) / 2;
    const over = Math.abs(x) < TABLE.width / 2 && Math.abs(y) < TABLE.depth / 2 && max[2] > 0;
    this.stage.setRing(over ? { x, y, radius: Math.hypot(max[0] - min[0], max[1] - min[1]) / 2 + 5 } : null);
  }

  #checkHover(seconds: number): void {
    if (this.#hold) {
      this.stage.canvas.style.cursor = this.#hold.kind === "grab" ? "grabbing" : "crosshair";
      return;
    }
    this.#hoverWait -= seconds;
    if (!this.#hover || this.#hoverWait > 0) return;
    const before = performance.now();
    const hit = this.stage.pick(...this.#hover);
    this.#hover = null;
    this.#hoverWait = Math.max(0.03, ((performance.now() - before) / 1000) * 10); // at most a tenth of the time
    this.stage.canvas.style.cursor = hit ? (this.#tool === "push" ? "crosshair" : "grab") : "";
  }

  // -- Internals --------------------------------------------------------------

  #find(id: number): Thing | undefined {
    return this.#things.find((t) => t.id === id);
  }

  /** Puts a new thing on a free place near the middle of the picture. */
  #place(what: Pick<Thing, "key" | "onShow" | "kind" | "name" | "version">, data?: VersionData, mass?: MassProperties): Thing {
    const world = this.#world!;
    const body =
      what.kind === "model" || what.kind === "object"
        ? world.addModel(data!.shape, combineMass([mass!, ...data!.held.map((h) => h.mass)]), { friction: this.#print!.friction })
        : world.addObject(what.kind);
    const thing: Thing = { ...what, data, own: mass, id: this.#nextId++, body, home: [0, 0], at: [0, 0], rotation: UPRIGHT, fallen: false, around: false };
    this.#things.push(thing);
    if (what.kind === "model" || what.kind === "object") this.stage.addModel(thing.id, data!.key, data!.mesh);
    else this.stage.addObject(thing.id, what.kind);
    this.#putBack(thing);
    thing.home = thing.at;
    if (!this.#framed) this.#lookAt(thing);
    return thing;
  }

  /** Swaps a thing's body for one with another shape or mass. */
  #rebody(t: Thing, data: VersionData, mass: MassProperties): void {
    // The new body first: the table refuses shapes that are too thin, and the thing must not be left without one.
    const body = this.#world!.addModel(data.shape, combineMass([mass, ...data.held.map((h) => h.mass)]), { friction: this.#print!.friction });
    if (this.#hold?.thing === t) this.#letGo();
    if (this.#push?.thing === t.id) this.#clearPush(); // measured on what it was before
    this.#world!.remove(t.body);
    t.body = body;
    t.data = data;
    t.own = mass;
  }

  /** The shape of several copies is worked out once: that can take seconds. */
  #looseObjects(objects: ShownObject[], revision: number): Promise<Loose[]> {
    const known = new Map<number, Promise<LooseData>>();
    const load = async ({ entry, mesh, mass }: ShownObject): Promise<LooseData> => ({
      mass,
      data: { key: `loose ${revision}/${entry}`, mesh, shape: await this.#shapes.build(mesh.positions), held: [] },
    });
    return Promise.all(
      objects.map(async (o, i) => {
        const what = known.get(o.entry) ?? load(o);
        known.set(o.entry, what);
        return { key: looseKey(revision, i), name: o.name, anywhere: o.anywhere, what: await what };
      }),
    );
  }

  /** A loose object that the AI gave a place around the model, as opposed to its copies and to what can go anywhere. */
  #aroundModel(t: Thing): boolean {
    return t.around && this.#things.some((o) => o.onShow);
  }

  #putAroundModel(t: Thing): void {
    const model = this.#things.find((o) => o.onShow), world = this.#world!;
    if (!model) return;
    // Its mesh is in the model's coordinates, so the model's pose puts it in the right place.
    world.setPose(t.body, world.pose(model.body));
    t.fallen = false;
    this.stage.setPose(t.id, world.pose(t.body));
  }

  /** Upright, on a free place; on top of things when there is none. */
  #putBack(t: Thing): void {
    const size = this.#sizeOf(t, UPRIGHT);
    const middle = this.#things.length > 1 ? this.stage.target : ([0, 0] as [number, number]);
    const limit = (v: number, side: number, s: number) => Math.max(-Math.max(0, side / 2 - s / 2), Math.min(Math.max(0, side / 2 - s / 2), v));
    const near: [number, number] = [limit(middle[0], TABLE.width, size[0]), limit(middle[1], TABLE.depth, size[1])];
    const [vx, vy] = this.stage.view;
    const at = findSpot([size[0], size[1]], this.#footprints(t).map((f) => f.area), near, [vx, vy], TABLE) ?? near;
    this.#putDown(t, UPRIGHT, at);
    t.fallen = false;
  }

  /** Puts a thing down turned like this, on the table or on what is already there. `lift` leaves a gap to fall through. */
  #putDown(t: Thing, rotation: Quat, at: [number, number], base?: number, lift = 3): void {
    const world = this.#world!;
    if (this.#hold?.thing === t) this.#letGo();
    world.setPose(t.body, { position: [0, 0, 0], rotation });
    const { min, max } = world.bounds(t.body);
    const area = footprintAt(at, [max[0] - min[0], max[1] - min[1]]);
    const under = base ?? Math.max(0, ...this.#footprints(t).filter((f) => overlaps(f.area, area)).map((f) => f.top));
    world.setPose(t.body, { position: [at[0] - (min[0] + max[0]) / 2, at[1] - (min[1] + max[1]) / 2, under + lift - min[2]], rotation });
    t.at = at;
    t.rotation = rotation;
    this.stage.setPose(t.id, world.pose(t.body));
  }

  #sizeOf(t: Thing, rotation: Quat): Vec3 {
    const world = this.#world!;
    const pose = world.pose(t.body);
    world.setPose(t.body, { position: [0, 0, 0], rotation });
    const { min, max } = world.bounds(t.body);
    world.setPose(t.body, pose);
    return [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  }

  /** Where the other things on the table are, and how high they reach. */
  #footprints(except: Thing): { area: Footprint; top: number }[] {
    const world = this.#world!;
    return this.#things
      .filter((t) => t !== except && world.isOnTable(t.body))
      .map((t) => world.bounds(t.body))
      .map(({ min, max }) => ({ area: { min: [min[0], min[1]], max: [max[0], max[1]] }, top: max[2] }));
  }

  #lookAt(t: Thing | undefined): void {
    if (!t || !this.#world) return;
    const { min, max } = this.#world.bounds(t.body);
    const center = [0, 1, 2].map((k) => (min[k] + max[k]) / 2) as Vec3;
    this.stage.frame(center, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2);
    this.#framed = true;
  }

  /** Versions from the history come alone; the one on show brings what it holds. */
  #version(version: number, shown?: { mesh: ViewerMesh; held: ShownObject[]; key: string }): Promise<VersionData> {
    // What it is built with: alone it is the same on show as from the history, and its shape need not be worked out twice.
    const key = shown && shown.held.length > 0 ? shown.key : `${version}`;
    const known = this.#versions.get(version);
    if (known?.key === key) return known.data;
    const data = (async () => {
      const mesh = shown?.mesh ?? (await fetchMesh(version)), held = shown?.held ?? [];
      const shapes = await Promise.all([mesh, ...held.map((o) => o.mesh)].map((m) => this.#shapes.build(m.positions)));
      return { key, mesh: mergeViewerMeshes([mesh, ...held.map((o) => o.mesh)]), shape: combineShapes(shapes), held: held.map(({ name, mass }) => ({ name, mass })) };
    })();
    const entry = { key, data };
    this.#versions.set(version, entry);
    data.catch(() => {
      if (this.#versions.get(version) === entry) this.#versions.delete(version); // the next try starts fresh
    });
    return data;
  }

  #mass(version: number): Promise<MassProperties> {
    const settings = this.#print!.settings;
    const key = `${version} ${JSON.stringify(settings)}`;
    let mass = this.#masses.get(key);
    if (!mass) {
      mass = getMass(version, settings);
      this.#masses.set(key, mass);
      mass.catch(() => this.#masses.delete(key));
    }
    return mass;
  }

  /** The mass with the settings in force now: they can change while a shape is being built, which takes seconds. */
  async #massNow(version: number): Promise<MassProperties> {
    for (;;) {
      const print = this.#print;
      const mass = await this.#mass(version);
      if (print === this.#print) return mass;
    }
  }

  /** Meshes are large: keep only those on the table, and the current one. */
  #forgetUnused(): void {
    for (const version of this.#versions.keys()) {
      if (version === this.#current?.version || this.#things.some((t) => t.version === version)) continue;
      this.#versions.delete(version);
      this.#ratios.delete(version);
    }
  }

  /** Errors are for the user, unless nobody is waiting for this any more. */
  async #busy(work: () => Promise<void>, wanted = () => true): Promise<void> {
    this.#working++;
    this.#changed();
    try {
      await work();
      this.#forgetUnused();
    } catch (e) {
      if (wanted()) this.#fail(e);
    } finally {
      this.#working--;
      this.#changed();
    }
  }

  #noRoom(): string | null {
    const n = this.#waiting.length;
    return n === 0 ? null : `The table is full: ${MAX_THINGS} things at most. Remove ${n === 1 ? "one" : n} to make room for ${this.#waiting.join(", ")}.`;
  }

  /** Something else is asked for here. Why the version to show is not on the table stays: it still is not. */
  #forgetProblem(): void {
    if (this.#refused) return;
    this.#problem = null;
    this.#changed();
  }

  #fail(e: unknown): void {
    if (this.#closed) return;
    this.#problem = messageOf(e);
    this.#changed();
  }

  #wake(): void {
    this.#stillFor = 0;
    this.#changed();
  }

  /** Tells the page, once per turn of the event loop at most. */
  #changed(): void {
    if (this.#queued || this.#closed) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      if (!this.#closed) this.#emit(this.#snapshot());
    });
  }

  #snapshot(): Snapshot {
    const world = this.#world;
    const shapes = [...this.#ratios].filter(([v]) => this.#things.some((t) => t.version === v)).map(([, r]) => r);
    return {
      things: this.#things.map(({ id, kind, name, version, body, fallen, own, data }) => ({
        id, kind, name, version, fallen, mass: world?.mass(body) ?? 0, printed: own?.mass, holds: data?.held.map((h) => h.name) ?? [],
      })),
      selected: this.#selected,
      tool: this.#tool,
      holding: this.#hold !== null,
      full: Math.max(this.#things.length, this.#contents.items.length) >= MAX_THINGS,
      push: this.#push,
      ready: this.#framed,
      working: this.#working > 0 ? "Working out how the model touches things…" : null,
      problem: this.#problem ?? this.#unplaced ?? this.#noRoom(),
      missingWalls: shapes.filter((s) => s.ratio < TRUE_SHAPE[0]).map((s) => s.name),
      filledCorners: shapes.filter((s) => s.ratio > TRUE_SHAPE[1]).map((s) => s.name),
    };
  }
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Not crypto.randomUUID(): that needs a secure context, and browsers do not agree that http://localhost is one. */
const newId = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

async function fetchMesh(version: number): Promise<ViewerMesh> {
  const res = await fetch(`/mesh/${version}`);
  if (!res.ok) throw new Error(`Version ${version} is no longer on the server.`);
  return decodeViewerMesh(await res.arrayBuffer());
}
