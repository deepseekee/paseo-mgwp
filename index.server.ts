import { z } from "zod";
import { fetchQuota } from "./server/quota.mjs";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { negotiateProviderCapabilities, requireProviderCapabilities } from "@getpaseo/plugin/server/provider";
import { register } from "./server/provider.mjs";
import { startMcp } from "./server/mcp.mjs";

export default function contribute(server: PluginServerContext) {
  // Gemini can discover tools before the first prompt opens a workspace.
  void startMcp().catch(() => console.warn("[MGWP] mcp.start_failed"));
  server.registerUsageSource({
    id: "mgwp", label: "MGWP · Gemini", icon: "icon.svg", providers: ["mgwp"],
    input: z.object({}), refresh: "automatic", cacheTtlMs: 300_000,
    async discover(scope) {
      if (scope.kind === "session" && (scope.provider !== "mgwp" || scope.offline)) return [];
      return [{ key: "dedicated", label: "Gemini Web", provider: "mgwp", input: {} }];
    },
    fetch: async () => await fetchQuota() as import("@getpaseo/plugin/server/usage").UsageReport,
  });
  return register(server, negotiateProviderCapabilities, requireProviderCapabilities);
}
