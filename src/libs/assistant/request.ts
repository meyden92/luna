import type Anthropic from '@anthropic-ai/sdk';

/** A request with one User message whose reply is structured output in `format`. */
export function structuredRequest(
  model: string,
  format: Anthropic.JSONOutputFormat,
  content: string | Anthropic.ContentBlockParam[],
): Anthropic.MessageCreateParamsNonStreaming {
  return {
    model,
    max_tokens: 16000,
    output_config: { effort: 'low', format },
    messages: [{ role: 'user', content }],
  };
}

export function jpegBlock(jpeg: Buffer): Anthropic.ImageBlockParam {
  return { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpeg.toString('base64') } };
}

/** The reply's text. Throws, naming the call, unless the reply ended normally. */
export function replyText(message: Anthropic.Message, call: string): string {
  if (message.stop_reason !== 'end_turn') throw new Error(`${call} stopped with ${message.stop_reason}`);
  const text = message.content.find((block) => block.type === 'text');
  if (!text) throw new Error(`${call} reply has no text`);
  return text.text;
}
