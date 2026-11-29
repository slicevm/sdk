// Compiles the README examples against the real AI SDK types (npm run typecheck:examples).
import { generateText, isStepCount } from "ai";
import { executeCode } from "@slicevm/ai-sdk";

export async function basic(): Promise<string> {
  const { text } = await generateText({
    model: "anthropic/claude-sonnet-5.5",
    tools: { executeCode: executeCode() },
    stopWhen: isStepCount(5),
    prompt: "What is the 50th Fibonacci number? Compute it.",
  });
  return text;
}

export async function files(): Promise<void> {
  const { steps } = await generateText({
    model: "anthropic/claude-sonnet-5.5",
    tools: { executeCode: executeCode({ allowNet: ["api.github.com"], timeoutMs: 5000 }) },
    stopWhen: isStepCount(5),
    prompt: "Plot monthly revenue as an SVG chart and save it to /artifacts/revenue.svg",
  });
  for (const r of steps.flatMap((s) => s.toolResults)) {
    if (r.dynamic) continue;
    for (const file of r.output.artifacts) console.log(file.name, file.size);
  }
}
