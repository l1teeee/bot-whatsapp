import type { ErrorCode } from './error-codes';

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly statusCode: number;

  constructor(code: ErrorCode, message: string, statusCode = 400) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = statusCode;
    Object.setPrototypeOf(this, AppError.prototype);
  }

  static notFound(message: string): AppError {
    return new AppError('NOT_FOUND', message, 404);
  }

  static validation(message: string): AppError {
    return new AppError('VALIDATION_ERROR', message, 400);
  }

  static invalidStateTransition(message: string): AppError {
    return new AppError('INVALID_STATE_TRANSITION', message, 409);
  }

  static unauthorized(message: string): AppError {
    return new AppError('UNAUTHORIZED', message, 401);
  }

  static forbidden(message: string): AppError {
    return new AppError('FORBIDDEN', message, 403);
  }

  static conflict(message: string): AppError {
    return new AppError('CONFLICT', message, 409);
  }

  static integrationNotConfigured(message: string): AppError {
    return new AppError('INTEGRATION_NOT_CONFIGURED', message, 409);
  }

  static internal(message: string): AppError {
    return new AppError('INTERNAL_ERROR', message, 500);
  }
}
