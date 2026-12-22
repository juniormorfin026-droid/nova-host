# Cloudflare Worker source

This folder is the deployable remote MCP Worker. It has no runtime npm dependencies. Cloudflare Workers Builds installs/uses Wrangler in its hosted build environment; do not run npm or Wrangler on your own computer.

Files:
- `worker.js` — Streamable HTTP MCP handler plus Durable Object WebSocket relay.
- `wrangler.jsonc` — Worker name, Durable Object binding, and the first SQLite Durable Object migration.
- `package.json` — Wrangler build dependency and ES module mode.

Required Cloudflare Worker Secrets:
- `MCP_BEARER_TOKEN`
- `STUDIO_PAIR_TOKEN`

Connect the GitHub repository using Cloudflare Workers Builds and set this folder as the root directory. Use `npx wrangler deploy` as the deploy command. Do not put secrets in this folder or GitHub.
