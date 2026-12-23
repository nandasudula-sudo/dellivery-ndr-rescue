# Dellivery NDR Rescue architecture

One Node.js service serves the customer web chat, the operations console, and the evaluation API. It also runs the TMS poller and the reminder and write-back worker. SQLite stores conversation state on the same instance.

```mermaid
flowchart LR
    TMS["Dellivery TMS sandbox"]
    Chat["Customer web chat"]
    Desk["Ops console"]
    Eval["Assessment evaluator"]

    subgraph App["Single Node.js service"]
        API["HTTP API"]
        Poll["NDR poller"]
        Agent["Rescue coordinator"]
        Worker["Reminder and retry worker"]
        Client["Rate-limited TMS client"]
    end

    DB[("SQLite")]
    Chat <-->|Messages| API
    Desk <-->|Queue, timeline, takeover| API
    Eval <-->|Exact eval hooks| API
    API --> Agent
    Poll -->|Fetch open NDRs| Client
    Poll -->|Open cases| Agent
    Worker -->|Remind, hand off, retry| Agent
    Agent <-->|Cases, timeline, pending writes, opt-outs| DB
    Agent -->|AWB lookup, pincode check, write-back| Client
    Client <--> TMS
```

## Case lifecycle

1. The [poller](src/server.js) reads the open NDR feed using the configured sandbox key. It follows pagination and opens one ops case per NDR. For automated tests, the start hook looks up the supplied AWB with the evaluator's key and opens an eval case that stays out of the ops queue.
2. The [coordinator](src/rescue.js) opens the conversation based on the failure reason and language. The rules engine collects details, validates delivery dates in India time, checks serviceability for address changes, and asks the customer to confirm the proposed action.
3. On confirmation, the coordinator saves the action and its idempotency key in SQLite before calling the TMS. The [client](src/tms.js) paces requests per API key, respects retry delays, and retries transient failures. When a write response is lost, the same key and payload are reused. The coordinator records a confirmed outcome only after the TMS acknowledges it.
4. The worker sends one reminder before handing an unanswered case to ops. While an operator is in control, customer replies are recorded and the operator responds. **Resume agent** returns control to the agent without reapplying the expired handoff timer. STOP immediately suppresses further outreach and queues an opt-out write.

With `ENABLE_EVAL_HOOKS=true`, the evaluator calls `POST /api/eval/conversations` followed by `POST /api/eval/conversations/{id}/messages`. The message hook waits for the immediate write attempt and its retries. A write that remains uncertain stays queued for the worker.

## Data model

The [SQLite schema](src/store.js) uses two tables.

| Table | Key and fields | Purpose |
|---|---|---|
| `conversations` | UUID `id`. Unique constraint on `(tenant, event, mode)`. The `data` column stores the case as JSON. | Separates ops and eval conversations and prevents duplicate cases for the same tenant, NDR, and mode. |
| `optouts` | `contact` primary key, derived from tenant and customer identifier | Suppresses contact across that customer's cases for the same tenant. |

The case JSON holds shipment metadata, language, status, messages, timestamped timeline events, reminder and handoff timestamps, and an optional draft or proposal. A pending write stores the action, fields, idempotency key, and next retry time. Confirmed outcomes supply the fields and timestamps used by the ops console. Cases are keyed by NDR, so an AWB can have multiple cases if the TMS reports multiple failed attempts.

The ops API requires a token in live mode. The customer link grants access to its conversation. Customer text and submitted address details are stored for the conversation and write-back, while application logs omit request bodies and credentials. The agent uses local rules and sends no customer data to an LLM. TMS keys are held in process memory. After a process restart with an intact database, the live client resumes using the configured key, while an eval client must be reattached through the start hook.

## Trade-offs

| Decision | Benefit for the pilot | Cost or limitation |
|---|---|---|
| One process for HTTP, polling, and background work | Simple deployment and tracing from a customer reply to a TMS write | Contact locks and rate limiting are process-local. Run one instance. Multiple replicas would need shared coordination. |
| SQLite with pending writes stored on the case | Persists an accepted customer decision before calling the TMS and recovers after a restart when the database survives | Requires persistent storage for recovery. Render Free can discard the database on spin-down, restart, or redeploy. The worker also pauses while the service sleeps. |
| Poll the paginated TMS feed | Recovers from missed webhook delivery and uses one intake path | Intake can lag by a polling cycle and consumes the same per-key rate budget as other TMS operations. |
| Rules-based agent | Predictable actions, straightforward fixture evaluation, and no external model dependency | Unseen phrasing and mixed intents can require operator help. |
| WhatsApp-style web chat | Reviewers and operators can test the complete flow without a messaging provider | Operators share the chat link. The contacted metric measures outreach started in the app, and the rescue rate measures confirmed re-attempts or address corrections. Final delivery success requires courier outcomes. |
