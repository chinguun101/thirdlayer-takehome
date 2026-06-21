import process from "node:process";
import { serve } from "@hono/node-server";
import { createApp } from "./api/app.js";
import { loadEnv } from "./db/config.js";

loadEnv();
const port = Number(process.env.PORT ?? 8787);

serve({ fetch: createApp().fetch, port }, (info) => {
  console.log(`ThirdLayer data API listening on http://localhost:${info.port}`);
});
