// Live check with a real model, for maintainers (not published).
//
//   AI_GATEWAY_API_KEY=... node packages/ai-sdk/examples/live-check.mjs
//   AI_MODEL=openai/gpt-5-mini  picks another AI Gateway model
//   SLICE_API_KEY=...           runs the code on Slice Cloud instead of locally
//
// Passes when the model called executeCode, the run succeeded, and the answer has the number.
import { generateText, isStepCount } from "ai";
import { executeCode } from "@slicevm/ai-sdk";

const model = process.env.AI_MODEL ?? "anthropic/claude-sonnet-5.5";
const { text, steps } = await generateText({
  model,
  tools: { executeCode: executeCode() },
  stopWhen: isStepCount(5),
  prompt: "What is the 50th Fibonacci number (F(1) = F(2) = 1)? Compute it with code.",
});

const runs = steps.flatMap((s) => s.toolResults).filter((r) => !r.dynamic && r.toolName === "executeCode");
for (const r of runs) console.log("code run:", JSON.stringify({ ok: r.output.ok, result: r.output.result, error: r.output.error }));
console.log(`\n${model}: ${text}\n`);

const ok = runs.some((r) => r.output.ok) && text.replace(/[,\s]/g, "").includes("12586269025");
console.log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
