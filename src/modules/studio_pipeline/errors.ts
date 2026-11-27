export class StudioAccessError extends Error {
  constructor(
    public readonly operation: 'read' | 'write' | 'delete' | 'cancel',
    public readonly resourceType: 'asset' | 'job',
    public readonly userId: string,
    public readonly targetId: string,
    public readonly ownerId: string,
  ) {
    super(`Access denied: user "${userId}" cannot ${operation} ${resourceType} "${targetId}" owned by "${ownerId}".`);
    this.name = 'StudioAccessError';
  }
}

export class StudioAssetError extends Error {
  constructor(
    public readonly code: 'invalid_mime' | 'oversized' | 'path_traversal' | 'not_found' | 'write_failed' | 'read_failed' | 'delete_failed',
    public readonly message: string,
    public readonly metadata?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'StudioAssetError';
  }
}