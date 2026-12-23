import { z } from 'zod';

export const genderOptions = {
  female: '女性',
  male: '男性',
} as const;

export const goalOptions = {
  lose_weight: '减重',
  gain_weight: '增重',
  maintain_weight: '维持健康体重',
} as const;

const versionInput = z.int().min(0).max(2_147_483_647);
export const submitInput = z.strictObject({ version: versionInput });

export const profileInput = z.strictObject({
  gender: z.enum(['female', 'male']),
  goal: z.enum(['lose_weight', 'gain_weight', 'maintain_weight']),
  version: versionInput,
});

export type ProfileInput = z.infer<typeof profileInput>;

export const bodyFields = {
  age: { label: '年龄', unit: '岁', min: 18, max: 120, step: 1 },
  heightCm: { label: '身高', unit: 'cm', min: 90, max: 243, step: 0.01 },
  weightKg: { label: '当前体重', unit: 'kg', min: 25, max: 300, step: 0.01 },
  targetWeightKg: { label: '目标体重', unit: 'kg', min: 25, max: 300, step: 0.01 },
} as const;

function measurement(field: (typeof bodyFields)[keyof typeof bodyFields]) {
  return z.number().min(field.min).max(field.max).multipleOf(field.step);
}

export const bodyInput = z.strictObject({
  age: measurement(bodyFields.age),
  heightCm: measurement(bodyFields.heightCm),
  weightKg: measurement(bodyFields.weightKg),
  targetWeightKg: measurement(bodyFields.targetWeightKg),
  version: versionInput,
});

export type BodyInput = z.infer<typeof bodyInput>;

export const activityOptions = {
  less_than_weekly: '每周不到 1 次',
  one_or_two_per_week: '每周 1–2 次',
  three_or_four_per_week: '每周 3–4 次',
  five_or_more_per_week: '每周 5 次及以上',
} as const;

export const activityLevel = z.enum(Object.keys(activityOptions) as Array<keyof typeof activityOptions>);

export const activityInput = z.strictObject({ activityLevel, version: versionInput });
export type ActivityInput = z.infer<typeof activityInput>;

export const completeAnswers = z.strictObject({
  ...profileInput.omit({ version: true }).shape,
  ...bodyInput.omit({ version: true }).shape,
  ...activityInput.omit({ version: true }).shape,
});
export type CompleteAnswers = z.infer<typeof completeAnswers>;

export const questionSteps = {
  gender: 'profile', goal: 'profile', age: 'body', heightCm: 'body', weightKg: 'body',
  targetWeightKg: 'body', activityLevel: 'activity',
} as const;
export type AssessmentQuestion = keyof typeof questionSteps;
const questionOrder = Object.keys(questionSteps) as AssessmentQuestion[];

export function assessmentQuestions() {
  return questionOrder;
}

export function maintenanceWeightRange(weightKg: number) {
  const hundredths = Math.round(weightKg * 100);
  return {
    min: Math.max(bodyFields.targetWeightKg.min, Math.ceil(hundredths * 95 / 100) / 100),
    max: Math.min(bodyFields.targetWeightKg.max, Math.floor(hundredths * 105 / 100) / 100),
  };
}

export function calculateBmi(heightCm: number, weightKg: number) {
  return (weightKg * 10_000) / (heightCm * heightCm);
}

export function bmiInputError(heightCm: number, weightKg: number, label: '当前体重' | '目标体重') {
  const bmi = calculateBmi(heightCm, weightKg);
  return !Number.isFinite(bmi) || bmi < 12 || bmi > 60
    ? `身高与${label}换算的 BMI 超出本测评支持的 12–60 范围，请核对数值和单位。`
    : null;
}

export function targetWeightError({ goal, heightCm, weightKg, targetWeightKg }: Pick<CompleteAnswers,
  'goal' | 'heightCm' | 'weightKg' | 'targetWeightKg'>) {
  const bmiError = bmiInputError(heightCm, targetWeightKg, '目标体重');
  if (bmiError) return bmiError;
  if (goal === 'lose_weight') {
    if (targetWeightKg >= weightKg) return '减重的目标体重必须低于当前体重。';
  } else if (goal === 'gain_weight') {
    if (targetWeightKg <= weightKg) return '增重的目标体重必须高于当前体重。';
  } else {
    const { min, max } = maintenanceWeightRange(weightKg);
    if (targetWeightKg < min || targetWeightKg > max) return `维持健康体重的目标范围为 ${min}–${max} kg。`;
  }
  return null;
}

export function firstUnanswered(assessment: AssessmentProgress) {
  const { goal, heightCm, weightKg, targetWeightKg } = assessment;
  return assessmentQuestions().find((question) => {
    if (assessment[question] === null) return true;
    if (heightCm === null || weightKg === null) return false;
    if (question === 'weightKg') return bmiInputError(heightCm, weightKg, '当前体重') !== null;
    return question === 'targetWeightKg' && goal !== null && targetWeightKg !== null
      && targetWeightError({ goal, heightCm, weightKg, targetWeightKg }) !== null;
  });
}

export function parseQuestionAnswer(question: AssessmentQuestion, payload: unknown) {
  return z.strictObject({ version: versionInput, value: completeAnswers.shape[question] }).safeParse(payload);
}

export const weightCurve = z.array(z.object({ date: z.iso.date(), weightKg: z.number().positive() }));
export type WeightPoint = z.infer<typeof weightCurve>[number];

export type AssessmentResult =
  | { bmi: number; requiresPayment: true }
  | { bmi: number; requiresPayment: false; suggestedCalories: number; targetDate: string | null; curve: WeightPoint[] };

export const assessmentStepNumbers = { profile: 1, body: 2, activity: 3, submit: 4 } as const;
export type AnswerStep = Exclude<keyof typeof assessmentStepNumbers, 'submit'>;

export type AssessmentProgress = {
  id: string;
  version: number;
  currentStep: keyof typeof assessmentStepNumbers;
  status: 'draft' | 'completed';
  gender: ProfileInput['gender'] | null;
  goal: ProfileInput['goal'] | null;
  age: number | null;
  heightCm: number | null;
  weightKg: number | null;
  targetWeightKg: number | null;
  activityLevel: ActivityInput['activityLevel'] | null;
};
