import { describe, expect, it } from 'vitest';
import { careTabOf, healthTabOf, mainDestinationOf } from '../navTracking';

describe('navigation tracking: path -> enum', () => {
  it('maps the main destinations like mobile (Today, Care, Health); the rest is other', () => {
    expect(mainDestinationOf('/circles/c1')).toBe('today');
    for (const s of ['calendar', 'meds', 'tasks', 'notes']) expect(mainDestinationOf(`/circles/c1/${s}`)).toBe('care');
    for (const s of ['emergency', 'documents', 'providers/p1']) expect(mainDestinationOf(`/circles/c1/${s}`)).toBe('health');
    for (const s of ['activity', 'vitals', 'members', 'settings']) expect(mainDestinationOf(`/circles/c1/${s}`)).toBe('other');
    expect(mainDestinationOf('/circles')).toBe('today'); // outside a circle: no section, never a stray value
  });

  it('maps sub-tabs; a page outside the strip is other (a doctor page is Medical Info)', () => {
    expect(careTabOf('/circles/c1/meds')).toBe('meds');
    expect(careTabOf('/circles/c1/emergency')).toBe('other');
    expect(healthTabOf('/circles/c1/documents')).toBe('documents');
    expect(healthTabOf('/circles/c1/providers/p9')).toBe('emergency');
  });
});
