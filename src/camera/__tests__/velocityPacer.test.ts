import { describe, expect, it } from 'vitest';
import { evaluateVelocityPacer } from '../velocityPacer';

const FSM = {
  rest_max_deg: 10,
  target_deg: 110,
  hold_ms: 1500,
  target_concentric_s: 2.0,
  target_eccentric_s: 2.5,
};

describe('Velocity Pacer Ghost', () => {
  it('progresses monotonically through concentric phase', () => {
    const start = evaluateVelocityPacer(0.0, FSM, 110, 10, 'idle');
    const mid = evaluateVelocityPacer(1.0, FSM, 110, 60, 'ascending');
    const end = evaluateVelocityPacer(1.99, FSM, 110, 109, 'ascending');
    expect(start.phase).toBe('concentric');
    expect(mid.phase).toBe('concentric');
    expect(end.phase).toBe('concentric');
    expect(mid.targetAngleDeg).toBeGreaterThan(start.targetAngleDeg);
    expect(end.targetAngleDeg).toBeGreaterThan(mid.targetAngleDeg);
  });

  it('holds at target peak angle during hold phase', () => {
    const hold = evaluateVelocityPacer(2.5, FSM, 110, 108, 'holding');
    expect(hold.phase).toBe('hold');
    expect(hold.targetAngleDeg).toBeCloseTo(110, 3);
    expect(hold.sync).toBe('hold_steady');
  });

  it('flags eccentric rush when user drops much faster than pacer', () => {
    const ecc = evaluateVelocityPacer(4.2, FSM, 110, 30, 'descending');
    expect(ecc.phase).toBe('eccentric');
    expect(ecc.sync).toBe('eccentric_rush');
  });

  it('returns to rest phase cleanly at cycle end', () => {
    const rest = evaluateVelocityPacer(6.5, FSM, 110, 10, 'idle');
    expect(rest.phase).toBe('rest');
    expect(rest.targetAngleDeg).toBeCloseTo(10, 3);
  });
});
