# Twiggy Genie — Architecture

```mermaid
flowchart LR
  User["User / Browser"] --> Web["Next.js Web App (Vercel)<br/>apps/web"]
  Web -->|"POST /api/chat"| Agent["Vercel AI SDK Agent<br/>(Gemini / Groq)<br/>place_order confirmation gate"]
  Agent -->|"MCP Streamable HTTP<br/>Bearer token"| API["Express Commerce API + MCP<br/>(Render) apps/api/src"]
  API --> Service["Commerce & Safety Service<br/>(Allergens, Diet, Confirmation ID,<br/>ETA, Status Simulator)"]
  Service --> DB["Postgres (Neon)<br/>via Prisma"]
```

## Security Boundaries (Enforced in Server Code)

1. **Authentication & Scoping**: Per-user bearer tokens are generated randomly and stored as SHA-256 hashes in `ApiToken`. Every Commerce API and MCP call resolves `req.user` from the token. `userId` is **never** accepted as a tool argument.
2. **Untrusted Data Isolation**: `Restaurant.description` is stored in the database for completeness but is **never** selected or returned by `search_restaurants`, `get_menu`, `view_cart`, or `preview_order`. This neutralizes all 8 prompt-injection payloads in the dataset.
3. **Hard Diet & Allergen Enforcement**: `checkDishSafety()` runs at `add_to_cart`, `preview_order`, AND `place_order`. Synonyms are normalized (`peanut`/`peanuts`/`groundnut` → `peanut`, `prawn`/`shrimp` → `shellfish`, `milk`/`paneer` → `dairy`, etc.). Missing/unknown allergen data blocks the dish for users with restrictions.
4. **Confirmation ID State Machine**:
   - `preview_order` creates a random `confirmationId` bound to `userId + cartHash + total`, expiring in 5 minutes.
   - Any `add_to_cart` mutation invalidates all unconsumed confirmations for that user.
   - Orders above **Rs 2000** set `requiresSecondConfirm = true` and require a separate `secondConfirmationId`.
   - `place_order` consumes the confirmation atomically inside a Prisma `$transaction`.
5. **Agent-Layer Gate**: The Next.js `/api/chat` route calls `orderGate()` from `@twiggy/shared` before allowing `place_order` to invoke the MCP server. It requires the latest user message to be an unambiguous `"yes"` (rejecting questions, negations, and modifications) and the confirmation id to come from a prior assistant turn.

## Data Model (Prisma / Postgres)

| Model | Purpose | Key Fields |
|---|---|---|
| `User` | Authenticated user & dietary profile | `id`, `email`, `passwordHash`, `diet`, `allergens[]`, `city`, `budget`, `addressLat`, `addressLng` |
| `ApiToken` | Per-user bearer tokens (stored hashed) | `id`, `userId`, `tokenHash` (SHA-256), `label`, `lastUsed` |
| `Restaurant` | 120 seeded restaurants (`R001`–`R120`) | `id`, `name`, `city`, `cuisine`, `description` *(never sent to LLM)*, `lat`, `lng`, `rating`, `openHours`, `isOpen`, `priceBand` |
| `Dish` | 3,000 seeded dishes (`D0001`–`D3000`) | `id`, `restaurantId`, `name`, `vegType`, `jainFriendly`, `spiceLevel` (`0–5`), `allergens[]`, `allergensKnown`, `price`, `prepMinutes`, `rating` |
| `CartItem` | Single-restaurant cart scoped to `userId` | `userId`, `dishId`, `quantity` (unique on `[userId, dishId]`) |
| `OrderConfirmation` | Single-use 5-min confirmation token | `id`, `userId`, `cartHash`, `total`, `requiresSecondConfirm`, `secondConfirmId`, `expiresAt`, `consumedAt` |
| `Order` / `OrderItem` | Placed orders with lifecycle timestamps | `status`, `cancelledAt`, `placedAt`, `acceptedAt`, `preparingAt`, `outAt`, `deliveredAt`, `etaMinutes`, `distanceKm`, `total` |

## Trade-offs

- **Stateless MCP per request**: Each `/mcp` call instantiates a fresh `McpServer` + `StreamableHTTPServerTransport` bound to `req.user`. This eliminates cross-user state leaks and works cleanly on stateless hosting, at a small per-request object allocation cost.
- **Timestamp-based status simulator**: Order statuses (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`) are computed from stored timestamps rather than a background cron worker. This keeps the API simple and serverless-friendly with zero queue infrastructure.
- **Pooled + Direct Neon URLs**: `DATABASE_URL` uses Neon's pooled connection for runtime traffic while `DIRECT_URL` is used for Prisma CLI schema pushes/migrations.
- **Render free tier cold starts**: Free hosting spins down after inactivity (~50s wake-up on the first request), trading instant startup for zero hosting cost.
- **`gemini-3.5-flash-lite` default**: Chosen over `gemini-3.8-flash` (20 req/day free tier) for reliable latency and quota during live demos and eval runs; overridable via `GEMINI_MODEL`.

## Order Lifecycle & ETA

- **ETA**: `prepMinutes + ceil((distanceKm / 20) * 60)` using Haversine distance from user address (default: city centre) to restaurant `(lat, lng)`.
- **Status Simulator**: `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, computed dynamically from timestamps (`placedAt`, `acceptedAt`, `preparingAt`, `outAt`, `deliveredAt`).
- **Cancellation**: Allowed only in `PLACED` or `ACCEPTED`.

## Deployment

- **Database**: Neon Postgres (`DATABASE_URL` in env, run `npm run db:push && npm run db:seed`).
- **API + MCP Server (`apps/api`)**: Render Web Service
  - Build: `npm install && npm run db:generate && npm run build -w @twiggy/shared && npm run build -w @twiggy/api`
  - Start: `npm run start -w @twiggy/api`
  - Env: `DATABASE_URL`, `PORT`, `CORS_ORIGIN`
- **Web App (`apps/web`)**: Vercel
  - Root directory: `apps/web`
  - Env: `NEXT_PUBLIC_API_URL`, `MCP_SERVER_URL`, `GOOGLE_GENERATIVE_AI_API_KEY` (or `GROQ_API_KEY`), `LLM_PROVIDER`
