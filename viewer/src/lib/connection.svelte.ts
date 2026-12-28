import type { StressSetup, StressStatus } from "../../../src/lab/types.js";
import { changeTable, NEW_TABLE, type TableChange, type TableContents } from "../../../src/physics/table-contents.js";
import type { ChangeTable, HistoryEntry, ModelUpdate, RequestModel, ServerMessage, ShowMode } from "./protocol.js";

export type ConnectionStatus = "connecting" | "connected" | "disconnected";

const RETRY_MS = 2000;

/** WebSocket to the viewer server: connection status, version history and model updates. Reconnects on its own. */
export class ViewerConnection {
  status = $state<ConnectionStatus>("connecting");
  history = $state.raw<HistoryEntry[]>([]);
  /** The server has told which versions there are: from then on, no history means no model. */
  known = $state(false);
  /** The latest force test setup the server sent, with the version it belongs to. */
  stressSetup = $state.raw<{ version: number; setup: StressSetup } | null>(null);
  /** The latest status per version: another page may be testing another one. */
  stressStatuses = $state.raw<ReadonlyMap<number, StressStatus>>(new Map());

  /** What is on the table of the Try it tab, in this page and every other one. */
  table = $state.raw<TableContents>(NEW_TABLE);

  readonly #onUpdate: (update: ModelUpdate) => void;
  readonly #onShowMode: (mode: ShowMode["mode"]) => void;
  #ws: WebSocket | null = null;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #closed = false;

  /** `onUpdate` gets every model-update message: a new render, a renamed version, or a requested history entry. */
  constructor(onUpdate: (update: ModelUpdate) => void, onShowMode: (mode: ShowMode["mode"]) => void = () => {}) {
    this.#onUpdate = onUpdate;
    this.#onShowMode = onShowMode;
  }

  connect(): void {
    this.#closed = false;
    // The server accepts WebSockets on any path; /ws keeps them apart from Vite's own in dev.
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`);
    this.#ws = ws;
    ws.onopen = () => {
      this.status = "connected";
    };
    ws.onmessage = (e) => this.#receive(e.data);
    ws.onclose = () => {
      if (this.#closed || this.#ws !== ws) return;
      this.status = "disconnected";
      this.#retry = setTimeout(() => this.connect(), RETRY_MS);
    };
    ws.onerror = () => ws.close();
  }

  /** Asks the server to send a history version as a model-update. */
  requestModel(version: number): void {
    if (this.#ws?.readyState !== WebSocket.OPEN) return;
    const msg: RequestModel = { type: "request-model", version };
    this.#ws.send(JSON.stringify(msg));
  }

  /** Changes the table in every page. Without a connection, only in this one until the server is back. */
  changeTable(change: TableChange): void {
    if (this.#ws?.readyState === WebSocket.OPEN) {
      const msg: ChangeTable = { type: "table-change", change };
      this.#ws.send(JSON.stringify(msg));
    } else {
      this.table = changeTable(this.table, change);
    }
  }

  close(): void {
    this.#closed = true;
    clearTimeout(this.#retry);
    this.#ws?.close();
    this.#ws = null;
  }

  #receive(data: unknown): void {
    let msg: ServerMessage;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (msg.type === "model-history") {
      this.history = msg.versions;
      this.known = true;
    } else if (msg.type === "model-update") {
      const { version, title, timestamp } = msg;
      this.history = this.history.some((h) => h.version === version)
        ? this.history.map((h) => (h.version === version ? { ...h, title } : h))
        : [...this.history, { version, title, timestamp }];
      this.#onUpdate(msg);
    } else if (msg.type === "table") {
      this.table = msg.contents;
    } else if (msg.type === "stress-setup") {
      this.stressSetup = { version: msg.version, setup: msg.setup };
    } else if (msg.type === "stress-status") {
      this.stressStatuses = new Map(this.stressStatuses).set(msg.version, msg.status);
    } else if (msg.type === "show-mode") {
      this.#onShowMode(msg.mode);
    }
  }
}
