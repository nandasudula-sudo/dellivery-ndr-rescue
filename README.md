# Dellivery NDR Rescue

A single Node.js service with a WhatsApp-style customer chat, a live operations console, and SQLite for conversation history and pending TMS writes.

See [Architecture](ARCHITECTURE.md) for the system diagram, data model, and design trade-offs.

Live deployment: [Dellivery Rescue Desk](https://dellivery-ndr-rescue-zzcf.onrender.com/).

## Reviewer access

- **Local demo.** No login is required. Run `npm start` and open the rescue desk.
- **Hosted ops console.** Enter the ops token provided privately for manual review.
- **Automated evaluation.** Supply your sandbox tenant key in the conversation-start request. The eval hooks do not require the ops token.

## Run locally

Use Node.js 22.13 or later. No package installation or credentials are required for the local demo.

```sh
npm start
```

Open [the rescue desk](http://127.0.0.1:3000). Select a case and open **Customer chat**. Try `Tomorrow morning`, followed by `Yes`. If tomorrow is a Sunday, choose another day within the next three days. Open **Timeline** to see the confirmed action, or use **Take over** to reply from the console. The demo writes to a simulated TMS. Chat links are the customer channel for the pilot and can be copied from the case; the app does not send WhatsApp or SMS notifications.

```text
TMS polling → Rescue coordinator → Customer web chat
                    ↓                       ↓
           SQLite case + timeline ← Agent or operator
                    ↓
                 TMS write
```

## TMS and deployment configuration

Copy [.env.example](.env.example) to `.env` for local configuration, or set equivalent environment variables on the host.

| Variable | Use |
| --- | --- |
| `DEMO_MODE=false` | Use the hosted TMS and protect the ops API. |
| `TMS_API_KEY` | Ops polling key. The brief supplies `POST /v1/sandbox/tenants` for issuing a sandbox key. |
| `TMS_BASE_URL` | Override the sandbox URL if Dellivery supplies a replacement. |
| `OPS_TOKEN` | Long, random secret for the operations console. Required outside demo mode. |
| `ENABLE_EVAL_HOOKS=true` | Enable the exact eval endpoints below. The default is false. |
| `DB_PATH` | SQLite file on a persistent volume. Defaults to `data/rescue.sqlite`. |
| `HOST`, `PORT` | Network address and port. Live mode defaults to `0.0.0.0:3000`. |
| `POLL_SECONDS` | Delay between polling starts. Defaults to 120 seconds. |
| `REMINDER_MINUTES`, `HANDOFF_MINUTES` | Time before the reminder and time after the reminder before ops handoff. Both default to 60 minutes. |
| `COST_PER_CONTACT_INR` | Estimated cost per contacted case for the local cost-per-rescue metric. Defaults to 0. |
| `BRAND_CONFIG_PATH` | Optional JSON indexed by brand. See [the example](docs/brands.example.json). |

Use HTTPS and **one service instance** with a persistent SQLite volume. The instance coordinates the TMS rate limit, the case locks and the reminder worker. The customer chat URL is a bearer link, so share it only with the intended recipient. The ops console accepts the configured token when opened.

The [Dockerfile](Dockerfile) runs the service on port 3000. Set `DB_PATH=/app/data/rescue.sqlite` and mount a writable persistent volume at `/app/data` when hosting the container.

### Sandbox contract

The client uses the [replacement TMS sandbox](https://d2fx6o52qv8n2b.cloudfront.net/) and sends `Authorization: Bearer <key>`. The open NDR feed uses `GET /v1/ndr?status=open&page=1&per_page=50` and follows `next_page`. The eval lookup filters by `awb` and checks closed cases if no open case matches. Pincode serviceability uses `GET /v1/pincodes/{pincode}`.

| Action | Path suffix after `/v1/shipments/{awb}` | JSON fields |
| --- | --- | --- |
| Re-attempt | `/reattempt` | `date`, `slot`, `note` |
| Correct address | `/address` | `line1`, `landmark`, `city`, `pincode` |
| Return | `/rto` | `reason` |
| Prepaid link request | `/payment-mode` | `mode: prepaid` |
| Opt-out | `/opt-out` | Empty object |

Writes use POST and include the `Idempotency-Key` header. The [TMS client](src/tms.js) supports path and method overrides through `TMS_PATHS_JSON` and `TMS_METHODS_JSON`.

A write is queued in SQLite before the first request. Retries reuse the stored operation key and exact body. The process resumes pending live writes after a restart using the ops key. For eval cases, a restart requires posting the shipment and test key to the start hook again to reattach the in-memory credential. Auth failures and other permanent TMS errors surface in the case timeline for ops.

### Eval API

```text
POST /api/eval/conversations
{"awb":"…","tms_api_key":"…"}
→ {"conversation_id":"…","messages":[{"text":"…"}]}

POST /api/eval/conversations/{id}/messages
{"text":"…"}
→ {"messages":[{"text":"…"}]}
```

The message hook waits for the immediate TMS write attempt and retries before returning. If the TMS still cannot confirm a write, the agent reports that it is checking the request and the worker retries the same operation. Eval data stays out of the ops queue.

See the [submission handoff](docs/submission.md) for a reviewer demo and deployment smoke checks.

## Verification

```sh
npm test
npm run eval -- path/to/sample_conversations.jsonl
```

The eval runner also reads `data/pilot-v1.1/sample_conversations.jsonl` by default. Download the [v1.1 pilot pack](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797841775583-dellivery_pack_v1.1.zip) and extract it under `data/pilot-v1.1`. The eval checks all labeled outcomes, including slot offsets, address fields, rejected pincodes, and one-reminder handoff. It uses a fixed Monday in India and a local pincode stub. The 300 shipped fixtures matched after tuning the parser on the same pack. That score does not measure performance on unseen chats or against the hosted TMS.

The agent uses a multilingual rules engine and sends no messages or shipment data to an LLM. The app logs generic errors without request bodies, addresses, phone numbers, or keys. Authorized conversation views and the local database contain customer-provided text and confirmed address details so ops can do their work.

See [the discovery note](docs/discovery.md) for the operational scope, metrics, and risks.

## Feature status

| Feature | Status |
| --- | --- |
| Discovery and pilot scoping | Documented in [docs/discovery.md](docs/discovery.md). |
| TMS polling and write-back | Implemented with pagination, throttling, retries, and idempotency. All five write types were verified against the sandbox from a locally running app. |
| Customer chat | English, Hinglish, Hindi, and Tamil. Includes slot confirmation, address and pincode validation, prepaid requests, returns, STOP, and one reminder before ops handoff. |
| Ops console | Shipment queue and filters, case timelines, takeover, and rescue metrics. |
| Pilot evaluation | All 300 supplied conversations matched after tuning on those fixtures. Hidden conversations have not been evaluated. |
| Hosting | Public Render Free deployment. The service can sleep, and local SQLite state can be lost on restart. |
| Outbound channels | Web chat is available through case links. WhatsApp message delivery and voice calls are outside this build. |

## AI usage log

Codex assisted with reviewing the pilot materials, drafting the discovery and architecture notes, implementing the TMS client, rules-based conversation engine and web interfaces, and writing and running tests. It also helped diagnose and fix the expired handoff timer that could immediately return a resumed case to ops.

The deployed agent uses local rules and localized message templates. It does not call an LLM or send conversation text to a model provider.
