import { AppError, type AppErrorDetails } from "../../../core/errors";

export class TtsAuthError extends AppError {
  constructor(message = "The TTS service rejected the credentials.", details?: AppErrorDetails) {
    super(message, "TTS_AUTH", false, { stage: "tts", ...details });
  }
}
