import { AppError, type AppErrorDetails } from "../../core/errors";

export class StorageError extends AppError {
  readonly status?: number;
  constructor(message = "Object storage failed.", status?: number, details?: AppErrorDetails) {
    super(status === undefined ? message : `${message} (status ${status})`, "STORAGE_ERROR", status !== 404, details);
    this.status = status;
  }
}

export class InvalidKeyError extends AppError {
  constructor(message = "Invalid storage key.") {
    super(message, "STORAGE_KEY_INVALID", false);
  }
}
