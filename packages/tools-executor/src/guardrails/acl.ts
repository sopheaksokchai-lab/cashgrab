export interface AgentSecurityProfile {
  id: string;
  name: string;
  allowedTools: string[];
}

export class AccessControlList {
  private allowedRegistry: Map<string, Set<string>> = new Map();

  /**
   * Synchronizes security profiles from backend storage
   */
  public registerAgentPolicy(agentId: string, allowedTools: string[]): void {
    this.allowedRegistry.set(agentId, new Set(allowedTools));
  }

  /**
   * Explicitly evaluates runtime rights before executing a subsystem operation
   */
  public authorize(agentId: string, targetToolIdentifier: string): boolean {
    const agentPermissions = this.allowedRegistry.get(agentId);
    if (!agentPermissions) {
      return false;
    }
    return agentPermissions.has(targetToolIdentifier);
  }
}
