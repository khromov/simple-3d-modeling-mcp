/** What people see who start the server in a terminal, where no MCP client can talk to it. */

import { PACKAGE_VERSION } from "./paths.js";

/** The part of the website (docs/index.html) that says how to add the server to each client. */
export const SETUP_URL = "https://khromov.github.io/sketchpad-3d-model-mcp/#install";

/**
 * Whether a person started the server, and not an MCP client. A client writes to stdin and reads stdout, so
 * at least one of them is a pipe then, also in `cat requests.jsonl | npx …` and `npx … | tee log`.
 */
export function startedByHand(stdin: { isTTY?: boolean }, stdout: { isTTY?: boolean }): boolean {
  return Boolean(stdin.isTTY && stdout.isTTY);
}

export function setupHelp(): string {
  return `
Sketchpad 3D MCP ${PACKAGE_VERSION}

This is an MCP server. Your AI assistant starts it when needed, so there is
nothing to run here. To add it to Claude, ChatGPT, VS Code or another assistant,
follow the setup guide:

  ${SETUP_URL}
`;
}
