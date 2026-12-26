# Backend architecture

The server has one process per replica. Redis serializes room changes, and each replica delivers private snapshots to its own WebSocket connections.

```text
src/
├── index.ts
├── server.ts
├── config.ts
├── domain/
│   ├── room.ts
│   ├── round.ts
│   ├── computer.ts
│   ├── deck.ts
│   ├── snapshot.ts
│   └── errors.ts
├── application/
│   ├── room-service.ts
│   └── computer-scheduler.ts
├── transport/
│   ├── http/
│   │   └── routes.ts
│   └── websocket/
│       ├── gateway.ts
│       ├── connections.ts
│       ├── heartbeat.ts
│       └── protocol.ts
├── redis/
│   ├── room-store.ts
│   ├── room-subscriber.ts
│   └── scripts.ts
└── logger.ts
```

## Responsibilities

| Module | Responsibility |
| --- | --- |
| `index.ts` | Read process settings, listen on the configured port and handle termination signals |
| `server.ts` | Construct dependencies, bind HTTP and WebSocket transports, and coordinate startup and shutdown |
| `config.ts` | Centralize game constants, timeouts, limits and validated deployment settings |
| `domain/room.ts` | Represent rooms and seats, manage admission and connection ownership, and expire reservations |
| `domain/round.ts` | Validate and apply titles, passes, winning claims and rematch votes |
| `domain/computer.ts` | Choose actions using only the computer’s hand; plan and revalidate durable tasks |
| `domain/deck.ts` | Create and shuffle slips, deal hands and verify a winning hand |
| `domain/snapshot.ts` | Build the private snapshot for one player |
| `domain/errors.ts` | Define stable error codes independently of display messages |
| `application/room-service.ts` | Execute room operations through a small persistence interface |
| `application/computer-scheduler.ts` | Poll due work, invoke trusted room actions and await in-flight polling during shutdown |
| `transport/http/routes.ts` | Validate entry requests, map errors to HTTP responses and expose health probes |
| `transport/websocket/gateway.ts` | Authenticate socket messages, dispatch actions and acknowledge completion |
| `transport/websocket/connections.ts` | Track local connections, fence replaced sessions and deliver increasing private snapshots |
| `transport/websocket/heartbeat.ts` | Check socket liveness, renew local leases and reconcile missed updates |
| `transport/websocket/protocol.ts` | Validate incoming frames and shared entry field shapes |
| `redis/room-store.ts` | Store rooms, handle idempotent admission and retry contended commits |
| `redis/room-subscriber.ts` | Own the notification connection, resubscription, synchronization health and refresh dispatch |
| `redis/scripts.ts` | Define Redis keys, the update channel and atomic commit scripts |
| `logger.ts` | Produce structured instance logs and filter optional room events |

The domain imports no Redis, Express or WebSocket code. The application depends on the `RoomRepository` interface declared beside `RoomService`. `RoomStore` implements that interface. Transports invoke the application and have no direct Redis connection. Only `server.ts` assembles the concrete components. Process environment reads happen through `loadConfig`.

## Action flow

```mermaid
sequenceDiagram
    participant Player
    participant Gateway
    participant Rooms as RoomService
    participant Store as RoomStore
    participant Redis
    participant Subscriber as Other replica subscriber
    participant Peers as Other replica connections
    Player->>Gateway: Versioned action
    Gateway->>Rooms: Execute for authenticated connection
    Rooms->>Store: Update with domain mutation
    Store->>Redis: Read room
    Redis-->>Store: Original room
    Note over Rooms,Store: Domain validates and mutates a fresh copy
    Store->>Redis: Compare original, commit and publish atomically
    Redis-->>Store: Commit succeeded
    Store-->>Gateway: Committed room
    Gateway-->>Player: Private snapshot, then acknowledgement
    Redis-->>Subscriber: Room identifier
    Subscriber->>Redis: Read latest committed room
    Redis-->>Subscriber: Room
    Subscriber->>Peers: Broadcast private snapshots
```

Notifications and the local response can arrive in either order. Each connection tracks its delivered room version, so older or duplicate snapshots cannot overwrite newer state. Notifications contain only a room identifier, and each recipient receives its own hand through `view()`.

## Consistency guarantees

`RoomStore.update()` can execute its mutation callback more than once when a competing commit wins. A callback must be synchronous, mutate only the supplied room and have no external effects. Network sends, logs describing a successful action and other irreversible work belong after the update resolves. Visible changes must increment the room version.

Lua compares the entire original serialized room before committing. The successful commit publishes in that same Redis operation. An unsuccessful comparison publishes nothing and causes a fresh read and validation. Competing winning claims at the same version produce one winner and one score increment. The losing claim is rejected after revalidation.

Admission also commits its retry receipt atomically. Human receipt identities and the notification channel are unchanged. Computer seats and tasks extend room JSON, and a new sorted set indexes due rooms. Upgrade every writer before enabling computer games; old writers do not maintain this index. Lease renewals update persistence without publishing unless seat expiry changes visible state.

Pub/Sub is transient. The ten-second heartbeat renews local connection leases and broadcasts the current committed room, which also recovers missed notifications. Redis restores subscriptions when its notification connection reconnects. A resume performs a follow-up read to close the registration gap. That read runs independently of the command gate so the first action can follow the initial snapshot immediately.

Each instance still reads its own notifications when it has local players in the room. Deduplication happens before socket delivery. Adding notification metadata or consolidating reads can be evaluated when measurements justify the extra complexity.

## Health and lifecycle

| Endpoint | Meaning |
| --- | --- |
| `/health/live` | HTTP is responding |
| `/health/ready` | Startup completed, the command connection is ready and the process is accepting work |
| `/health` | JSON showing the instance, command connection and subscriber health |

The detailed health endpoint returns 200 for `ready` and 503 for `degraded`, `unavailable` or `draining`. Subscriber failure is `degraded` when the command connection is still ready. The readiness probe continues to pass in that condition, keeping command processing and heartbeat recovery available. Operators should monitor detailed health to detect delayed cross-replica delivery.

Shutdown stops and awaits the computer scheduler, stops the heartbeat, drains sockets and in-flight work, detaches locally owned seats, closes the subscriber and closes the command connection. Existing process signal handlers bound shutdown to ten seconds. Reconnecting clients can resume on either replica. Abrupt process failure continues to rely on lease expiry and session resumption. Immediately after a replica stops, Docker DNS and upstream failure detection can briefly produce an unsuccessful handshake. The frontend retries connections with backoff and reuses the same session credentials.

## Verification

Run `TEST_REDIS_URL=redis://127.0.0.1:16379/14 npm test` against a dedicated Redis database. Tests are grouped into `test/unit` and `test/integration`, with shared backend, room and player fixtures in `test/helpers`. Unit tests work without Redis.

Integration scenarios cover atomic admission, retry behaviour, lease-only writes, split-replica passing, concurrent winning claims, subscriber reconnection, missed-notification recovery, degradation reporting, and cross-replica session resumption. The missed-notification test uses the production heartbeat interval so it checks the actual recovery path.

## Computer scheduling

After a successful domain mutation, the store plans computer actions from each computer’s own hand and turn. A task stores its identity, round, hand/turn signature and due time in the room. Unchanged decisions retain their deadlines. Lua commits the room, the earliest due timestamp in `parchi:v2:computer-due` and notification atomically. Both replicas poll the shared index. The application revalidates each task through `RoomStore.update`, so competing workers retry against the winning state and cannot apply the same pass or score twice. No process owns a room or durable timer. A surviving replica picks up due work. Pausing, finishing or removing the last human cancels work; missing room keys have stale schedule entries reclaimed.
