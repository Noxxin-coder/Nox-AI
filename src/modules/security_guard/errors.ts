export class SecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecurityError';
  }
}

export class PermissionRequiredError extends SecurityError {
  constructor(
    public readonly toolName: string,
    public readonly requiredPermission: string,
    message?: string
  ) {
    super(
      message ??
        `Tool "${toolName}" requires the "${requiredPermission}" permission, which was not approved for this execution.`
    );
    this.name = 'PermissionRequiredError';
  }
}

export class UntrustedContentError extends SecurityError {
  constructor(message: string) {
    super(message);
    this.name = 'UntrustedContentError';
  }
}