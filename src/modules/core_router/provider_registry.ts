import type { Capability, ProviderRegistration, ProviderRegistry } from './provider_types.js';

export class InMemoryProviderRegistry implements ProviderRegistry {
  private readonly registrations: Map<string, ProviderRegistration>;

  constructor() {
    this.registrations = new Map();
  }

  register(registration: ProviderRegistration): void {
    this.registrations.set(registration.id, registration);
  }

  list(): ProviderRegistration[] {
    return Array.from(this.registrations.values());
  }

  findFor(capability: Capability): ProviderRegistration | undefined {
    for (const registration of this.registrations.values()) {
      if (registration.capabilities.includes(capability)) {
        return registration;
      }
    }
    return undefined;
  }
}