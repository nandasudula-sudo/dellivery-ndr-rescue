# Dellivery NDR rescue discovery

Ritu owns last-mile outcomes and needs to see how many shipments the desk can save at an acceptable per-rescue cost. Fatima and the 40-person Gurugram NDR desk need a queue, a complete conversation record, and the ability to step in. Customers need a quick way to fix the delivery without calling the desk. Couriers need one reliable, up-to-date instruction in the TMS. Karan’s TMS team owns the integration and its limits.

About 18% of COD shipments fail on their first attempt. The desk calls from a spreadsheet and reaches around 35% of customers, often after a return has already been marked. A return costs the brand ₹150–₹200 in two-way freight. Common cases are an unreachable customer, an incorrect address, a refused or unrecognized order, a requested future delivery, and unavailable cash. Sources are the client brief and kickoff transcript in the [pilot pack](https://github.com/neeraj0786/aiopen-r2-datasets/releases/tag/dellivery-v1).

## Pilot workflow

Poll the paginated NDR feed and open a case per report. Start customer outreach within 30 minutes of the attempt where the feed and channel allow. Open in the known language and adapt to English, Hinglish, Hindi, or Tamil. Offer dates from today through the next three days in India time, excluding Sundays, with morning, afternoon, and evening slots. For a corrected address collect the house number, landmark and a serviceable pincode. Confirm the customer's choice before scheduling, updating an address, requesting a TMS-issued payment link, or marking a return.

Send one reminder after no reply and then hand the case to ops. Close politely when customers become abusive. Treat STOP as a contact-level suppression immediately and send at most one acknowledgement. The console shows the case history and lets the desk take over and reply.

The build covers the web chat pilot, the TMS adapter, the ops desk, and evaluation. Live WhatsApp enrollment, voice calls, refund decisions, discounts, accepting payment details in chat, and courier dispatch are outside the pilot scope.

## Measurement

- **RTO rate.** Returned shipments divided by eligible NDR shipments on pilot brands. The four-week target is below 24%, from a 31% baseline.
- **Re-attempt success.** Delivered shipments divided by completed re-attempts, using final courier outcomes. Target above 70%.
- **Time to resolve.** Median time from case intake to a terminal chat disposition. Target under two hours. Track outreach latency from the attempted delivery timestamp separately.
- **Rescue rate.** TMS-confirmed re-attempts or address corrections divided by contacted cases. Track prepaid link requests separately until a courier result is available.
- **Cost per rescue.** Total outreach and allocated operating cost divided by rescued shipments. Ritu wants a finance explanation if this exceeds ₹10. The console uses a configurable outreach cost estimate.

## Risks

The feed can drop events or lag. Poll regularly, page through results, deduplicate reports, and track last successful sync. The TMS limits requests to 30 per minute per key and may commit a write before its response is lost. Pace the shared key, persist each confirmed write intent, and retry it with the same idempotency header. Keep failures visible to ops.

Addresses and messages can contain personal data. Keep them in the restricted conversation store and out of logs and third-party prompts. Web chat links grant access to a single conversation and require protected distribution. Agree on retention and access review before using real customer data. Pilot fixture accuracy is sensitive to language coverage. Track unsupported messages and operator takeovers before expanding the pilot.

The hosted sandbox did not resolve during development. The local mock exercises the failure and retry workflow. Validate serviceability, idempotency, payment link behavior, and final shipment results against the live sandbox before running an operations pilot.
