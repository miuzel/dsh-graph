# Standalone Web board

`goal-graph serve` serves the same two-dimensional board as the DSH plugin. It loads the packaged `lib/client.js`, its extracted stylesheet, and an offline React/ReactDOM shim. It does not require a CDN, a DSH profile, or an active DSH session.

## Local credentials

Initialize and run the service with explicit graph/workspace/state paths, as documented in the service installation guide. On initialization (or first start after upgrading), two separate private credentials exist:

- `<state-dir>/token`: MCP credential. It can create a **read-only** browser session for compatibility. It never grants Web writes or delivery approval, even when MCP `--allow-write` is enabled.
- `<state-dir>/web-login/token`: local-human Web credential. Paste it into the login form to obtain a human browser session. Do not give this credential to an MCP client.

Both files are generated with OS randomness and protected by the existing CredentialStore (private directories, mode 0600 files). Tokens are not printed, put into URLs, or embedded into static assets. The browser only retains an HttpOnly, SameSite=Strict session Cookie. Token rotation/revocation invalidates current browser sessions. Uninstall removes both service-owned credential files, preserving graph data and unknown state files.

Web writes require the exact 127.0.0.1 socket peer, an allowlisted local Host, a matching Origin, and a session obtained with the separate Web credential. A Bearer header is rejected on every Web API. Request-supplied actor, workspace, or root cannot change the configured graph root or the server-derived `human:web` actor.

## Human operations and DSH capabilities

Version/goal creation, descriptions, criteria, tags, budgets, scheduling/state moves, search/filtering, shared cards, memory, settings, archiving, and delivery acceptance use the plugin's existing controls. The REST adapter calls core operations; it does not implement another state machine. Clicking Accept in the separately authenticated browser resolves delivery directly as `human:web`; external MCP clients still cannot approve delivery.

DSH supervisor conversation, session navigation, live session panels, PM polishing and child dispatch are hidden. Dragging into execution explains that standalone only changes graph state and that execution belongs in an external MCP client. The same core transition rules remain in force.

## Build and package

The regular `bash scripts/build.sh` also bundles the declared build-time React, ReactDOM and esbuild dependencies into `lib/standalone.js`. The service and CLI packages carry that bundle, the plugin client/style, prompts and diagrams. Runtime installation does not need React or esbuild. No generated files are maintained as source.

Embedded design diagrams keep their packaged source and receive content-hash CSP permissions for their exact scripts/styles; the board shell permits only same-origin scripts/styles. Diagram framing is same-origin only; the main board cannot be framed.
