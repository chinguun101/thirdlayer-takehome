# @thirdlayer/client — data client SDK

Typed wrapper over the data REST API (Spec §6.5). **Implemented.**

```ts
import { Client } from "@thirdlayer/client";

const client = new Client({ apiKey: process.env.TL_API_KEY!, baseUrl: "http://localhost:8787" });

const res = await client.query({
  table: "issues",
  filter: { and: [{ property: "state", select: { equals: "open" } }] },
  sorts: [{ property: "createdAt", direction: "descending" }],
  page_size: 25,
});
// res.results, res.has_more, res.next_cursor

await client.getRow({ table: "issues", key: "ISSUE-1" });
await client.createRow({ table: "issues", values });          // auto idempotency key
await client.updateRow({ table: "issues", key: "ISSUE-1", values: { state: "closed" } });
await client.deleteRow({ table: "issues", key: "ISSUE-1" });
```

`query/getRow/createRow/updateRow/deleteRow`, generic over the row type. The transport retries network errors / 5xx **reusing the idempotency key**, so retries never double-write. Errors throw `TLClientError` (with `status`). Extends `../../tsconfig.base.json`.
