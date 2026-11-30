// Compiles the README examples against the real LangChain types (part of npm test).
import { ToolMessage } from "@langchain/core/messages";
import { ChatOpenAI } from "@langchain/openai";
import { createAgent } from "langchain";
import { createSlice } from "@slicevm/sdk";
import { SliceSandbox, type SliceSandboxOutput } from "@slicevm/langchain";

export async function basic(): Promise<unknown> {
  const agent = createAgent({
    model: "anthropic:claude-sonnet-5-5",
    tools: [new SliceSandbox()],
  });
  const { messages } = await agent.invoke({
    messages: [{ role: "user", content: "What is the 50th Fibonacci number? Compute it." }],
  });
  return messages.at(-1)?.content;
}

export async function files(): Promise<void> {
  const sandbox = new SliceSandbox({ allowNet: ["api.github.com"], timeoutMs: 5000, memoryKb: 16_384 });
  const agent = createAgent({ model: "anthropic:claude-sonnet-5-5", tools: [sandbox] });
  const { messages } = await agent.invoke({
    messages: [{ role: "user", content: "Plot monthly revenue as an SVG chart in /artifacts/revenue.svg" }],
  });
  for (const m of messages) {
    if (ToolMessage.isInstance(m) && m.name === "execute_code") {
      const out: SliceSandboxOutput = m.artifact;
      for (const file of out.artifacts) console.log(file.name, file.size);
    }
  }
  await sandbox.close();
}

export async function images(): Promise<void> {
  const model = new ChatOpenAI({ model: "gpt-5-mini", useResponsesApi: true });
  const slice = createSlice({ local: true });
  const agent = createAgent({ model, tools: [new SliceSandbox({ client: slice, imagesToModel: true, name: "run_js" })] });
  await agent.invoke({ messages: [{ role: "user", content: "Draw a bar chart as a PNG and check it." }] });
  await slice.close();
}
