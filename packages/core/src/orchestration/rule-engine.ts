export interface OrchestrationPayload {
  status: string;
  confidence?: number;
  [key: string]: any;
}

export interface RuleCondition {
  field: string;
  operator: 'ALWAYS' | 'EQUALS' | 'GREATER_THAN' | 'CONTAINS';
  value: any;
}

export class RuleEngine {
  /**
   * Evaluates if the current agent output meets conditional criteria
   */
  public static evaluate(payload: OrchestrationPayload, conditionJson: any): boolean {
    try {
      const conditions: RuleCondition[] = Array.isArray(conditionJson)
        ? conditionJson
        : [conditionJson];

      return conditions.every(cond => {
        const actualValue = payload[cond.field];

        switch (cond.operator) {
          case 'ALWAYS':
            return true;
          case 'EQUALS':
            return actualValue === cond.value;
          case 'GREATER_THAN':
            return typeof actualValue === 'number' && actualValue > cond.value;
          case 'CONTAINS':
            return Array.isArray(actualValue) && actualValue.includes(cond.value);
          default:
            return false;
        }
      });
    } catch (error) {
      return false;
    }
  }
}
