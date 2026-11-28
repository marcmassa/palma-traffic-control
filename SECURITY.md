# Security Policy

## Supported versions

Proxffic does not publish numbered releases. Security fixes are applied to the current main line of this repository and to the public demo at <https://proxffic.vercel.app>.

## What is open by design

The demo is an open hackathon project. These are known properties, not vulnerabilities to report:

- The operator dashboard and its command endpoints (`POST /api/*`) have no authentication. Anyone can change the shared simulation.
- Simulation state is public through `GET /api/state`, `/ws` and the citizen endpoints.

Do not deploy the dashboard in front of real traffic infrastructure without adding operator authentication.

## What is worth reporting

- A provider key or other secret exposed in a response, a WebSocket message, a log or the client bundle.
- A request that makes the server spend provider quota beyond the documented limit (one Google sync per minute).
- Input that crashes the server or leaves the simulation unable to tick.
- Any way to read or write outside the simulation state.

## Reporting a vulnerability

Open an issue in this repository's tracker with the affected path, a short description and a minimal reproduction. If the report contains a secret or an exploit that could cost the maintainer money, do not post the details publicly: open an issue asking for a private channel instead.

You will receive an acknowledgement when the report is triaged.

## Handling keys

- Provider keys are read from environment variables on the server and are never sent to the browser.
- The browser key for Maps JavaScript API is visible to every visitor by nature. Restrict it to that API and to your own domains, and use a separate key for the server.
- `.env` files are ignored by git and excluded from Vercel uploads by `.vercelignore`.
