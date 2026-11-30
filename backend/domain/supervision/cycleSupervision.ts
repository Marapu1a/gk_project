import { CycleType, TargetLevel } from '@prisma/client';
import { targetLevelToGroupName } from '../levels';
import {
  renewalSupervisionRequirementsByGroup,
  roundDownSupervisionHours,
  supervisionRequirementsByGroup,
  type SupervisionRequirement,
} from '../../utils/supervisionRequirements';
import type { PracticeDistribution } from './practiceBalance';
import { roundDistributionHours } from './distributionRules';

export function getCycleSupervisionRequirements(targetLevel: TargetLevel, type: CycleType) {
  const group = targetLevelToGroupName(targetLevel);
  return (type === CycleType.RENEWAL
    ? renewalSupervisionRequirementsByGroup[group]
    : supervisionRequirementsByGroup[group]) ?? { practice: 0, supervision: 0, supervisor: 0 };
}

export function calculateCycleSupervision(practice: number, requirements: SupervisionRequirement) {
  if (requirements.practice <= 0 || requirements.supervision <= 0) return 0;
  const ratio = requirements.practice / requirements.supervision;
  return roundDistributionHours(
    Math.min(requirements.supervision, roundDownSupervisionHours(practice / ratio)),
  );
}

export function getPracticeSupervisionAllowance(params: {
  practice: number;
  bonusPractice: number;
  separateCredit: boolean;
  requirements: SupervisionRequirement;
}) {
  const { practice, bonusPractice, separateCredit, requirements } = params;
  const credited = separateCredit ? calculateCycleSupervision(bonusPractice, requirements) : 0;
  const total = calculateCycleSupervision(practice + bonusPractice, requirements);
  return { total, credited, editable: roundDistributionHours(total - credited) };
}

export function getDistributionTotal(distribution: PracticeDistribution) {
  return roundDistributionHours(
    distribution.directIndividual + distribution.directGroup +
      distribution.nonObservingIndividual + distribution.nonObservingGroup,
  );
}
