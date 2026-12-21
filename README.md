# Dellivery NDR Rescue

A single Node.js service with a WhatsApp-style customer chat, a live operations console, and SQLite for conversation history and pending TMS writes.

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

### Sandbox contract status

The [sandbox hostname](https://d1koyi9gmfyw6w.cloudfront.net/) returned no public A or AAAA record during development. The test suite verifies the adapter with a local HTTP mock, including a write that commits and then drops the response. Live endpoint paths, auth, payload shape, and response decoding still need verification against the sandbox docs when the host is restored.

The provisional contract is centralized in [src/tms.js](src/tms.js). The client sends `X-API-Key`. The default feed is `GET /v1/ndr`, with `limit=50` and cursor or page pagination. A lookup first tries `GET /v1/shipments/{awb}/ndr` and falls back to the paginated feed. Pincode lookup is `GET /v1/pincodes/{pincode}`. Writes use the shipment paths below with an `Idempotency-Key` header.

| Action | Path suffix after `/v1/shipments/{awb}` | JSON fields |
| --- | --- | --- |
| Re-attempt | `/reattempt` | `date`, `slot` |
| Correct address | `/address` | `line1`, `landmark`, `pincode` |
| Return | `/rto` | Empty object |
| Prepaid link request | `/prepaid` | Empty object |
| Opt-out | `/opt-out` | Empty object |

`TMS_PATHS_JSON` overrides paths using the keys `feed`, `shipment`, `pincode`, `reattempt`, `address_update`, `rto`, `prepaid`, and `opt_out`. For example, set `{"feed":"/v1/ndr/events"}` if the published feed uses that path. `TMS_METHODS_JSON` overrides write methods by action key.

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

## Verification

```sh
npm test
npm run eval -- path/to/sample_conversations.jsonl
```

The eval runner also reads `data/pilot/sample_conversations.jsonl` by default. Download the zip asset from the [pilot release](https://github.com/neeraj0786/aiopen-r2-datasets/releases/tag/dellivery-v1) and extract it under `data/pilot`. The eval checks all labeled outcomes, including slot offsets, address fields, rejected pincodes, and one-reminder handoff. It uses a fixed Monday in India and a local pincode stub. The 300 shipped fixtures matched after tuning the parser on the same pack. That score does not measure performance on unseen chats or against the hosted TMS.

The agent uses a multilingual rules engine and sends no messages or shipment data to an LLM. The app logs generic errors without request bodies, addresses, phone numbers, or keys. Authorized conversation views and the local database contain customer-provided text and confirmed address details so ops can do their work.

See [the discovery note](docs/discovery.md) for the operational scope, metrics, and risks.
