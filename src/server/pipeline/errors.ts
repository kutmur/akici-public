import { AppError, type AppErrorDetails } from "../../core/errors";

export class QueueFullError extends AppError {
  constructor(message = "Too many jobs are waiting. Try again in a moment.", details?: AppErrorDetails) {
    super(message, "QUEUE_FULL", true, details);
  }
}

export class PublishError extends AppError {
  constructor(message: string, details?: AppErrorDetails) {
    super(message, "PUBLISH_FAILED", false, details);
  }
}

export class QueueClosedError extends AppError {
  constructor(message = "The server is shutting down. Try again in a moment.", details?: AppErrorDetails) {
    super(message, "QUEUE_CLOSED", true, details);
  }
}
