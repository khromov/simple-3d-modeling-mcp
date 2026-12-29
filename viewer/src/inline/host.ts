/**
 * The view's side of MCP Apps: JSON-RPC with the client around it, over postMessage
 * (https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx).
 * Written out here because the official SDK would add an MCP client and a schema library to the page,
 * for the few messages it needs.
 */

export interface HostContext {
  theme?: "light" | "dark";
  displayMode?: "inline" | "fullscreen" | "pip";
  availableDisplayModes?: string[];
  /** With `height`, the client decides how high the view is; with `maxHeight`, the view does, up to there. */
  containerDimensions?: { height?: number; maxHeight?: number };
  /** Space at the edges that the client covers with its own controls, in px. */
  safeAreaInsets?: { top: number; right: number; bottom: number; left: number };
}

export interface ToolResult {
  content?: { type: string; text?: string; data?: string; mimeType?: string }[];
  structuredContent?: unknown;
  isError?: boolean;
  _meta?: Record<string, unknown>;
}

export interface HostEvents {
  /** At the start, and whenever something in it changes. */
  oncontext(context: HostContext): void;
  /** The tool call that this view belongs to is done. */
  onresult(result: ToolResult): void;
  oncancelled(): void;
  /** The client is about to remove the view. */
  onteardown(): void;
}

interface Message {
  jsonrpc: "2.0";
  id?: string | number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
}

export class Host {
  /** The client passes tool calls on to the server. */
  canCallTools = false;
  #context: HostContext = {};
  #nextId = 1;
  readonly #waiting = new Map<string | number, { resolve: (result: never) => void; reject: (error: Error) => void }>();
  readonly #post: (message: Message) => void;
  readonly #events: HostEvents;

  /** `post` sends a message to the client; its messages go to receive(). */
  constructor(post: (message: Message) => void, events: HostEvents) {
    this.#post = post;
    this.#events = events;
  }

  async connect(): Promise<void> {
    const { hostCapabilities, hostContext } = await this.#request<{ hostCapabilities?: { serverTools?: object }; hostContext?: HostContext }>("ui/initialize", {
      protocolVersion: "2026-01-26",
      appInfo: { name: "sketchpad-3d-view", version: "1.0.0" },
      appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] },
    });
    this.canCallTools = hostCapabilities?.serverTools !== undefined;
    this.#update(hostContext ?? {});
    this.#notify("ui/notifications/initialized", {});
  }

  callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    return this.#request("tools/call", { name, arguments: args });
  }

  async setDisplayMode(mode: "inline" | "fullscreen"): Promise<void> {
    // The client decides, and may stay as it is.
    const result = await this.#request<{ mode: HostContext["displayMode"] }>("ui/request-display-mode", { mode });
    this.#update({ displayMode: result.mode });
  }

  /** Tells the client how much room the view wants. */
  resize(width: number, height: number): void {
    this.#notify("ui/notifications/size-changed", { width, height });
  }

  receive(message: Message): void {
    if (message?.jsonrpc !== "2.0") return;
    const { id, method, params } = message;
    if (method === undefined) {
      const waiting = id === undefined ? undefined : this.#waiting.get(id);
      if (!waiting) return;
      this.#waiting.delete(id!);
      if (message.error) waiting.reject(new Error(message.error.message));
      else waiting.resolve(message.result as never);
    } else if (id !== undefined) {
      if (method === "ui/resource-teardown") this.#events.onteardown();
      const known = method === "ui/resource-teardown" || method === "ping";
      this.#post({ jsonrpc: "2.0", id, ...(known ? { result: {} } : { error: { code: -32601, message: `Method not found: ${method}` } }) });
    } else if (method === "ui/notifications/tool-result") this.#events.onresult(params as ToolResult);
    else if (method === "ui/notifications/tool-cancelled") this.#events.oncancelled();
    else if (method === "ui/notifications/host-context-changed") this.#update(params as HostContext);
  }

  /** The client only sends what has changed. */
  #update(context: HostContext): void {
    this.#context = { ...this.#context, ...context };
    this.#events.oncontext(this.#context);
  }

  #notify(method: string, params: object): void {
    this.#post({ jsonrpc: "2.0", method, params });
  }

  #request<T>(method: string, params: object): Promise<T> {
    const id = this.#nextId++;
    return new Promise<T>((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject });
      this.#post({ jsonrpc: "2.0", id, method, params });
    });
  }
}
