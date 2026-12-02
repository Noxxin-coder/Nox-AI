export class RouterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RouterError';
  }
}

export class ProviderNotConfiguredError extends RouterError {
  constructor(providerId: string, guidance: string) {
    super(
      `Provider "${providerId}" is not configured. ${guidance}`
    );
    this.name = 'ProviderNotConfiguredError';
  }
}

export class NoProviderAvailableError extends RouterError {
  constructor(
    public readonly capability: string,
    public readonly attempts: string[]
  ) {
    super(`No configured provider supports capability "${capability}" (tried: ${attempts.join(', ') || 'none'}).`);
    this.name = 'NoProviderAvailableError';
  }
}

export class RoutingBudgetExceededError extends RouterError {
  constructor(capability: string, attempts: string[]) {
    super(`Routing budget exhausted for capability "${capability}" after ${attempts.length} attempts.`);
    this.name = 'RoutingBudgetExceededError';
  }
}

export class PrivacyPolicyViolationError extends RouterError {
  readonly code = 'PRIVACY_POLICY_BLOCKED';
  constructor(message: string) {
    super(message);
    this.name = 'PrivacyPolicyViolationError';
  }
}