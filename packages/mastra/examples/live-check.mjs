// Live check with a real model, for maintainers (not published).
//
//   AI_GATEWAY_API_KEY=... node packages/mastra/examples/live-check.mjs
//   AI_MODEL=vercel/openai/gpt-5-mini  the Mastra model id (this default goes through AI Gateway)
//   SLICE_API_KEY=...                  runs the code on Slice Cloud instead of locally
//
// Passes when the model called execute_code, the run succeeded, and the answer has the number.
import { Agent } from "@mastra/core/agent";
import { executeCode } from "@slicevm/mastra";

const model = process.env.AI_MODEL ?? "vercel/openai/gpt-5-mini";
const agent = new Agent({
  id: "live-check",
  name: "Live check",
  instructions: "Use the execute_code tool for calculations.",
  model,
  tools: { executeCode: executeCode() },
});

const r = await agent.generate("What is the 50th Fibonacci number (F(1) = F(2) = 1)? Compute it with code.", {
  maxSteps: 5,
});

const runs = r.steps.flatMap((s) => s.toolResults).map((t) => t.payload?.result ?? t.result);
for (const out of runs) console.log("code run:", JSON.stringify({ ok: out?.ok, result: out?.result, error: out?.error }));
console.log(`\n${model}: ${r.text}\n`);

const ok = runs.some((out) => out?.ok) && r.text.replace(/[,\s]/g, "").includes("12586269025");
console.log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
