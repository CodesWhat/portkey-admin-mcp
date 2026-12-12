import { siteUrl } from "./routes.mjs";
import { toolDomains } from "./tool-catalog.mjs";
import manual from "../../content/manual.config.json" with { type: "json" };
const toolCount = toolDomains.reduce((n, d) => n + d.tools.length, 0);
const domainCount = toolDomains.length;

export type Product = {
  id: string;
  name: string;
  role: string;
  headline: [string, string];
  description: string;
  intro: string;
  repo: string;
  action: string;
  external: string;
  note: string;
  install: string;
  features: { title: string; copy: string }[];
};
// Derived from the manual pin so moving it to a new release updates the label too.
export const release = {
  version: manual.tag.replace(/^v/, ""),
  tag: manual.tag,
  notes: `https://github.com/${manual.repo}/releases/tag/${manual.tag}`,
  commit: manual.commit,
  source: `https://github.com/${manual.repo}/tree/${manual.commit}`,
};
export const product: Product = {
  id: "portkey",
  name: "Portkey Admin MCP",
  role: "PORTKEY ADMIN API × MODEL CONTEXT PROTOCOL",
  headline: ["Administer Portkey", "from your MCP client."],
  description:
    `Bring Portkey administration into your MCP client. ${toolCount} tools across ${domainCount} domains cover prompts, configurations, analytics and governance, and you choose which ones to expose.`,
  intro: "The control plane, in your workflow.",
  repo: "CodesWhat/portkey-admin-mcp",
  action: "Connect your MCP client",
  external: `${release.source}#quick-start`,
  note: "Targets the Portkey-compatible Admin API. Not a drop-in Prisma AIRS adapter.",
  install: "claude mcp add -e PORTKEY_API_KEY=your_key portkey-admin -- npx -y portkey-admin-mcp",
  features: [
    {
      title: "Start with stdio.",
      copy: "Run the server alongside your MCP client using a scoped Portkey API credential.",
    },
    {
      title: "Keep the surface focused.",
      copy: "Select the tool domains you need instead of exposing the entire catalogue to every task.",
    },
    {
      title: "Make compatibility explicit.",
      copy: "The 0.15 line runs on the MCP v2 SDK and serves older clients on the same endpoint. Check the compatibility notes before upgrading from 0.14.x.",
    },
  ],
};
export const socialImage = {
  url: `${siteUrl}/assets/portkey.webp`,
  width: 512,
  height: 512,
  alt: "Portkey Admin MCP mascot, a glossy dark tile with a hexagon mark",
};
