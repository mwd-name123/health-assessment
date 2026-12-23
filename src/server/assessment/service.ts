import { z } from 'zod';
import { activityLevel, assessmentQuestions, assessmentStepNumbers, bmiInputError, bodyInput, completeAnswers, firstUnanswered, questionSteps, targetWeightError, weightCurve } from '@/assessment-contract';
import type { ActivityInput, AssessmentProgress, AssessmentQuestion, AssessmentResult, BodyInput, CompleteAnswers, ProfileInput } from '@/assessment-contract';
import type { Prisma } from '@/generated/prisma/client';
import { db } from '@/server/db';
import { calculateAssessment, projectWeightCurve } from './calculate';

const progressFields = {
  id: true,
  version: true,
  currentStep: true,
  status: true,
  gender: true,
  goal: true,
  age: true,
  heightCm: true,
  weightKg: true,
  targetWeightKg: true,
  activityLevel: true,
} satisfies Prisma.AssessmentSelect;

function toProgress(row: Prisma.AssessmentGetPayload<{ select: typeof progressFields }>): AssessmentProgress {
  return {
    ...row,
    gender: row.gender === 'other' ? null : row.gender,
    heightCm: row.heightCm?.toNumber() ?? null,
    weightKg: row.weightKg?.toNumber() ?? null,
    targetWeightKg: row.targetWeightKg?.toNumber() ?? null,
    activityLevel: activityLevel.safeParse(row.activityLevel).data ?? null,
  };
}

export async function currentAssessment(userId: string): Promise<AssessmentProgress | null> {
  const row = await db().assessment.findUnique({ where: { userId }, select: progressFields });
  return row ? toProgress(row) : null;
}

const resultFields = {
  bmi: true,
  suggestedCalories: true,
  targetDate: true,
  curve: true,
  inputSnapshot: true,
  algorithmVersion: true,
} satisfies Prisma.AssessmentResultSelect;

const forecastSnapshot = z.object({ weightKg: bodyInput.shape.weightKg, targetWeightKg: bodyInput.shape.targetWeightKg });

async function visibleResult(
  assessmentId: string,
  completedAt: Date,
  result: Prisma.AssessmentResultGetPayload<{ select: typeof resultFields }>,
  active: boolean,
): Promise<AssessmentResult> {
  const bmi = result.bmi.toNumber();
  if (!active) return { bmi, requiresPayment: true };

  let curve = weightCurve.safeParse(result.curve).data ?? [];
  if (Array.isArray(result.curve) && result.curve.length === 0 && result.algorithmVersion === 'estimate-v1') {
    const snapshot = forecastSnapshot.safeParse(result.inputSnapshot);
    if (snapshot.success) {
      curve = projectWeightCurve(snapshot.data, completedAt, result.targetDate);
      await db().assessmentResult.updateMany({ where: { assessmentId, curve: { equals: [] } }, data: { curve } });
    }
  }

  return {
    bmi,
    requiresPayment: false,
    suggestedCalories: result.suggestedCalories,
    targetDate: result.targetDate?.toISOString().slice(0, 10) ?? null,
    curve,
  };
}

export async function assessmentView(userId: string, id?: string) {
  const row = await db().assessment.findUnique({
    where: { userId, id },
    select: {
      ...progressFields,
      updatedAt: true,
      result: { select: resultFields },
      user: { select: { subscription: { select: { active: true } } } },
    },
  });
  if (!row) return null;
  const { result, user, updatedAt, ...progress } = row;
  const savedResult = row.status === 'completed' && result
    ? await visibleResult(row.id, updatedAt, result, user.subscription?.active === true)
    : null;
  return { assessment: toProgress(progress), result: savedResult };
}

export async function submitAssessment(userId: string, id: string, version: number) {
  const existing = await assessmentView(userId, id);
  if (!existing) return { outcome: 'missing' } as const;

  const { id: assessmentId, status, currentStep, version: currentVersion, ...answers } = existing.assessment;
  if (status === 'draft') {
    if (currentVersion !== version) return { outcome: 'conflict' } as const;
    const parsed = completeAnswers.safeParse(answers);
    if (currentStep !== 'submit' || !parsed.success) return { outcome: 'incomplete' } as const;
    const calculation = calculateAssessment(parsed.data, new Date());
    if (!calculation.result) return { outcome: 'invalid_input', message: calculation.error, code: calculation.code } as const;

    await db().$transaction(async (transaction) => {
      const updated = await transaction.assessment.updateMany({
        where: { id: assessmentId, userId, version, status: 'draft', currentStep: 'submit' },
        data: { status: 'completed', version: { increment: 1 } },
      });
      if (updated.count === 1) {
        await transaction.assessmentResult.create({
          data: { assessmentId, ...calculation.result, inputSnapshot: parsed.data },
        });
      }
    });
  }

  const saved = status === 'completed' ? existing : await assessmentView(userId, id);
  if (saved?.result && (saved.assessment.version === version || saved.assessment.version === version + 1)) {
    return { outcome: 'submitted', view: saved } as const;
  }
  return { outcome: 'conflict' } as const;
}

type StepUpdate = { step: 'profile'; input: ProfileInput }
  | { step: 'body'; input: BodyInput }
  | { step: 'activity'; input: ActivityInput };
const followingStep = { profile: 'body', body: 'activity', activity: 'submit' } as const;

function answersMatch(previous: AssessmentProgress, update: StepUpdate) {
  const { input, step } = update;
  switch (step) {
    case 'profile': return previous.gender === input.gender && previous.goal === input.goal;
    case 'body': return previous.age === input.age && previous.heightCm === input.heightCm
      && previous.weightKg === input.weightKg && previous.targetWeightKg === input.targetWeightKg;
    case 'activity': return previous.activityLevel === input.activityLevel;
  }
}

export async function saveStep(userId: string, id: string, update: StepUpdate) {
  const where = { id, userId };
  const row = await db().assessment.findUnique({ where, select: progressFields });
  if (!row) return { outcome: 'missing' } as const;
  const previous = toProgress(row);
  if (previous.status !== 'draft') return { outcome: 'locked' } as const;
  if (assessmentStepNumbers[update.step] > assessmentStepNumbers[previous.currentStep]) {
    return { outcome: 'out_of_order' } as const;
  }

  const { version, ...answers } = update.input;
  if (update.step === 'body') {
    const { heightCm, weightKg, targetWeightKg } = update.input;
    const message = bmiInputError(heightCm, weightKg, '当前体重');
    if (message) return { outcome: 'invalid_measurements', message } as const;
    const targetMessage = previous.goal && targetWeightError({ goal: previous.goal, heightCm, weightKg, targetWeightKg });
    if (targetMessage) return { outcome: 'invalid_goal', message: targetMessage } as const;
  }
  if (answersMatch(previous, update) && (previous.version === version || previous.version === version + 1)) {
    return { outcome: 'saved', assessment: previous } as const;
  }
  if (previous.version !== version) return { outcome: 'conflict' } as const;

  const nextStep = previous.currentStep === update.step ? followingStep[update.step] : previous.currentStep;
  return persistAnswers(previous, userId, version, answers, nextStep);
}

export async function saveQuestion(userId: string, id: string, question: AssessmentQuestion, value: CompleteAnswers[AssessmentQuestion], version: number) {
  const row = await db().assessment.findUnique({ where: { id, userId }, select: progressFields });
  if (!row) return { outcome: 'missing' } as const;
  const previous = toProgress(row);
  if (previous.status !== 'draft') return { outcome: 'locked' } as const;

  const questions = assessmentQuestions();
  const index = questions.indexOf(question);
  const unanswered = firstUnanswered(previous);
  if (index < 0 || (unanswered && index > questions.indexOf(unanswered))) return { outcome: 'out_of_order' } as const;
  if ((question === 'heightCm' || question === 'weightKg') && typeof value === 'number') {
    const heightCm = question === 'heightCm' ? value : previous.heightCm;
    const weightKg = question === 'weightKg' ? value : previous.weightKg;
    const message = heightCm !== null && weightKg !== null ? bmiInputError(heightCm, weightKg, '当前体重') : null;
    if (message) return { outcome: 'invalid_measurements', message } as const;
  }
  if (question === 'targetWeightKg' && typeof value === 'number') {
    const { goal, heightCm, weightKg } = previous;
    if (goal !== null && heightCm !== null && weightKg !== null) {
      const message = targetWeightError({ goal, heightCm, weightKg, targetWeightKg: value });
      if (message) return { outcome: 'invalid_goal', message } as const;
    }
  }
  if (previous[question] === value && (previous.version === version || previous.version === version + 1)) {
    return { outcome: 'saved', assessment: previous } as const;
  }
  if (previous.version !== version) return { outcome: 'conflict' } as const;

  const answers = { [question]: value };
  const nextQuestion = firstUnanswered({ ...previous, ...answers });
  return persistAnswers(previous, userId, version, answers, nextQuestion ? questionSteps[nextQuestion] : 'submit');
}

async function persistAnswers(previous: AssessmentProgress, userId: string, version: number,
  answers: Partial<CompleteAnswers>, nextStep: AssessmentProgress['currentStep']) {
  const [assessment] = await db().assessment.updateManyAndReturn({
    where: { id: previous.id, userId, version, status: 'draft' },
    data: {
      ...answers,
      currentStep: nextStep,
      version: { increment: 1 },
    },
    select: progressFields,
  });
  if (!assessment) return { outcome: 'conflict' } as const;
  return { outcome: 'saved', assessment: toProgress(assessment) } as const;
}
