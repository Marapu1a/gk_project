import assert from 'node:assert/strict';
import { getCycleSupervisionRequirements, getPracticeSupervisionAllowance } from '../domain/supervision/cycleSupervision';
import test from 'node:test';
import {
  calcAutoRenewalSupervisionHours,
  calcAutoSupervisionHours,
  roundDownSupervisionHours,
} from './supervisionRequirements';
import { createSupervisionSchema } from '../schemas/supervision';

test('calculates standard supervision cumulatively in tenths', () => {
  assert.equal(
    calcAutoSupervisionHours({ groupName: 'Инструктор', practiceHours: 40 }),
    1.3,
  );
  assert.equal(
    calcAutoSupervisionHours({ groupName: 'Инструктор', practiceHours: 60 }),
    2,
  );
});

test('calculates renewal supervision in tenths', () => {
  assert.equal(
    calcAutoRenewalSupervisionHours({ groupName: 'Инструктор', practiceHours: 52 }),
    1.3,
  );
});

test('always rounds supervision down to the nearest tenth', () => {
  assert.equal(roundDownSupervisionHours(1.39), 1.3);
  assert.equal(roundDownSupervisionHours(1.3), 1.3);
  assert.equal(roundDownSupervisionHours(0.09), 0);
});

test('accepts only tenths in a new supervision distribution', () => {
  const request = {
    supervisorEmail: 'supervisor@example.com',
    entries: [{ type: 'IMPLEMENTING', value: 40 }],
    draftDistribution: {
      directIndividual: 1.3,
      directGroup: 0,
      nonObservingIndividual: 0,
      nonObservingGroup: 0,
    },
  };

  assert.equal(createSupervisionSchema.safeParse(request).success, true);
  assert.equal(
    createSupervisionSchema.safeParse({
      ...request,
      draftDistribution: { ...request.draftDistribution, directIndividual: 1.35 },
    }).success,
    false,
  );
});
test('keeps transferred hours outside the editable allowance and applies the cycle limit once', () => {
  const requirements = getCycleSupervisionRequirements('SUPERVISOR', 'CERTIFICATION');
  const calculate = (practice: number, separateCredit: boolean) =>
    getPracticeSupervisionAllowance({ practice, bonusPractice: 500, separateCredit, requirements });

  assert.deepEqual(calculate(440, true), { total: 47, credited: 25, editable: 22 });
  assert.deepEqual(calculate(1200, true), { total: 75, credited: 25, editable: 50 });
  assert.deepEqual(calculate(440, false), { total: 47, credited: 0, editable: 47 });
});
