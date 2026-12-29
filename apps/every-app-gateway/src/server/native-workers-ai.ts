/** Serve the Gateway default's OpenAI chat and embedding shapes using the account binding. */
export async function nativeWorkersAiResponse(
  binding: Ai,
  request: Request,
  path: string,
): Promise<Response> {
  const { model, ...input } = await request.json<Record<string, unknown>>();
  if (typeof model !== "string" || !model.startsWith("@cf/")) {
    return Response.json(
      { error: "Workers AI requires a Cloudflare model ID" },
      { status: 400 },
    );
  }

  if (path === "/v1/embeddings") {
    const result = (await binding.run(model, {
      text: input.input as string | string[],
    })) as {
      data: number[][];
    };
    return Response.json({
      object: "list",
      model,
      data: result.data.map((embedding, index) => ({
        object: "embedding",
        index,
        embedding,
      })),
    });
  }

  const result = await binding.run(model, input, {
    returnRawResponse: true,
    signal: request.signal,
  });
  if (!(result instanceof Response))
    throw new Error("Workers AI returned no raw response");
  if (!result.ok) return result;

  const id = crypto.randomUUID();
  const created = Math.floor(Date.now() / 1000);
  if (input.stream === true && result.body) {
    let buffer = "";
    const output = result.body
      .pipeThrough(new TextDecoderStream())
      .pipeThrough(
        new TransformStream<string, string>({
          transform(value, controller) {
            buffer += value.replaceAll("\r\n", "\n");
            let boundary: number;
            while ((boundary = buffer.indexOf("\n\n")) >= 0) {
              const event = buffer.slice(0, boundary);
              buffer = buffer.slice(boundary + 2);
              if (!event.startsWith("data:")) continue;
              const payload = event.slice(5).trim();
              if (payload === "[DONE]") {
                controller.enqueue("data: [DONE]\n\n");
                continue;
              }
              const frame = JSON.parse(payload);
              const chunk = frame.choices
                ? frame
                : {
                    id,
                    created,
                    model,
                    object: "chat.completion.chunk",
                    choices: [
                      {
                        index: 0,
                        delta: { content: String(frame.response ?? "") },
                        finish_reason: null,
                      },
                    ],
                    ...(frame.usage ? { usage: frame.usage } : {}),
                  };
              controller.enqueue(`data: ${JSON.stringify(chunk)}\n\n`);
            }
          },
        }),
      )
      .pipeThrough(new TextEncoderStream());
    return new Response(output, {
      headers: { "content-type": "text/event-stream" },
    });
  }

  const body = (await result.json()) as Record<string, unknown>;
  if (body.choices) return Response.json(body);
  return Response.json({
    id,
    created,
    model,
    object: "chat.completion",
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: body.response ?? null,
          ...(body.tool_calls ? { tool_calls: body.tool_calls } : {}),
        },
        finish_reason: body.tool_calls ? "tool_calls" : "stop",
      },
    ],
    ...(body.usage ? { usage: body.usage } : {}),
  });
}
