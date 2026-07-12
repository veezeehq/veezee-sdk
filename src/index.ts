// Public entry point for @veezee/sdk. A typed fetch wrapper, not an MCP
// server: no mcpName, no stdio executable. The MCP server lives at
// https://mcp.veezee.io/linkedin; this package is the REST/CLI surface.
export { VeezeeClient, VeezeeError, type VeezeeClientOptions } from "./client.js";
export * from "./types.js";
