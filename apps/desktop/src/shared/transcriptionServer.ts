// The speech server on this Mac (src/main/localModels/server.ts), as the helper is handed it for a
// recording or a dictation: an OpenAI-compatible `/audio/transcriptions` on 127.0.0.1, with a key
// made at each launch. The helper sends the audio only there.

/** What `record.start` and `dictation.transcribe` take. */
export interface TranscriptionServerParams {
  baseUrl: string;
  model: string;
  apiKey?: string;
}
