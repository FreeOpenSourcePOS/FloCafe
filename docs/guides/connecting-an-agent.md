# Connecting an agent

How to connect Claude Code or another MCP client to a store, and how to build an integration that works
in both directions. How it is built is in
[AI assistant](../architecture/ai-assistant.md#local-mcp-server-opt-in).

Try it on a test store first. A connected agent works on live data.

## On the computer that runs FloCafe

1. In FloCafe, open Settings → AI assistant and switch on the local MCP server.
2. Make a token. Choose its permissions, and allow changes only if the agent needs them.
3. Copy the token. In your own terminal, save it to a variable without showing it:

   ```sh
   read -rs FLOCAFE_MCP_TOKEN
   ```

4. Add the server. The settings card shows this command with the right port:

   ```sh
   claude mcp add --transport http flocafe http://127.0.0.1:3004/mcp --header "Authorization: Bearer $FLOCAFE_MCP_TOKEN"
   ```

Keep the default local scope. A project scope would write the token to a `.mcp.json` that can be
committed. `claude mcp list` shows whether it connected.

Everyday changes run at once. For anything sensitive the agent prepares a request, and you decide in
**Agent requests** in the sidebar.

## On another computer

The local server cannot be reached from another computer. Use the package in `mcp/`, which works with an
API key and the scopes you give it.

1. In Settings → Integrations, turn the API on and make a key.
2. Get the repository and install the package. It needs Node.js 20 or later:

   ```sh
   npm ci --prefix mcp
   ```

3. Save the key in a variable, then add the server with the store's address on your network:

   ```sh
   read -rs FLOCAFE_API_KEY
   ```

   ```sh
   claude mcp add flocafe-remote -e FLOCAFE_URL=http://192.168.1.20:3001 -e FLOCAFE_API_KEY="$FLOCAFE_API_KEY" -- node "$PWD/mcp/index.mjs"
   ```

Plain `http` is accepted only for the same computer or a private network. On such a network the key is
not encrypted in transit, so use a network you trust. Over the internet, use the store's `https`
address on the [ordering gateway](../architecture/cloud-integrations.md#ordering-gateway) with API
access switched on.

## A two-way integration

[`mcp/examples/two-way.mjs`](../../mcp/examples/two-way.mjs) is a small website back end. It sends its
orders to FloCafe and follows their status.

1. Ask the agent to connect your website, or do it in Settings → Integrations. You need an API key with
   `orders:read`, `orders:write`, `events:read` and `menu:read`.
2. Put the program behind a public `https` address. A webhook cannot be sent to a private address.
3. Add a webhook for `https://<your address>/flocafe` with the events `order.created` and
   `order.status_changed`, linked to the key.
4. Make a long random `WEBSITE_ORDER_TOKEN`. Your website sends it as `Authorization: Bearer` with
   every order, so a visitor cannot send orders to the program directly.
5. Start the program with these values in its environment:

   ```sh
   FLOCAFE_URL=https://<store>/api/integrations/v1 FLOCAFE_API_KEY=... FLOCAFE_WEBHOOK_SECRET=... WEBSITE_ORDER_TOKEN=... node mcp/examples/two-way.mjs
   ```

6. Ask the agent to run `integration_check`. It reports `passed` when the signed event arrived and the
   program answered with its key. Otherwise it names the step that failed.

What the sample shows:

- The same website order always sends the same `Idempotency-Key`, so a retry cannot order twice.
- It verifies the signature and time of each webhook, answers at once, and handles each event id once.
- Events carry ids, so it reads the order after each one.
- At start it reads `GET /events` to catch up on what it missed.

## Taking access away

Revoke a token in Settings → AI assistant, or a key in Settings → Integrations. It stops at once and its
waiting requests end.
