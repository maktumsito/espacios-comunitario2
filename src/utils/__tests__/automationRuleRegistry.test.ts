import { describe, expect, it } from 'vitest';
import {
  AUTOMATION_RULE_DOMAINS,
  AUTOMATION_RULES_CATALOG,
  getRuleById,
  getRulesForTrigger,
  validateRuleRegistry,
  type AutomationRuleDefinition,
} from '../automationRuleRegistry';

describe('automationRuleRegistry', () => {
  it('validates the default AUTOMATION_RULES_CATALOG with all 13 attributes, 9 domains, and BR-01..BR-15 anchors', () => {
    const validation = validateRuleRegistry(AUTOMATION_RULES_CATALOG);
    expect(validation).toEqual({ valid: true, errors: [] });

    const coveredDomains = new Set(AUTOMATION_RULES_CATALOG.map((rule) => rule.dominio));
    for (const domain of AUTOMATION_RULE_DOMAINS) {
      expect(coveredDomains.has(domain)).toBe(true);
    }

    const allDeps = new Set(AUTOMATION_RULES_CATALOG.flatMap((rule) => [...rule.dependencias]));
    for (let i = 1; i <= 15; i += 1) {
      const code = `BR-${String(i).padStart(2, '0')}`;
      expect(allDeps.has(code)).toBe(true);
    }
  });

  it('finds rules by id and returns trigger matches sorted by (prioridad, id)', () => {
    expect(getRuleById('AUTO-RES-01')?.dominio).toBe('reservas');
    expect(getRuleById('NO-EXISTE')).toBeUndefined();

    const customCatalog: AutomationRuleDefinition[] = [
      {
        ...AUTOMATION_RULES_CATALOG[0],
        id: 'AUTO-Z',
        desencadenante: 'reservation.created',
        prioridad: 20,
      },
      {
        ...AUTOMATION_RULES_CATALOG[0],
        id: 'AUTO-B',
        desencadenante: ['reservation.created'],
        prioridad: 10,
      },
      {
        ...AUTOMATION_RULES_CATALOG[0],
        id: 'AUTO-A',
        desencadenante: '*',
        prioridad: 10,
      },
    ];

    const matched = getRulesForTrigger('reservation.created', customCatalog);
    expect(matched.map((r) => r.id)).toEqual(['AUTO-A', 'AUTO-B', 'AUTO-Z']);
  });

  it('detects duplicate IDs, missing required attributes, unknown internal dependencies, and circular dependencies', () => {
    const base = AUTOMATION_RULES_CATALOG[0];

    const duplicateResult = validateRuleRegistry([base, { ...base }]);
    expect(duplicateResult.valid).toBe(false);
    expect(duplicateResult.errors.some((e) => e.includes('duplicado'))).toBe(true);

    const invalidFieldsResult = validateRuleRegistry([
      {
        ...base,
        id: 'AUTO-BAD-1',
        nombre: '',
        recuperacion: '',
        estado: 'invalido' as unknown as AutomationRuleDefinition['estado'],
        trazabilidad: {
          actorType: 'system',
          logLevel: 'audit',
          redactPii: false as unknown as true,
        },
      },
    ]);
    expect(invalidFieldsResult.valid).toBe(false);
    expect(invalidFieldsResult.errors.length).toBeGreaterThanOrEqual(4);

    const missingInternalDep = validateRuleRegistry([
      {
        ...base,
        id: 'AUTO-MISSING-DEP',
        dependencias: ['AUTO-DOES-NOT-EXIST'],
      },
    ]);
    expect(missingInternalDep.valid).toBe(false);
    expect(missingInternalDep.errors.some((e) => e.includes('inexistente'))).toBe(true);

    const cyclicResult = validateRuleRegistry([
      { ...base, id: 'AUTO-CYC-1', dependencias: ['AUTO-CYC-2'] },
      { ...base, id: 'AUTO-CYC-2', dependencias: ['AUTO-CYC-1'] },
    ]);
    expect(cyclicResult.valid).toBe(false);
    expect(cyclicResult.errors.some((e) => e.includes('Dependencia circular'))).toBe(true);

    const invalidLevelDomain = validateRuleRegistry([
      {
        ...base,
        id: 'AUTO-BAD-META',
        nivel: 99 as unknown as AutomationRuleDefinition['nivel'],
        dominio: 'inventado' as unknown as AutomationRuleDefinition['dominio'],
      },
    ]);
    expect(invalidLevelDomain.valid).toBe(false);
    expect(invalidLevelDomain.errors.some((e) => e.includes('nivel'))).toBe(true);
    expect(invalidLevelDomain.errors.some((e) => e.includes('dominio'))).toBe(true);
  });
});
