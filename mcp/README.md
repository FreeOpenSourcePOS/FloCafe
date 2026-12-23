# FloCafe remote MCP server

An MCP server on standard input and output for a developer whose computer is not the one that runs
FloCafe. It calls the store's
[integration API](../docs/architecture/cloud-integrations.md#integration-api) with an API key.

Setup is in [Connecting an agent](../docs/guides/connecting-an-agent.md#on-another-computer).

| Variable | Value |
| --- | --- |
| `FLOCAFE_URL` | Address of the store, such as `http://192.168.1.20:3001`. Must be `https` outside a private network. |
| `FLOCAFE_API_KEY` | An API key of the store. It is never printed. |

- The tools come from the store's own OpenAPI document, limited to the scopes of the key.
- A change returns a `repeat_key`. Send it again only to retry the same change.
- Redirects are refused, so the key goes only to the address you gave.
- Sensitive actions, such as refunds and staff changes, are not part of the integration API.

The package is private and is not part of the desktop app. Its code is `index.mjs` (MCP) and
`store.mjs` (the connection).

```sh
npm ci --prefix mcp
npm test --prefix mcp
npm run test:mcp-remote   # against a throwaway store
```

[`examples/two-way.mjs`](examples/two-way.mjs) is a sample integration that works in both directions.
