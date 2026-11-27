export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolError';
  }
}

export class ToolNotFoundError extends ToolError {
  constructor(toolName: string) {
    super(`Tool "${toolName}" is not registered.`);
    this.name = 'ToolNotFoundError';
  }
}

export class ToolValidationFailure extends ToolError {
  constructor(
    public readonly toolName: string,
    reason: string
  ) {
    super(`Tool "${toolName}" validation failed: ${reason}`);
    this.name = 'ToolValidationFailure';
  }
}

export class PermissionRequiredError extends ToolError {
  constructor(
    public readonly toolName: string,
    public readonly requiredPermission: string
  ) {
    super(
      `Tool "${toolName}" requires the "${requiredPermission}" permission, which was not approved for this execution.`
    );
    this.name = 'PermissionRequiredError';
  }
}

export class ToolExecutionError extends ToolError {
  constructor(
    public readonly toolName: string,
    public readonly cause?: Error
  ) {
    super(`Tool "${toolName}" execution failed: ${cause?.message ?? 'unknown error'}`);
    this.name = 'ToolExecutionError';
  }
}

export class ToolVerificationFailure extends ToolError {
  constructor(toolName: string, reason: string) {
    super(`Tool "${toolName}" verification failed: ${reason}`);
    this.name = 'ToolVerificationFailure';
  }
}
