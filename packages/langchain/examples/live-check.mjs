// Live check with a real model, for maintainers (not published).
//
//   AI_GATEWAY_API_KEY=... node packages/langchain/examples/live-check.mjs
//   AI_MODEL=openai/gpt-5-mini  the AI Gateway model (OpenAI-compatible endpoint); this is the default
//   SLICE_API_KEY=...           runs the code on Slice Cloud instead of locally
//
// Passes when the model called execute_code, the run succeeded, and the answer has the number.
import { ToolMessage } from "@langchain/core/messages";
import { ChatOpenAI } from "@langchain/openai";
import { createAgent } from "langchain";
import { SliceSandbox } from "@slicevm/langchain";

const modelName = process.env.AI_MODEL ?? "openai/gpt-5-mini";
const model = new ChatOpenAI({
  model: modelName,
  apiKey: process.env.AI_GATEWAY_API_KEY,
  configuration: { baseURL: "https://ai-gateway.vercel.sh/v1" },
});
const sandbox = new SliceSandbox();
const agent = createAgent({ model, tools: [sandbox] });
const { messages } = await agent.invoke({
  messages: [{ role: "user", content: "What is the 50th Fibonacci number (F(1) = F(2) = 1)? Compute it with code." }],
});
await sandbox.close();

const runs = messages.filter((m) => ToolMessage.isInstance(m) && m.name === "execute_code");
for (const m of runs) console.log("code run:", JSON.stringify({ ok: m.artifact.ok, result: m.artifact.result, error: m.artifact.error }));
const text = String(messages.at(-1).content);
console.log(`\n${modelName}: ${text}\n`);

const ok = runs.some((m) => m.artifact.ok) && text.replace(/[,\s]/g, "").includes("12586269025");
console.log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
