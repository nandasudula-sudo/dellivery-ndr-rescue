# Submission handoff

## Reviewer quick start

Run `npm start` on Node.js 22.13 or later and open [the rescue desk](http://127.0.0.1:3000). The local demo uses sample cases and needs no credentials.

1. Select the Plum shipment **DLV100407** and open **Customer chat**.
2. Send **Tomorrow morning** and confirm with **Yes**. If tomorrow is Sunday, choose another day in the allowed window.
3. Back in the desk, open **Timeline**. The case shows the confirmed TMS action and is counted in the rescue metric.
4. Choose another waiting shipment, use **Take over**, and send an operator reply. The customer chat displays the reply.

The [discovery note](discovery.md) captures the working scope, operational targets, and client constraints. The [README](../README.md) documents the exact eval API and sandbox contract.

## Evidence

| Check | Result |
| --- | --- |
| Supplied v1.1 pilot cases | 300/300 matched after tuning on the supplied cases. Hidden conversations remain unevaluated. |
| Retry and idempotency | Local HTTP test commits a re-attempt and drops its response. The retry uses the identical operation key and body. A second test replays a stored operation after SQLite is reopened. |
| Live sandbox re-attempt, corrected address, prepaid, and return | Accepted through the published eval hooks and verified through the TMS shipment endpoint on fresh synthetic NDRs. |
| Live sandbox opt-out | The shipment endpoint returned `opted_out=true`. The app suppressed subsequent messages to the opted-out contact. |
| Operator workflow | Takeover and customer-visible operator messages passed the integration test. A browser smoke test confirmed a re-attempt and its timeline. |

The console counts confirmed re-attempts and corrected addresses as rescues. Final delivery and RTO rates require courier outcomes. Prepaid link requests are verified in the sandbox. Customer receipt of a link and payment settlement are outside the sandbox check.

## Deployment and evaluator checks

Deploy one instance of the [Dockerfile](../Dockerfile) behind HTTPS with a persistent volume writable by the container at `/app/data`. A Node.js service can also run `npm start` with the same environment settings.

| Variable | Assessment deployment value |
| --- | --- |
| `DEMO_MODE` | `false` |
| `ENABLE_EVAL_HOOKS` | `true` |
| `OPS_TOKEN` | Generate a long random secret and set it through the host's secret store |
| `TMS_API_KEY` | Sandbox tenant key for the operator queue. The evaluation start hook uses the key supplied in its request. |
| `DB_PATH` | SQLite path inside the persistent volume |
| `HOST` and `PORT` | Bind to `0.0.0.0` and use the host's assigned port |

After deploy, check `GET /api/health`, open the console with the ops token, and run both eval hooks with a fresh sandbox AWB. Confirm the outcome through `GET /v1/shipments/{awb}` in the sandbox. Submit the HTTPS base URL and public repository URL. Keep tenant keys, ops tokens, pilot files, and SQLite state outside Git.
