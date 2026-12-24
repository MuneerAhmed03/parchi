# Parchi game server

Use a frontend that implements the v2 room protocol. This restructuring preserves the v2 HTTP and WebSocket messages and Redis data format. Deployments upgrading from the older protocol must drain their existing games. Use a dedicated Redis database for tests.

## Local integration

Use Node 22.22.0 or newer and pnpm 9.15.9. From this repository:

```sh
docker run --rm -d --name parchi-review -p 127.0.0.1:16379:6379 redis:7.4-alpine
npx -y pnpm@9.15.9 install --frozen-lockfile
TEST_REDIS_URL=redis://127.0.0.1:16379 npm test
REDIS_URL=redis://127.0.0.1:16379 APP_ORIGIN=http://localhost:3000 npm start
```

`npm test` builds the server. Without `TEST_REDIS_URL`, Redis integration tests skip and unit tests still run. Use a dedicated test database. Start the frontend in a separate terminal as described in its README. Stop Node with Ctrl+C, then `docker stop parchi-review` to discard the temporary Redis instance.

## Runtime contract

- Each application instance owns its connected WebSockets. Redis stores one atomic room snapshot per `parchi:v2:<code>` with a 30-minute TTL renewed on activity. Entry receipts expire after 60 seconds. Use standalone Redis, not Redis Cluster.
- Admission and room writes that change the version publish the room code on `parchi:v2:room-updates` in the same Lua script as the commit. Each instance with local peers for that room reads the latest snapshot, builds private views and skips versions already sent. Lease-only heartbeat writes do not publish. If a notification is missed, the receiving instance's next successful heartbeat reconciles the room, normally within about 10 seconds.
- HTTP `POST /create-room` accepts `{playerName}`; `POST /join-room` also needs `roomId`. Send JSON and the configured browser Origin. Requests may include a secret random 64-character lowercase hex `Idempotency-Key`; reuse only for retries of that entry. Both return `{roomId, token}`. Never log request keys or tokens.
- Open `/ws` and send `{type:'resume', roomId, token}` within 10 seconds. The newest authenticated connection owns the seat. Snapshots include only the recipient’s hand. Send `submit_title` with `title`, `play_card` with `cardId`, `claim_win`, or `rematch` with boolean `ready` and the snapshot’s `round` and `version`. `room_exit` releases the seat. Failed commands return `error`; successful actions return `ack` after the snapshot.
- Pass events expose seat indexes and version only. A successful claim reveals the winning seat and title, and increments that player's room wins. Scores survive reconnects and deals, not seat replacement or room expiry. Rematch votes can arrive concurrently within a round. Disconnecting withdraws a vote; four connected yes votes start the next round automatically. Deploy both clients and server together: host-only restart is retired.
- Four connected players with distinct normalized titles start a round. A win requires exactly four matching cards. Competing valid claims at the same room version are decided by the first successful Redis commit. An authenticated resume can restore a reserved seat on either instance. An abandoned connection can keep its lease for up to 35 seconds after a crash before the 60-second disconnect grace period starts. Vacant game seats retain their hand and turn. A room with no remaining reservations cannot be resumed.
- `GET /health/live` checks HTTP availability. `/health/ready` checks startup, the Redis command connection and draining. `GET /health` returns JSON with the instance, command connection and subscriber status. It returns 503 when synchronization is degraded. A subscriber outage keeps `/health/ready` at 200 while commands and heartbeat reconciliation are available. Production requires `REDIS_URL` and an exact `APP_ORIGIN` without a trailing slash. `PORT` defaults to 8082.

## Code structure

The backend separates game rules, application operations, transports and Redis persistence. Redis modules live directly under `src/redis`. The module responsibilities, consistency guarantees and testing workflow are documented in [Backend architecture](docs/backend-architecture.md).

## Deployment

Copy `.env.example` to `.env` and set `APP_ORIGIN` to the exact frontend origin. `docker compose up -d --build --wait` runs two replicas of the same backend image, Redis with AOF, and an Nginx HTTP/WebSocket proxy. Nginx resolves the current replica addresses through Docker DNS and selects the upstream with the fewest active connections. An open WebSocket stays on its upstream and a reconnect can go to either replica. Recreate Nginx along with the app when upgrading from the single-backend configuration so it loads the updated config.

Only the proxy publishes a port. It binds to `127.0.0.1:8082` by default. Set `API_BIND_ADDRESS` and `API_PORT` in `.env` to change the host binding. For HTTPS/WSS, terminate TLS in a reverse proxy and configure the frontend API origin at build time. Route `/ws`, `/create-room` and `/join-room` to this service for same-origin hosting. Retain the Redis volume during restarts. Both replicas share a Redis instance and the same host, so losing either shared dependency interrupts the service.

Check both replicas with `docker compose ps` and the proxied readiness endpoint with `curl -i http://127.0.0.1:8082/health/ready`. The readiness response includes `X-Parchi-Instance`, which defaults to the container hostname. In a local review, set `LOG_ROOM_EVENTS=1` and use `docker compose logs -f app` to see which instance resumed a seat and delivered each room version. These logs omit session tokens and card data.

For synchronization health, use `curl -i http://127.0.0.1:8082/health`. Monitor this endpoint to detect a subscriber outage even when the command readiness probe is passing.
