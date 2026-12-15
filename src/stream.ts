// Chunked reads and responses for the renderers. Every generated page streams
// its body instead of building one string, so a file's size never becomes the
// daemon's memory use.

/** Where a streamed pane's chunks go inside the directory page's markup. */
export const PANE_STREAM_MARKER = "<!--openx:pane-stream-->";

/** Readable chunks of a file's decoded text, never more than one read ahead. */
export async function* textChunks(file: string): AsyncGenerator<string> {
  const reader = Bun.file(file).stream().getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      if (text !== "") yield text;
    }
    const tail = decoder.decode();
    if (tail !== "") yield tail;
  } finally {
    reader.releaseLock();
  }
}

/** Lines from text chunks: CRLF becomes LF, the last line needs no newline. */
export async function* textLines(chunks: AsyncIterable<string>): AsyncGenerator<string> {
  let buffer = "";
  let pendingCR = false;
  for await (const chunk of chunks) {
    let text = (pendingCR ? "\r" : "") + chunk;
    pendingCR = false;
    if (text.endsWith("\r")) {
      pendingCR = true;
      text = text.slice(0, -1);
    }
    text = text.replace(/\r\n?/g, "\n");
    buffer += text;
    let cut = buffer.indexOf("\n");
    while (cut !== -1) {
      yield buffer.slice(0, cut);
      buffer = buffer.slice(cut + 1);
      cut = buffer.indexOf("\n");
    }
  }
  if (pendingCR) buffer += "\n";
  if (buffer !== "") {
    let cut = buffer.indexOf("\n");
    while (cut !== -1) {
      yield buffer.slice(0, cut);
      buffer = buffer.slice(cut + 1);
      cut = buffer.indexOf("\n");
    }
    if (buffer !== "") yield buffer;
  }
}

/** A chunked HTML response. The stream pulls on demand, so a slow client
 *  backpressures the file reader instead of buffering the rest of the page. */
export function streamResponse(chunks: AsyncIterable<string>, headers: Headers): Response {
  const encoder = new TextEncoder();
  const iterator = chunks[Symbol.asyncIterator]();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await iterator.next();
        if (next.done) controller.close();
        else controller.enqueue(encoder.encode(next.value));
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() {
      await iterator.return?.();
    },
  });
  return new Response(body, { status: 200, headers });
}

/** Collect a chunk stream into one string: for tests and the small builders. */
export async function collect(chunks: AsyncIterable<string>): Promise<string> {
  let out = "";
  for await (const chunk of chunks) out += chunk;
  return out;
}
