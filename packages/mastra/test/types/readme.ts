// Compiles the README examples against the real Mastra types (part of npm test).
import { Agent } from "@mastra/core/agent";
import { createSlice } from "@slicevm/sdk";
import { executeCode, type ExecuteCodeOutput } from "@slicevm/mastra";

export async function basic(): Promise<string> {
  const agent = new Agent({
    id: "analyst",
    name: "Analyst",
    instructions: "Use execute_code for calculations and data work.",
    model: "openai/gpt-5-mini",
    tools: { executeCode: executeCode() },
  });
  const result = await agent.generate("What is the 50th Fibonacci number? Compute it.", { maxSteps: 5 });
  return result.text;
}

export async function files(): Promise<void> {
  const slice = createSlice({ local: true });
  const agent = new Agent({
    id: "analyst",
    name: "Analyst",
    instructions: "Use execute_code for calculations and data work.",
    model: "openai/gpt-5-mini",
    tools: { executeCode: executeCode({ client: slice, allowNet: ["api.github.com"], timeoutMs: 5000, id: "run_js" }) },
  });
  const result = await agent.generate("Plot monthly revenue as an SVG chart in /artifacts/revenue.svg", { maxSteps: 5 });
  for (const step of result.steps) {
    for (const r of step.toolResults) {
      const out = r.payload.result as ExecuteCodeOutput;
      for (const file of out.artifacts) console.log(file.name, file.size);
    }
  }
  await slice.close();
}

export async function direct(): Promise<number> {
  const out = await executeCode().execute?.({ code: "1 + 1" }, {});
  return out && "ok" in out ? out.artifacts.length : 0;
}
