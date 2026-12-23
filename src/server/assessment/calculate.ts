import { bmiInputError, calculateBmi, targetWeightError } from '@/assessment-contract';
import type { CompleteAnswers, WeightPoint } from '@/assessment-contract';

const restingEnergyOffset = { female: -161, male: 5 } as const;
const activityMultiplier = {
  less_than_weekly: 1.2,
  one_or_two_per_week: 1.35,
  three_or_four_per_week: 1.5,
  five_or_more_per_week: 1.65,
} as const;

const daysPerWeek = 7;
const changeHundredthsPerWeek = 25;
const maintenanceDays = 28;

function projectedDays(weightKg: number, targetWeightKg: number) {
  const changeHundredths = Math.round(Math.abs(weightKg - targetWeightKg) * 100);
  return Math.ceil(changeHundredths * daysPerWeek / changeHundredthsPerWeek);
}

function utcDayOffset(date: Date, days: number) {
  const day = new Date(date);
  day.setUTCHours(0, 0, 0, 0);
  day.setUTCDate(day.getUTCDate() + days);
  return day;
}

export function projectWeightCurve(
  { weightKg, targetWeightKg }: Pick<CompleteAnswers, 'weightKg' | 'targetWeightKg'>,
  completedAt: Date,
  targetDate: Date | null,
): WeightPoint[] {
  const days = targetDate ? projectedDays(weightKg, targetWeightKg) : maintenanceDays;
  const start = targetDate ? utcDayOffset(targetDate, -days) : utcDayOffset(completedAt, 0);
  const startingHundredths = Math.round(weightKg * 100);
  const direction = targetDate ? Math.sign(targetWeightKg - weightKg) : 0;
  const curve: WeightPoint[] = [];
  for (let day = 0; day < days; day += daysPerWeek) {
    curve.push({
      date: utcDayOffset(start, day).toISOString().slice(0, 10),
      weightKg: (startingHundredths + direction * changeHundredthsPerWeek * day / daysPerWeek) / 100,
    });
  }
  curve.push({ date: utcDayOffset(start, days).toISOString().slice(0, 10), weightKg: targetDate ? targetWeightKg : weightKg });
  return curve;
}

export function calculateAssessment(answers: CompleteAnswers, submittedAt: Date) {
  const { age, heightCm, weightKg, targetWeightKg, goal, gender, activityLevel } = answers;
  const bmiError = bmiInputError(heightCm, weightKg, '当前体重');
  if (bmiError) return { error: bmiError, code: 'INVALID_MEASUREMENTS' } as const;
  const error = targetWeightError(answers);
  if (error) return { error, code: 'INVALID_GOAL' } as const;

  const restingEnergy = 10 * weightKg + 6.25 * heightCm - 5 * age + restingEnergyOffset[gender];
  const energyAdjustment = { lose_weight: -250, gain_weight: 300, maintain_weight: 0 }[goal];
  const estimatedIntake = restingEnergy * activityMultiplier[activityLevel] + energyAdjustment;
  const targetDate = goal === 'maintain_weight' ? null : utcDayOffset(submittedAt, projectedDays(weightKg, targetWeightKg));

  return {
    result: {
      algorithmVersion: 'estimate-v3',
      bmi: Math.round(calculateBmi(heightCm, weightKg) * 100) / 100,
      suggestedCalories: Math.max(1200, Math.round(estimatedIntake)),
      targetDate,
      curve: projectWeightCurve(answers, submittedAt, targetDate),
    },
  } as const;
}
