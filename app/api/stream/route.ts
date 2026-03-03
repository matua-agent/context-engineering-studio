import { NextRequest } from "next/server";

export const runtime = "edge";

const API_KEY = process.env.ANTHROPIC_API_KEY!;
const MODEL = "claude-haiku-4-5";

type Strategy =
  | "baseline"
  | "persona"
  | "grounding"
  | "fewshot"
  | "constraints"
  | "fullstack";

interface Message {
  role: "user" | "assistant";
  content: string;
}

function buildRequest(task: string, strategy: Strategy): {
  system?: string;
  messages: Message[];
} {
  const domain = inferDomain(task);

  switch (strategy) {
    case "baseline":
      return {
        messages: [{ role: "user", content: task }],
      };

    case "persona":
      return {
        system: `You are a world-class expert in ${domain}. Your responses are precise, authoritative, and structured. You draw on deep technical knowledge and explain concepts with clarity and depth.`,
        messages: [{ role: "user", content: task }],
      };

    case "grounding":
      return {
        messages: [
          {
            role: "user",
            content: `Context and background information:
- This is a technical explanation request
- The audience is curious learners who want depth
- Current best practices favor clear explanations with concrete examples
- Domain: ${domain}
- Date: ${new Date().toISOString().split("T")[0]}

Task: ${task}`,
          },
        ],
      };

    case "fewshot":
      return {
        messages: [
          {
            role: "user",
            content: `Here are examples of the response format I want:

Example 1:
Q: How does gradient descent work?
A: **Gradient Descent** is an optimization algorithm that minimizes a function by iteratively moving in the direction of steepest descent.
- **Key insight:** The gradient points uphill; we go downhill
- **Update rule:** θ = θ - α∇f(θ) where α is the learning rate
- **Example:** Imagine rolling a ball down a valley — it naturally finds the lowest point

Example 2:
Q: What is backpropagation?
A: **Backpropagation** computes gradients through a neural network using the chain rule.
- **Key insight:** Errors propagate backwards from output to input
- **Mechanism:** Each layer's gradient = upstream gradient × local gradient
- **Example:** Like tracing how a mistake in a factory line originated upstream

Now answer in the same format:
${task}`,
          },
        ],
      };

    case "constraints":
      return {
        system: `Rules:
1) Always use markdown headers (##, ###)
2) Be specific — no vague generalities
3) Include at least one concrete example
4) No filler words (basically, actually, very, just, really)
5) Maximum 200 words
6) End with one key takeaway in bold`,
        messages: [{ role: "user", content: task }],
      };

    case "fullstack":
      return {
        system: `You are a world-class expert in ${domain} with decades of teaching experience. Your explanations are legendary for their clarity and depth.

Rules:
1) Always use markdown headers (##, ###)
2) Be specific — cite mechanisms, not just descriptions
3) Include at least one concrete analogy or example
4) No filler words
5) Maximum 250 words
6) End with one key takeaway in bold

Background context:
- Audience: technically curious learners
- Domain: ${domain}
- Goal: Deep understanding, not surface familiarity`,
        messages: [
          {
            role: "user",
            content: `Here are examples of ideal responses:

Example:
Q: How does gradient descent work?
A: ## Gradient Descent
An optimization algorithm finding function minima by iterating in the steepest downhill direction.
### Mechanism
Update rule: θ = θ - α∇f(θ) where α controls step size.
### Example
Like a blindfolded hiker feeling the slope with each step and always walking downhill.
**Key takeaway:** Small, consistent steps toward lower loss — that's all training is.

Now answer with the same structure and quality:
${task}`,
          },
        ],
      };

    default:
      return { messages: [{ role: "user", content: task }] };
  }
}

function inferDomain(task: string): string {
  const lower = task.toLowerCase();
  if (lower.includes("transformer") || lower.includes("attention") || lower.includes("neural") || lower.includes("model") || lower.includes("llm") || lower.includes("gpt"))
    return "machine learning and AI systems";
  if (lower.includes("code") || lower.includes("algorithm") || lower.includes("program") || lower.includes("function"))
    return "software engineering and algorithms";
  if (lower.includes("quantum") || lower.includes("physics") || lower.includes("electron"))
    return "physics and quantum mechanics";
  if (lower.includes("invest") || lower.includes("stock") || lower.includes("market") || lower.includes("finance"))
    return "finance and investing";
  if (lower.includes("biolog") || lower.includes("cell") || lower.includes("protein") || lower.includes("dna"))
    return "biology and life sciences";
  return "the relevant domain";
}

export async function POST(req: NextRequest) {
  const { task, strategy } = (await req.json()) as {
    task: string;
    strategy: Strategy;
  };

  if (!task || !strategy) {
    return new Response("Missing task or strategy", { status: 400 });
  }

  const { system, messages } = buildRequest(task, strategy);

  const anthropicBody: Record<string, unknown> = {
    model: MODEL,
    max_tokens: 1024,
    stream: true,
    messages,
  };
  if (system) anthropicBody.system = system;

  const upstream = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(anthropicBody),
  });

  if (!upstream.ok) {
    const err = await upstream.text();
    return new Response(
      `data: ${JSON.stringify({ type: "error", message: err })}\n\n`,
      {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
        },
      }
    );
  }

  const encoder = new TextEncoder();
  let ttft: number | null = null;
  const startTime = Date.now();
  let totalTokens = 0;

  const stream = new ReadableStream({
    async start(controller) {
      const reader = upstream.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const data = line.slice(6).trim();
            if (data === "[DONE]") continue;

            let parsed: Record<string, unknown>;
            try {
              parsed = JSON.parse(data);
            } catch {
              continue;
            }

            const type = parsed.type as string;

            if (type === "content_block_delta") {
              const delta = parsed.delta as Record<string, unknown>;
              if (delta?.type === "text_delta") {
                const text = delta.text as string;
                if (ttft === null) {
                  ttft = Date.now() - startTime;
                }
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({ type: "text", text })}\n\n`
                  )
                );
              }
            } else if (type === "message_delta") {
              const usage = parsed.usage as Record<string, unknown> | undefined;
              if (usage?.output_tokens) {
                totalTokens = usage.output_tokens as number;
              }
            } else if (type === "message_stop") {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    type: "done",
                    tokens: totalTokens,
                    ttft: ttft ?? 0,
                  })}\n\n`
                )
              );
            }
          }
        }
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}
